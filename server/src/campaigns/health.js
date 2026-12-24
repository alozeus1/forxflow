// Can each product send right now? When its mail service is down or misconfigured, people wait in the sequence (nobody is
// dropped), the app shows "Cannot send" with the reason, and one alert goes to Mattermost. A second one says it recovered.
import { getDb, now } from '../db.js';
import { decryptJson } from '../crypto.js';
import { log } from '../logger.js';
import * as http from '../lib/http.js';
import { mattermost } from '../connectors/devtools.js';
import { addEvent, productSettings } from './store.js';
import { publicBase } from './render.js';

const MIN = 60e3;
const RETRY_AFTER = [1 * MIN, 2 * MIN]; // then every 5 minutes
const RETRY_MAX = 5 * MIN;
const ALERT_AFTER_FAILS = 2;            // one blip is not an outage; the second try is a minute later
const REALERT_GAP = 60 * MIN;           // a service that keeps going up and down alerts at most once an hour
const db = () => getDb();

/**
 * Is this failure about the sending service (everyone is affected) or only about one recipient or message?
 * Only the second kind may use up a person's attempts.
 */
export function isOutage(e, settings = {}) {
  if (e.code === 'EAUTH' || e.responseCode === 421) return true;
  if (e.code === 'EENVELOPE') return e.command === 'MAIL FROM'; // our own From address was refused
  if (e.code === 'EMESSAGE' || e.responseCode) return false;
  if (!e.status) return true;                                   // no answer at all: network, DNS, TLS, blocked host, missing sender
  if ([401, 403, 408, 429].includes(e.status) || e.status >= 500) return true;
  const msg = String(e.message).toLowerCase();
  if (/suspended|sending paused|mailfromdomainnotverified/.test(msg)) return true;
  return /not verified/.test(msg) && !!settings.fromEmail && msg.includes(settings.fromEmail.toLowerCase());
}

const get = (productId) => db().prepare('SELECT * FROM cmp_send_health WHERE product_id = ?').get(productId);
const waitingFor = (productId) => db().prepare("SELECT COUNT(*) n FROM cmp_enrollments e JOIN cmp_sequences s ON s.id = e.sequence_id WHERE e.product_id = ? AND e.status = 'active' AND s.status = 'active'").get(productId).n;

/** Hold off between tries so a dead server isn't hammered. */
export const holdingOff = (productId) => (get(productId)?.next_try_at || 0) > now();
/** Settings or a connection changed: try again on the next tick. */
export const retrySoon = (productId) => db().prepare('UPDATE cmp_send_health SET next_try_at = 0 WHERE product_id = ?').run(productId);

/** What the app shows, or null when nothing is stuck. */
export function sendingProblem(product) {
  const h = get(product.id);
  if (!h?.failing_since) return null;
  const waiting = waitingFor(product.id);
  if (!waiting) return null;
  const s = productSettings(product);
  return { productId: product.id, productName: product.name, error: h.error, since: h.failing_since, lastTriedAt: h.last_fail_at, nextTryAt: h.next_try_at, waiting,
    alert: h.alerted_at ? 'sent' : h.alert_error ? 'failed' : s.alertConnectionId ? 'pending' : 'not_set_up', alertError: h.alert_error || null };
}

export const oneLine = (s, max) => String(s ?? '').replace(/[`\r\n]+/g, ' ').trim().slice(0, max);

/** Post to the product's Mattermost alert channel. Returns false when no channel is set; throws when posting fails. */
export async function postAlert(product, message) {
  const s = productSettings(product);
  if (!s.alertConnectionId || !s.alertChannel) return false;
  const row = db().prepare("SELECT data_enc FROM connections WHERE id = ? AND workspace_id = ? AND connector = 'mattermost'").get(s.alertConnectionId, product.workspace_id);
  if (!row) throw new Error('The alert connection was removed');
  const [team, channel] = s.alertChannel.includes('/') ? s.alertChannel.split('/') : [];
  const action = mattermost.actions.find((a) => a.id === 'postMessage');
  await action.run({ params: { message, ...(channel ? { team, channel } : { channelId: s.alertChannel }) }, credential: decryptJson(row.data_enc), http });
  return true;
}

export async function markFailing(product, error) {
  const t = now(); const prev = get(product.id);
  const continuing = !!prev?.failing_since;
  const fails = continuing ? prev.fails + 1 : 1;
  const text = oneLine(error?.message || error, 300) || 'Unknown error';
  db().prepare(`INSERT INTO cmp_send_health (product_id, failing_since, error, fails, last_fail_at, next_try_at) VALUES (?,?,?,?,?,?)
    ON CONFLICT(product_id) DO UPDATE SET failing_since = excluded.failing_since, error = excluded.error, fails = excluded.fails, last_fail_at = excluded.last_fail_at, next_try_at = excluded.next_try_at`)
    .run(product.id, continuing ? prev.failing_since : t, text, fails, t, t + (RETRY_AFTER[fails - 1] || RETRY_MAX));
  log.warn('campaign product not sending', { productId: product.id, error: text, fails });
  if (fails < ALERT_AFTER_FAILS) return;
  if (!prev.event_at) {
    db().prepare('UPDATE cmp_send_health SET event_at = ? WHERE product_id = ?').run(t, product.id);
    addEvent({ workspaceId: product.workspace_id, productId: product.id, type: 'cannot_send', data: { error: text, waiting: waitingFor(product.id) } });
  }
  // The hourly limit is only for chat messages. Workflows always hear about every outage and recovery.
  if (prev.alerted_at || t - (prev.last_alert_at || 0) < REALERT_GAP) return;
  try {
    const waiting = waitingFor(product.id);
    const sent = await postAlert(product, `:warning: **${oneLine(product.name, 80)} cannot send email**\nReason: \`${text}\`\n${waiting} ${waiting === 1 ? 'person is' : 'people are'} waiting. Nobody has been dropped, and ForxFlow keeps trying.\n${publicBase()}/app/campaigns/products/${product.id}`);
    if (sent) db().prepare('UPDATE cmp_send_health SET alerted_at = ?, last_alert_at = ?, alert_error = NULL WHERE product_id = ?').run(now(), now(), product.id);
  } catch (e) { // tried again after the next failed send
    log.warn('campaign alert not delivered', { productId: product.id, error: e.message });
    db().prepare('UPDATE cmp_send_health SET alert_error = ? WHERE product_id = ?').run(oneLine(e.message, 300), product.id);
  }
}

export async function markWorking(product) {
  const h = get(product.id);
  if (!h?.failing_since) return;
  db().prepare('UPDATE cmp_send_health SET failing_since = NULL, error = NULL, fails = 0, next_try_at = 0, alerted_at = NULL, alert_error = NULL, event_at = NULL WHERE product_id = ?').run(product.id);
  log.info('campaign product sending again', { productId: product.id });
  if (h.event_at) addEvent({ workspaceId: product.workspace_id, productId: product.id, type: 'sending_restored', data: { downForMs: now() - h.failing_since } });
  if (h.alerted_at) await postAlert(product, `:white_check_mark: **${oneLine(product.name, 80)} is sending email again.** Everyone who was waiting will get their next email.`).catch((e) => log.warn('campaign recovery notice not delivered', { productId: product.id, error: e.message }));
}

/** Products in this workspace that are stuck right now. */
export const problemsIn = (ws) => db().prepare('SELECT p.* FROM cmp_products p JOIN cmp_send_health h ON h.product_id = p.id WHERE p.workspace_id = ? AND h.failing_since IS NOT NULL ORDER BY h.failing_since').all(ws).map(sendingProblem).filter(Boolean);
