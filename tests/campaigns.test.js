// Campaigns: products, consent-aware contacts, sequences, sending (Resend + SES/SigV4), tracking, attribution,
// unsubscribe (one-click), bounces/complaints (Resend Svix + SNS signatures), lead forms with double opt-in,
// workflow steps/triggers, MCP tools, permissions and erasure.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { startServer, startMock, client, apiKeyClient, setupAdmin, N, E, sleep } from './helpers.js';

let srv; let mock; let admin; let team; let config;
before(async () => {
  mock = await startMock();
  srv = await startServer({ FORXFLOW_PROVIDER_OVERRIDES: '' });
  ({ config } = await import('../server/src/config.js'));
  config.providerOverrides = { 'https://api.resend.com': `${mock.base}/resend`, 'https://email.us-east-1.amazonaws.com': `${mock.base}/ses`, 'https://sns.us-east-1.amazonaws.com': `${mock.base}/sns` };
  admin = client(srv.base);
  ({ team } = await setupAdmin(admin));
});
after(async () => { await srv.stop(); await mock.close(); });

const C = (p, b) => admin.post(`/api/v1/campaigns${p}`, { workspaceId: team.id, ...b });
const anyWindow = { start: 0, end: 24, days: [0, 1, 2, 3, 4, 5, 6] };
const signEvent = (secret, body, ts = Math.floor(Date.now() / 1000)) => ({ 'x-forxflow-timestamp': String(ts), 'x-forxflow-signature': `sha256=${crypto.createHmac('sha256', secret).update(`${ts}.${body}`).digest('hex')}`, 'content-type': 'application/json' });
const lastResend = () => mock.state.resend[mock.state.resend.length - 1];
const hrefs = (html) => [...html.matchAll(/href="([^"]+)"/g)].map((m) => m[1]);

let wft; let wftSecret; let seq;
test('products: readiness checks, sender connection, settings validation', async () => {
  const r = await C('/products', { name: 'WFT Connect', url: 'https://wftconnect.com' });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  wft = r.data.product; wftSecret = r.data.eventSecret;
  assert.equal(wft.ready.ok, false);
  assert.ok(wft.ready.problems.some((x) => /postal address/.test(x)));
  assert.deepEqual(wft.settings.allowedOrigins, ['https://wftconnect.com']);
  assert.match(wft.endpoints.events, new RegExp(`/e/${wft.id}$`));
  const rs = await admin.post('/api/v1/connections', { workspaceId: team.id, connector: 'resend', name: 'Resend', data: { apiKey: 're_test' } });
  const bad = await admin.patch(`/api/v1/campaigns/products/${wft.id}`, { settings: { senderConnectionId: 'nope' } });
  assert.equal(bad.status, 400);
  assert.equal((await admin.patch(`/api/v1/campaigns/products/${wft.id}`, { settings: { sendWindow: { start: 18, end: 9 } } })).status, 400);
  const ok = await admin.patch(`/api/v1/campaigns/products/${wft.id}`, { settings: { senderConnectionId: rs.data.connection.id, fromName: 'WFT Connect', fromEmail: 'growth@wftconnect.com', replyTo: 'hello@wftconnect.com',
    postalAddress: '12 Example Road, Igando, Lagos, Nigeria', sendWindow: anyWindow, warmup: { enabled: false }, dailyLimit: 3 } });
  assert.equal(ok.status, 200, JSON.stringify(ok.data)); assert.equal(ok.data.product.ready.ok, true);
});

test('contacts: CSV import requires a consent basis, skips bad rows, merges tags; unknown basis is never mailable', async () => {
  const noBasis = await C('/contacts/import', { productId: wft.id, csv: 'email\na@x.io' });
  assert.equal(noBasis.status, 400);
  const csv = 'Email,First Name,Company,Tags,plan\nada@acme.io,Ada,Acme,"vip|ngo",pro\nbola@beta.ng,Bola,Beta,,free\nnot-an-email,Bad,,,\nchi@gamma.co,Chi,Gamma,,\ndayo@delta.io,Dayo,Delta,,\n';
  const r = await C('/contacts/import', { productId: wft.id, csv, consentBasis: 'legitimate_interest', consentSource: 'LinkedIn research Nov 2026', tags: ['b2b'] });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.created, 4); assert.equal(r.data.skipped.length, 1); assert.equal(r.data.skipped[0].row, 4);
  const ada = (await admin.get(`/api/v1/campaigns/contacts?workspaceId=${team.id}&q=ada`)).data.contacts[0];
  assert.deepEqual(ada.tags.sort(), ['b2b', 'ngo', 'vip']); assert.equal(ada.attributes.plan, 'pro'); assert.equal(ada.memberships[0].consentBasis, 'legitimate_interest');
  const u = await C('/contacts', { email: 'eve@unknown.io', productId: wft.id, consentBasis: 'unknown' });
  assert.equal(u.status, 201);
});

test('sequences: activation needs ready product + complete emails; audience enrollment skips unconsented; test send is marked', async () => {
  const s = await C('/sequences', { productId: wft.id, name: 'B2B intro', audience: { stages: ['lead'] }, steps: [{ subject: '', body: '' }] });
  seq = s.data.sequence;
  const notReady = await admin.post(`/api/v1/campaigns/sequences/${seq.id}/status`, { status: 'active' });
  assert.equal(notReady.status, 400); assert.match(notReady.data.error, /needs a subject and a body/);
  const steps = [
    { subject: 'Hi {{ first_name | there }}, a quick idea for {{ company }}', preheader: 'Two minutes', body: 'Hello {{ first_name | there }},\n\n**WFT Connect** helps associations run members, dues and events.\n\n[See how it works](https://wftconnect.com/tour)\n\n[[button: Start free | https://wftconnect.com/signup]]\n\nOther site: [docs](https://example.org/x)', delayHours: 0 },
    { subject: 'Following up', body: 'Still interested, {{ first_name }}?', delayHours: 48 },
  ];
  seq = (await admin.put(`/api/v1/campaigns/sequences/${seq.id}`, { steps })).data.sequence;
  const t = await admin.post(`/api/v1/campaigns/sequences/${seq.id}/test`, { to: 'godwill@webforxtech.com' });
  assert.equal(t.status, 200, JSON.stringify(t.data));
  assert.match(lastResend().subject, /^\[TEST → ada@example\.com\] Hi Ada, a quick idea for Example Ltd$/);
  const act = await admin.post(`/api/v1/campaigns/sequences/${seq.id}/status`, { status: 'active' });
  assert.equal(act.status, 200, JSON.stringify(act.data));
  assert.equal(act.data.enrolled, 4, 'eve (consent unknown) is not enrolled');
});
test('sequences: unfinished starter text cannot go live, on activation or by editing an active sequence', async () => {
  const ok = { subject: 'Hello', body: 'A finished email. More soon … we promise.' };
  const s = (await C('/sequences', { productId: wft.id, name: 'Unfinished', settings: { trigger: 'manual' }, steps: [ok] })).data.sequence;
  const url = `/api/v1/campaigns/sequences/${s.id}`;
  const activate = () => admin.post(`${url}/status`, { status: 'active' });
  const unfinished = [
    [{ subject: 'Hi', body: "Hi there,\n\nI'm reaching out because [Write: why this person, and why now].\n\nBest" }, /Email 2 .*\[Write: why this person, and why now\]/],
    [{ subject: '[Write: a subject]', body: 'Done' }, /Email 2 .*\[Write: a subject\]/],
    [{ subject: 'Hi', preheader: '[write: preview]', body: 'Done' }, /Email 2 .*\[write: preview\]/],
    // Sequences made from the starters before this check existed.
    [{ subject: 'Hi', body: "Hi there,\r\n\r\nI'm reaching out because …\r\n\r\nBest" }, /Email 2 .*reaching out because …/],
    [{ subject: 'Re', body: 'Hi there, just floating this back up …' }, /Email 2 .*floating this back up …/],
  ];
  for (const [step, message] of unfinished) {
    assert.equal((await admin.put(url, { steps: [ok, step] })).status, 200, 'drafts can always be saved');
    const r = await activate();
    assert.equal(r.status, 400); assert.match(r.data.error, message);
    assert.equal((await admin.get(url)).data.sequence.status, 'draft');
  }
  await admin.put(url, { steps: [ok, { subject: 'Re', body: 'Finished.' }] });
  assert.equal((await activate()).status, 200);
  const edit = await admin.put(url, { steps: [ok, { subject: 'Re', body: 'Because [Write: x]' }] });
  assert.equal(edit.status, 400); assert.match(edit.data.error, /\[Write: x\]/);
  assert.equal((await admin.get(url)).data.sequence.steps[1].body, 'Finished.', 'the live email is unchanged');
  await admin.post(`${url}/status`, { status: 'archived' });
});

let adaMsg;
test('sending: daily limit, unsubscribe headers, footer, UTM only on own domain, click/open tracking', async () => {
  const before = mock.state.resend.length;
  const tick = await C('/send-now', { ignoreWindow: true });
  assert.equal(tick.data.sent, 3, JSON.stringify(tick.data)); assert.equal(tick.data.deferred, 1, 'daily limit 3 holds the 4th');
  assert.equal(mock.state.resend.length - before, 3);
  const mail = mock.state.resend.slice(before).find((m) => m.to[0] === 'ada@acme.io');
  assert.ok(mail, 'ada was emailed');
  assert.equal(mail.from, '"WFT Connect" <growth@wftconnect.com>'); assert.equal(mail.reply_to, 'hello@wftconnect.com'); assert.equal(mail.auth, 'Bearer re_test');
  assert.match(mail.headers['List-Unsubscribe'], /^<http:\/\/127\.0\.0\.1:\d+\/u\/[\w-]+\.[\w-]+>$/);
  assert.equal(mail.headers['List-Unsubscribe-Post'], 'List-Unsubscribe=One-Click');
  assert.match(mail.html, /12 Example Road, Igando, Lagos, Nigeria/); assert.match(mail.html, /relevant to your work at Acme/);
  assert.match(mail.text, /Unsubscribe: http/);
  const links = hrefs(mail.html).filter((h) => h.includes('/t/c/'));
  assert.equal(links.length, 3, 'tour, button and other-site links are tracked');
  const c = await admin.get(`/api/v1/campaigns/contacts?workspaceId=${team.id}&q=ada`);
  const detail = await admin.get(`/api/v1/campaigns/contacts/${c.data.contacts[0].id}`);
  adaMsg = detail.data.messages[0];
  const r = await fetch(links[0], { redirect: 'manual' });
  assert.equal(r.status, 302);
  const dest = new URL(r.headers.get('location'));
  assert.equal(dest.origin + dest.pathname, 'https://wftconnect.com/tour');
  assert.deepEqual(Object.fromEntries(dest.searchParams), { utm_source: 'forxflow', utm_medium: 'email', utm_campaign: 'b2b-intro', utm_content: seq.steps[0].id });
  const other = new URL((await fetch(links[2], { redirect: 'manual' })).headers.get('location'));
  assert.equal(other.search, '', 'no UTM on third-party sites');
  const forged = await fetch(links[0].replace(/\.[\w-]+$/, '.AAAAAAAAAAAAAAAAAAAAAA'), { redirect: 'manual' });
  assert.equal(forged.status, 404, 'tampered tracking tokens are rejected (no open redirect)');
  const pixel = hrefs(mail.html).length && /src="([^"]+\/t\/o\/[^"]+)"/.exec(mail.html)[1];
  const px = await fetch(pixel); assert.equal(px.headers.get('content-type'), 'image/gif');
  const after = (await admin.get(`/api/v1/campaigns/contacts/${c.data.contacts[0].id}`)).data;
  assert.ok(after.messages[0].clicked_at && after.messages[0].opened_at);
  assert.ok(after.timeline.some((e) => e.type === 'click'));
});

test('product events: signed, replay-protected, move stage, attribute conversion to the clicked email, stop the sequence', async () => {
  const body = JSON.stringify({ type: 'signup', email: 'ADA@acme.io', attributes: { plan: 'team' } });
  const url = `${srv.base}/e/${wft.id}`;
  assert.equal((await fetch(url, { method: 'POST', body, headers: signEvent('wrong', body) })).status, 401);
  assert.equal((await fetch(url, { method: 'POST', body, headers: signEvent(wftSecret, body, Math.floor(Date.now() / 1000) - 3600) })).status, 401, 'stale timestamp');
  const ok = await fetch(url, { method: 'POST', body, headers: signEvent(wftSecret, body) });
  const j = await ok.json();
  assert.equal(ok.status, 200, JSON.stringify(j));
  assert.equal(j.stage, 'trial');
  assert.equal(j.attribution.via, 'click'); assert.equal(j.attribution.sequenceId, seq.id); assert.equal(j.attribution.messageId, adaMsg.id);
  const d = (await admin.get(`/api/v1/campaigns/contacts/${j.contactId}`)).data;
  assert.equal(d.enrollments[0].status, 'stopped'); assert.equal(d.enrollments[0].stopReason, 'converted:signup');
  assert.equal(d.contact.attributes.plan, 'team');
  const sq = (await admin.get(`/api/v1/campaigns/sequences/${seq.id}`)).data;
  assert.equal(sq.conversions, 1); assert.equal(sq.funnel[0].sent, 3); assert.equal(sq.funnel[0].clicked, 1);
});

test('unsubscribe: page does not unsubscribe on GET; one-click POST does; future sends stop', async () => {
  const bola = mock.state.resend.find((m) => m.to[0] === 'bola@beta.ng');
  const u = /<(.+)>/.exec(bola.headers['List-Unsubscribe'])[1];
  const page = await fetch(u); const html = await page.text();
  assert.match(html, /Unsubscribe from WFT Connect\?/); assert.match(html, /Unsubscribe from everything by Web Forx Technology Limited/);
  const c0 = (await admin.get(`/api/v1/campaigns/contacts?workspaceId=${team.id}&q=bola`)).data.contacts[0];
  assert.equal(c0.memberships[0].status, 'subscribed', 'GET alone does nothing');
  const one = await fetch(u, { method: 'POST', body: 'List-Unsubscribe=One-Click', headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  assert.equal(one.status, 200);
  const d = (await admin.get(`/api/v1/campaigns/contacts/${c0.id}`)).data;
  assert.equal(d.contact.memberships[0].status, 'unsubscribed');
  assert.equal(d.enrollments[0].status, 'stopped'); assert.equal(d.enrollments[0].stopReason, 'unsubscribed');
});

test('bounces/complaints: Resend (Svix) and SES via SNS (RSA signature) suppress addresses; forgeries are rejected', async () => {
  const p = (await admin.get(`/api/v1/campaigns/products/${wft.id}`)).data.product;
  const secretB64 = crypto.randomBytes(24).toString('base64');
  await admin.patch(`/api/v1/campaigns/products/${wft.id}`, { resendWebhookSecret: `whsec_${secretB64}` });
  const chi = mock.state.resend.findIndex((m) => m.to[0] === 'chi@gamma.co');
  const ev = JSON.stringify({ type: 'email.bounced', data: { email_id: `re_${chi + 1}`, to: ['chi@gamma.co'], bounce: { type: 'Permanent', message: 'mailbox does not exist' } } });
  const id = 'msg_1'; const ts = String(Math.floor(Date.now() / 1000));
  const sig = crypto.createHmac('sha256', Buffer.from(secretB64, 'base64')).update(`${id}.${ts}.${ev}`).digest('base64');
  assert.equal((await fetch(p.endpoints.resendWebhook, { method: 'POST', body: ev, headers: { 'svix-id': id, 'svix-timestamp': ts, 'svix-signature': 'v1,AAAA' } })).status, 401);
  const ok = await fetch(p.endpoints.resendWebhook, { method: 'POST', body: ev, headers: { 'svix-id': id, 'svix-timestamp': ts, 'svix-signature': `v1,${sig}` } });
  assert.equal(ok.status, 200);
  const sup = (await admin.get(`/api/v1/campaigns/suppressions?workspaceId=${team.id}`)).data.suppressions;
  assert.ok(sup.some((s) => s.email === 'chi@gamma.co' && s.reason === 'bounce'));
  assert.equal((await fetch(p.endpoints.resendWebhook.replace(/[^/]+$/, 'wrongtoken'), { method: 'POST', body: ev })).status, 404);

  // SES product + SNS-signed bounce notification
  const sesConn = (await admin.post('/api/v1/connections', { workspaceId: team.id, connector: 'aws', name: 'AWS SES', data: { authMethod: 'keys', region: 'us-east-1', accessKeyId: 'AKIASES', secretAccessKey: 'shhh' } })).data.connection.id;
  const ap = (await C('/products', { name: 'ApexPredict', url: 'https://apexpredict.com', settings: { senderConnectionId: sesConn, fromName: 'ApexPredict', fromEmail: 'tips@apexpredict.com', postalAddress: 'Web Forx, Lagos', sendWindow: anyWindow, warmup: { enabled: false }, doubleOptIn: false } })).data;
  await C('/contacts', { email: 'fan@sports.io', firstName: 'Fan', productId: ap.product.id, consentBasis: 'opt_in' });
  const s2 = (await C('/sequences', { productId: ap.product.id, name: 'Welcome', steps: [{ subject: 'Welcome, {{ first_name }}', body: 'Your first prediction is free.' }] })).data.sequence;
  assert.equal((await admin.post(`/api/v1/campaigns/sequences/${s2.id}/status`, { status: 'active' })).data.enrolled, 1);
  await C('/send-now', { ignoreWindow: true });
  const sent = mock.state.ses.at(-1);
  assert.match(sent.raw, /List-Unsubscribe:\s+<http/); assert.match(sent.raw, /List-Unsubscribe-Post: List-Unsubscribe=One-Click/); assert.match(sent.raw, /From: ApexPredict <tips@apexpredict\.com>/);
  assert.deepEqual(sent.Destination, { ToAddresses: ['fan@sports.io'] });
  const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  mock.state.snsPem = publicKey.export({ type: 'spki', format: 'pem' });
  const snsSign = (m) => { const keys = m.Type === 'Notification' ? ['Message', 'MessageId', 'Timestamp', 'TopicArn', 'Type'] : ['Message', 'MessageId', 'SubscribeURL', 'Timestamp', 'Token', 'TopicArn', 'Type']; return crypto.createSign('RSA-SHA256').update(keys.map((k) => `${k}\n${m[k]}\n`).join('')).sign(privateKey, 'base64'); };
  const base = { MessageId: 'm1', Timestamp: new Date().toISOString(), TopicArn: 'arn:aws:sns:us-east-1:123:ses-events', SignatureVersion: '2', SigningCertURL: 'https://sns.us-east-1.amazonaws.com/cert.pem' };
  const conf = { ...base, Type: 'SubscriptionConfirmation', Message: 'confirm', Token: 't', SubscribeURL: 'https://sns.us-east-1.amazonaws.com/confirm?Token=t' }; conf.Signature = snsSign(conf);
  assert.equal((await fetch(ap.product.endpoints.sesWebhook, { method: 'POST', body: JSON.stringify(conf) })).status, 200);
  assert.equal(mock.state.snsConfirmed, 1, 'subscription confirmed');
  const note = { ...base, Type: 'Notification', Message: JSON.stringify({ notificationType: 'Complaint', mail: { messageId: 'ses-' + mock.state.ses.length }, complaint: { complainedRecipients: [{ emailAddress: 'fan@sports.io' }], complaintFeedbackType: 'abuse' } }) };
  note.Signature = snsSign(note);
  assert.equal((await fetch(ap.product.endpoints.sesWebhook, { method: 'POST', body: JSON.stringify({ ...note, Message: note.Message.replace('abuse', 'other') }) })).status, 401, 'tampered SNS message');
  assert.equal((await fetch(ap.product.endpoints.sesWebhook, { method: 'POST', body: JSON.stringify(note) })).status, 200);
  const sup2 = (await admin.get(`/api/v1/campaigns/suppressions?workspaceId=${team.id}`)).data.suppressions;
  assert.ok(sup2.some((s) => s.email === 'fan@sports.io' && s.reason === 'complaint'));
  const rm = await admin.del(`/api/v1/campaigns/suppressions/fan@sports.io?workspaceId=${team.id}`);
  assert.equal(rm.status, 409, 'removing a spam complaint needs explicit confirmation');
});

test('lead form: allowed origins, consent box, honeypot, double opt-in confirmation link', async () => {
  const edu = (await C('/products', { name: 'EduSuc', url: 'https://edusuc.dev.webforxtech.com', settings: { senderConnectionId: (await admin.get(`/api/v1/campaigns/overview?workspaceId=${team.id}`)).data.senders.find((s) => s.connector === 'resend').id, fromEmail: 'hello@edusuc.net', postalAddress: 'Lagos', sendWindow: anyWindow } })).data.product;
  const f = `${srv.base}/f/${edu.id}`;
  const post = (body, origin = 'https://edusuc.dev.webforxtech.com') => fetch(f, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json', origin }, body: JSON.stringify(body) });
  assert.equal((await post({ email: 'x@y.io', consent: true }, 'https://evil.example')).status, 403);
  assert.equal((await post({ email: 'teacher@school.ng' })).status, 400, 'consent required');
  const hp = await post({ email: 'bot@spam.io', consent: true, website: 'http://spam' });
  assert.equal(hp.status, 200);
  assert.equal((await admin.get(`/api/v1/campaigns/contacts?workspaceId=${team.id}&q=bot@spam`)).data.total, 0, 'honeypot drops bots');
  const n = mock.state.resend.length;
  const ok = await post({ email: 'teacher@school.ng', first_name: 'Ngozi', consent: 'on' });
  assert.equal(ok.status, 200); assert.match((await ok.json()).message, /confirm/);
  const conf = mock.state.resend[n];
  assert.equal(conf.to[0], 'teacher@school.ng'); assert.match(conf.subject, /confirm your subscription to EduSuc/);
  const link = hrefs(conf.html).find((h) => h.includes('/c/'));
  const c0 = (await admin.get(`/api/v1/campaigns/contacts?workspaceId=${team.id}&q=teacher`)).data.contacts[0];
  assert.equal(c0.memberships[0].status, 'pending');
  const page = await fetch(link); assert.match(await page.text(), /You're subscribed/);
  assert.equal((await admin.get(`/api/v1/campaigns/contacts/${c0.id}`)).data.contact.memberships[0].status, 'subscribed');
  assert.equal((await fetch(link)).status, 404, 'confirmation links are single-use');
});

test('test recipient + send window: redirects real sends and defers outside business hours', async () => {
  const p = (await C('/products', { name: 'Staging brand', url: 'https://staging.example', settings: { senderConnectionId: (await admin.get(`/api/v1/campaigns/overview?workspaceId=${team.id}`)).data.senders.find((s) => s.connector === 'resend').id, fromEmail: 'x@staging.example', postalAddress: 'Lagos', testRecipient: 'qa@webforxtech.com', sendWindow: anyWindow, warmup: { enabled: false } } })).data.product;
  await C('/contacts', { email: 'real.customer@corp.io', productId: p.id, consentBasis: 'customer' });
  const s = (await C('/sequences', { productId: p.id, name: 'Stage test', steps: [{ subject: 'Hello', body: 'Hi' }] })).data.sequence;
  await admin.post(`/api/v1/campaigns/sequences/${s.id}/status`, { status: 'active' });
  await C('/send-now', { ignoreWindow: true });
  const m = lastResend();
  assert.equal(m.to[0], 'qa@webforxtech.com'); assert.match(m.subject, /^\[TEST → real\.customer@corp\.io\]/);
  const today = new Date().getUTCDay();
  await admin.patch(`/api/v1/campaigns/products/${p.id}`, { settings: { testRecipient: '', timezone: 'UTC', sendWindow: { start: 0, end: 24, days: [(today + 3) % 7] } } });
  await C('/contacts', { email: 'second@corp.io', productId: p.id, consentBasis: 'customer' });
  const t = await C('/send-now', {});
  assert.ok(t.data.deferred >= 1 && t.data.sent === 0, JSON.stringify(t.data));
  const ov = (await admin.get(`/api/v1/campaigns/overview?workspaceId=${team.id}`)).data.products.find((x) => x.id === p.id);
  assert.equal(ov.stats.sent, 0, 'redirected test sends are excluded from stats');
});

test('workflows: campaign steps + "Campaign event" trigger; MCP tools; permissions; erasure', async () => {
  const wf = (await admin.post('/api/v1/workflows', { workspaceId: team.id, name: 'Signup alert', definition: { nodes: [N('t', 'campaigns.onEvent', { product: 'wft-connect', types: 'signup' }), N('n', 'core.noop')], edges: [E('t', 'n')] } })).data.workflow;
  assert.equal((await admin.post(`/api/v1/workflows/${wf.id}/activate`, { active: true })).status, 200);
  const body = JSON.stringify({ type: 'signup', email: 'dayo@delta.io' });
  await fetch(`${srv.base}/e/${wft.id}`, { method: 'POST', body, headers: signEvent(wftSecret, body) });
  let ex = [];
  for (let i = 0; i < 40 && !ex.length; i++) { await sleep(100); ex = (await admin.get(`/api/v1/executions?workspaceId=${team.id}&workflowId=${wf.id}`)).data.executions || []; }
  assert.equal(ex.length, 1, 'trigger fired once'); assert.equal(ex[0].mode, 'event');

  const steps = (await admin.post('/api/v1/workflows', { workspaceId: team.id, name: 'Add lead', definition: { nodes: [N('t', 'core.manual'),
    N('a', 'campaigns.upsertContact', { product: 'ApexPredict', email: '{{ $json.email }}', firstName: 'Tobi', consentBasis: 'opt_in', tags: 'twitter' }),
    N('g', 'campaigns.getContact', { email: '{{ $json.email }}' })], edges: [E('t', 'a'), E('a', 'g')] } })).data.workflow;
  const run = (await admin.post(`/api/v1/workflows/${steps.id}/run`, { input: { email: 'tobi@fans.ng' } })).data;
  assert.equal(run.status, 'success', JSON.stringify(run.error));
  assert.equal(run.result[0].products[0].name, 'ApexPredict'); assert.deepEqual(run.result[0].tags, ['twitter']);

  const key = (await admin.post('/api/v1/api-keys', { workspaceId: team.id, name: 'muse', scopes: ['mcp', 'campaigns:read', 'campaigns:write'] })).data.token;
  const kc = apiKeyClient(srv.base, key);
  const ov = await kc.post('/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'campaign_overview', arguments: {} } });
  assert.match(JSON.stringify(ov.data), /WFT Connect/);
  const draft = await kc.post('/mcp', { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'campaign_draft_sequence', arguments: { product: 'apexpredict', name: 'Weekend tips', steps: [{ subject: 'Your weekend tips', body: 'Hi {{ first_name | there }}' }] } } });
  assert.match(JSON.stringify(draft.data), /"status\\?":\\?"draft/);
  const noConsent = await kc.post('/mcp', { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'campaign_contact_upsert', arguments: { product: 'apexpredict', email: 'x@z.io', consentBasis: 'bought-list' } } });
  assert.match(JSON.stringify(noConsent.data), /consent basis/);
  const ro = apiKeyClient(srv.base, (await admin.post('/api/v1/api-keys', { workspaceId: team.id, name: 'ro', scopes: ['campaigns:read'] })).data.token);
  assert.equal((await ro.post('/api/v1/campaigns/contacts', { workspaceId: team.id, email: 'a@b.io' })).status, 403);
  assert.equal((await ro.get(`/api/v1/campaigns/contacts?workspaceId=${team.id}`)).status, 200);
  assert.equal((await ro.get(`/api/v1/campaigns/contacts/export?workspaceId=${team.id}`)).status, 403, 'export needs an admin session');

  const ada = (await admin.get(`/api/v1/campaigns/contacts?workspaceId=${team.id}&q=ada`)).data.contacts[0];
  assert.equal((await admin.del(`/api/v1/campaigns/contacts/${ada.id}`)).status, 200);
  assert.equal((await admin.get(`/api/v1/campaigns/contacts?workspaceId=${team.id}&q=ada`)).data.total, 0);
  const sup = (await admin.get(`/api/v1/campaigns/suppressions?workspaceId=${team.id}`)).data.suppressions;
  assert.ok(sup.some((s) => s.email === 'ada@acme.io' && s.reason === 'erased'), 'erased people stay on the do-not-email list');
  const re = await C('/contacts', { email: 'ada@acme.io', productId: wft.id, consentBasis: 'opt_in' });
  assert.equal(re.data.contact.suppressed.reason, 'erased');
});

test('outage: people wait instead of being dropped, one alert goes out, and everyone gets the email exactly once', async () => {
  const { tickCampaigns } = await import('../server/src/campaigns/engine.js');
  const { getDb } = await import('../server/src/db.js');
  const db = getDb();
  const rs = await admin.post('/api/v1/connections', { workspaceId: team.id, connector: 'resend', name: 'Resend outage', data: { apiKey: 're_out' } });
  const mm = await admin.post('/api/v1/connections', { workspaceId: team.id, connector: 'mattermost', name: 'MM alerts', data: { serverUrl: `${mock.base}/mm`, accessToken: 'mm-token' } });
  const p = (await C('/products', { name: 'Outage Co', url: 'https://outage.example' })).data.product;
  const patch = (settings) => admin.patch(`/api/v1/campaigns/products/${p.id}`, { settings });
  assert.equal((await patch({ alertConnectionId: rs.data.connection.id })).status, 400, 'only a Mattermost connection can receive alerts');
  assert.equal((await patch({ alertChannel: 'no spaces allowed' })).status, 400);
  assert.equal((await admin.post(`/api/v1/campaigns/products/${p.id}/test-alert`)).status, 400, 'nothing to test yet');
  assert.equal((await patch({ senderConnectionId: rs.data.connection.id, fromEmail: 'hi@outage.example', postalAddress: '1 Road', sendWindow: anyWindow, warmup: { enabled: false }, dailyLimit: 100, alertConnectionId: mm.data.connection.id, alertChannel: 'webforx/alerts' })).status, 200);
  const posts = () => mock.calls.filter((c) => c.path === '/mm/api/v4/posts' && /Outage Co/.test(c.body.message));
  assert.equal((await admin.post(`/api/v1/campaigns/products/${p.id}/test-alert`)).status, 200);
  assert.equal(posts().length, 1); assert.equal(posts()[0].body.channel_id, 'chan-alerts');

  const people = ['one@out.example', 'two@out.example', 'three@out.example'];
  for (const email of people) await C('/contacts', { email, productId: p.id, consentBasis: 'opt_in' });
  const s = (await C('/sequences', { productId: p.id, name: 'During outage', steps: [{ subject: 'Hello', body: 'Hi' }] })).data.sequence;
  mock.state.resendDown = 503;
  assert.equal((await admin.post(`/api/v1/campaigns/sequences/${s.id}/status`, { status: 'active' })).data.enrolled, 3);
  const problem = async () => (await admin.get(`/api/v1/campaigns/problems?workspaceId=${team.id}`)).data.problems.find((x) => x.productId === p.id);
  const mails = () => mock.state.resend.filter((m) => people.includes(m.to[0])).map((m) => m.to[0]).sort();
  const tries = () => mock.calls.filter((c) => c.path === '/resend/emails' && people.includes(c.body.to[0])).length;
  const wait = () => db.prepare('UPDATE cmp_send_health SET next_try_at = 0 WHERE product_id = ?').run(p.id);

  await tickCampaigns();
  assert.equal(tries(), 1, 'the first failure stops the batch');
  let now = await problem();
  assert.match(now.error, /HTTP 503/); assert.equal(now.waiting, 3); assert.equal(now.alert, 'pending');
  assert.equal(posts().length, 1, 'one failed try is not an outage yet');
  assert.ok(now.nextTryAt - now.lastTriedAt <= 60000, 'the second try, and so the alert, comes within a minute or so');
  await tickCampaigns();
  assert.equal(tries(), 1, 'a dead server is not hammered on every tick');

  mock.state.mmDown = true; wait(); await tickCampaigns();
  assert.equal((await problem()).alert, 'failed', 'a failed alert is visible');
  mock.state.mmDown = false; wait(); await tickCampaigns();
  assert.equal((await problem()).alert, 'sent');
  for (let i = 0; i < 8; i++) { wait(); await tickCampaigns(); }
  const alerts = () => posts().filter((c) => /cannot send email/.test(c.body.message) );
  assert.equal(new Set(alerts().map((c) => c.body.message)).size, 1);
  assert.equal(alerts().length, 2, 'one refused by Mattermost, one delivered, then silence');
  assert.match(alerts()[1].body.message, /3 people are waiting/); assert.ok(alerts()[1].body.message.includes(`/app/campaigns/products/${p.id}`));
  assert.equal(db.prepare("SELECT COUNT(*) n FROM cmp_enrollments WHERE sequence_id = ? AND status = 'active'").get(s.id).n, 3, 'far more than 3 failed tries, and nobody was dropped');
  assert.equal(db.prepare("SELECT COUNT(*) n FROM cmp_messages WHERE product_id = ?").get(p.id).n, 0, 'no pile of failed messages');
  const page = (await admin.get(`/api/v1/campaigns/products/${p.id}`)).data;
  assert.match(page.product.problem.error, /503/); assert.equal(page.stats.sent, 0);
  assert.equal(page.recent.filter((e) => e.type === 'cannot_send').length, 1);

  mock.state.resendDown = 0; wait(); await tickCampaigns(); wait(); await tickCampaigns();
  assert.deepEqual(mails(), [...people].sort(), 'everyone exactly once');
  assert.equal(await problem(), undefined);
  assert.equal(posts().filter((c) => /sending email again/.test(c.body.message)).length, 1);
  assert.equal((await admin.get(`/api/v1/campaigns/products/${p.id}`)).data.recent.filter((e) => e.type === 'sending_restored').length, 1);

  // Down again within the hour: no second chat alert, but workflows still get both events.
  const chat = posts().length;
  const again = (await C('/sequences', { productId: p.id, name: 'Down again', steps: [{ subject: 'Again', body: 'Hi' }] })).data.sequence;
  mock.state.resendDown = 503;
  await admin.post(`/api/v1/campaigns/sequences/${again.id}/status`, { status: 'active' });
  for (let i = 0; i < 3; i++) { wait(); await tickCampaigns(); }
  const events = async (type) => (await admin.get(`/api/v1/campaigns/products/${p.id}`)).data.recent.filter((e) => e.type === type).length;
  assert.equal(await events('cannot_send'), 2);
  mock.state.resendDown = 0; wait(); await tickCampaigns();
  assert.equal(await events('sending_restored'), 2);
  assert.equal(posts().length, chat, 'at most one alert an hour');
});

test('outage: one refused recipient does not stop the others, and a missing sender is reported', async () => {
  const { tickCampaigns } = await import('../server/src/campaigns/engine.js');
  const { getDb } = await import('../server/src/db.js');
  const p = (await admin.get(`/api/v1/campaigns/overview?workspaceId=${team.id}`)).data.products.find((x) => x.name === 'Outage Co');
  mock.state.resendReject = ['one@out.example'];
  const s = (await C('/sequences', { productId: p.id, name: 'One bad address', steps: [{ subject: 'Second', body: 'Hi' }] })).data.sequence;
  await admin.post(`/api/v1/campaigns/sequences/${s.id}/status`, { status: 'active' });
  await tickCampaigns();
  const second = () => mock.state.resend.filter((m) => m.subject === 'Second').map((m) => m.to[0]).sort();
  assert.deepEqual(second(), ['three@out.example', 'two@out.example']);
  const problems = async () => (await admin.get(`/api/v1/campaigns/problems?workspaceId=${team.id}`)).data.problems.filter((x) => x.productId === p.id);
  assert.deepEqual(await problems(), [], 'a bad address is not an outage');
  mock.state.resendReject = [];
  await admin.del(`/api/v1/connections/${p.settings.senderConnectionId}`);
  getDb().prepare('UPDATE cmp_enrollments SET next_at = 0 WHERE sequence_id = ? AND status = ?').run(s.id, 'active');
  await tickCampaigns();
  assert.match((await problems())[0].error, /sending connection was removed/i);
  await admin.post(`/api/v1/campaigns/sequences/${s.id}/status`, { status: 'paused' });
  assert.deepEqual(await problems(), [], 'nobody is waiting, so nothing is shown');
});

test('outage: which failures affect everyone', async () => {
  const { isOutage } = await import('../server/src/campaigns/health.js');
  const { deliver } = await import('../server/src/campaigns/senders.js');
  const s = { fromEmail: 'hi@mail.example' };
  const yes = [{ code: 'ECONNREFUSED' }, { code: 'ENOTFOUND' }, { code: 'EAUTH', responseCode: 535 }, { code: 'EENVELOPE', command: 'MAIL FROM', responseCode: 550 }, { responseCode: 421 }, { status: 401 }, { status: 429 }, { status: 500 },
    { status: 400, message: 'Email address is not verified: hi@mail.example' }, { status: 400, message: 'Account is suspended' }, {}];
  const no = [{ code: 'EENVELOPE', command: 'RCPT TO', responseCode: 550 }, { code: 'EMESSAGE', responseCode: 554 }, { status: 422 }, { status: 400, message: 'Email address is not verified: someone@else.example' }];
  for (const e of yes) assert.equal(isOutage(e, s), true, JSON.stringify(e));
  for (const e of no) assert.equal(isOutage(e, s), false, JSON.stringify(e));
  // A real refused SMTP connection, not a made-up error object.
  const real = await deliver({ row: { connector: 'smtp' }, cred: { host: '127.0.0.1', port: 1, security: 'none' } }, s, { to: 'a@b.example', subject: 'x', text: 'x', messageId: 'm' }).then(() => null, (e) => e);
  assert.ok(real); assert.equal(isOutage(real, s), true, `${real.code} ${real.message}`);
});

// ---------------- automatic reply detection ----------------
const googleSa = () => JSON.stringify({ client_email: 'svc@x.iam.gserviceaccount.com', private_key: crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' }), token_uri: 'https://oauth2.googleapis.com/token' });
const GMAIL = 'https://gmail.googleapis.com/gmail/v1/users/me';
let mailNo = 0;
/** Put a message in the pretend mailbox. */
const arrive = (from, headers = {}, { at = Date.now(), ...rest } = {}) => { const m = { id: `gm${++mailNo}`, at, headers: { From: from, Subject: 'Re: Hello', ...headers }, ...rest }; (mock.state.mailbox ||= []).push(m); return m; };

test('replies: a real answer stops follow-ups by itself; out-of-office and strangers do not', async () => {
  const { checkReplies } = await import('../server/src/campaigns/replies.js');
  const { getDb } = await import('../server/src/db.js');
  const db = getDb();
  Object.assign(config.providerOverrides, { [GMAIL]: `${mock.base}/gmail`, 'https://oauth2.googleapis.com/token': `${mock.base}/google/token` });
  const resend = (await admin.post('/api/v1/connections', { workspaceId: team.id, connector: 'resend', name: 'Resend replies', data: { apiKey: 're_rep' } })).data.connection.id;
  const mm = (await admin.post('/api/v1/connections', { workspaceId: team.id, connector: 'mattermost', name: 'MM replies', data: { serverUrl: `${mock.base}/mm`, accessToken: 'mm-token' } })).data.connection.id;
  const box = (await admin.post('/api/v1/connections', { workspaceId: team.id, connector: 'google', name: 'Hello mailbox', data: { authMethod: 'serviceAccount', serviceAccountJson: googleSa(), impersonate: 'hello@reply.example' } })).data.connection.id;
  const base = { senderConnectionId: resend, fromEmail: 'hello@reply.example', postalAddress: '1 Road', sendWindow: anyWindow, warmup: { enabled: false }, dailyLimit: 100 };
  const mk = async (name) => (await C('/products', { name, url: 'https://reply.example', settings: base })).data.product;
  const a = await mk('Reply A'); const b = await mk('Reply B');
  const patch = (p, settings) => admin.patch(`/api/v1/campaigns/products/${p.id}`, { settings });
  assert.equal((await patch(a, { replyConnectionId: resend })).status, 400, 'only a Google connection has a mailbox to watch');
  assert.equal((await admin.post(`/api/v1/campaigns/products/${a.id}/check-replies`)).status, 400, 'nothing chosen yet');

  const names = ['threaded', 'fresh', 'ooo', 'bounce', 'plus+test', 'both', 'silent', 'keep', 'archived'];
  const people = names.map((x) => `${x}@people.example`);
  for (const email of people) await C('/contacts', { email, productId: a.id, consentBasis: 'opt_in' });
  await C('/contacts', { email: 'both@people.example', productId: b.id, consentBasis: 'opt_in' });
  const steps = [{ subject: 'Hello', body: 'Hi' }, { subject: 'Following up', body: 'Hi again', delayHours: 48 }];
  const seqOf = async (p, name, settings) => { const s = (await C('/sequences', { productId: p.id, name, steps, ...(settings ? { settings } : {}) })).data.sequence; await admin.post(`/api/v1/campaigns/sequences/${s.id}/status`, { status: 'active' }); return s; };
  const sa = await seqOf(a, 'A'); const sb = await seqOf(b, 'B'); const news = await seqOf(a, 'Never stops', { trigger: 'audience', stopOnReply: false });
  await C('/send-now', { ignoreWindow: true });
  db.prepare("UPDATE cmp_messages SET provider_id = 'ses-0100-' || contact_id || '-' || product_id WHERE product_id IN (?,?)").run(a.id, b.id); // like SES, which reports the part before the @
  const cid = (email) => db.prepare('SELECT id FROM cmp_contacts WHERE email = ? AND workspace_id = ?').get(email, team.id).id;
  const ref = (email, p) => `<ses-0100-${cid(email)}-${p.id}@us-east-1.amazonses.com>`;
  const status = (email, s) => { const e = db.prepare('SELECT status, stop_reason FROM cmp_enrollments WHERE contact_id = ? AND sequence_id = ?').get(cid(email), s.id); return e.status + (e.stop_reason ? `:${e.stop_reason}` : ''); };
  const events = (email) => db.prepare("SELECT * FROM cmp_events WHERE contact_id = ? AND type = 'reply'").all(cid(email));

  assert.equal((await patch(a, { replyConnectionId: box })).status, 200); await patch(b, { replyConnectionId: box });
  await sleep(5);
  arrive('Threaded <threaded@people.example>', { 'In-Reply-To': ref('threaded@people.example', a) });
  arrive('Fresh@People.Example', { Subject: 'A question' });
  arrive('ooo@people.example', { 'In-Reply-To': ref('ooo@people.example', a), 'Auto-Submitted': 'auto-replied', Subject: 'Out of office' });
  arrive('Mail Delivery <mailer-daemon@people.example>', { 'Content-Type': 'multipart/report; report-type=delivery-status' });
  arrive('plus@people.example', { References: `<other@x> ${ref('plus+test@people.example', a)}` });
  arrive('both@people.example', { 'In-Reply-To': ref('both@people.example', b) });
  arrive("'Silent' via Hello <hello@reply.example>", { 'X-Original-From': 'silent@people.example', Precedence: 'list' });
  arrive('stranger@elsewhere.example', { 'In-Reply-To': ref('keep@people.example', a) });
  arrive('archived@people.example', {}, { deleted: true });
  mock.state.gmailPage = 4; // several pages
  const contactsBefore = db.prepare('SELECT COUNT(*) n FROM cmp_contacts').get().n;
  await checkReplies();

  assert.equal(status('threaded@people.example', sa), 'stopped:replied');
  assert.equal(status('fresh@people.example', sa), 'stopped:replied', 'a new email instead of pressing Reply counts too');
  assert.equal(status('plus+test@people.example', sa), 'stopped:replied', 'answered without the +tag');
  assert.equal(status('silent@people.example', sa), 'stopped:replied', 'a shared address run as a Google Group');
  assert.equal(status('ooo@people.example', sa), 'active', 'out of office');
  assert.equal(status('bounce@people.example', sa), 'active', 'delivery failure notice');
  assert.equal(status('keep@people.example', sa), 'active', 'a stranger answering a forwarded email');
  assert.equal(status('archived@people.example', sa), 'active', 'a message deleted meanwhile is skipped');
  assert.equal(status('threaded@people.example', news), 'active', 'a sequence set to ignore replies');
  assert.equal(status('both@people.example', sb), 'stopped:replied'); assert.equal(status('both@people.example', sa), 'active', 'an answer to one product leaves the other alone');
  assert.equal(db.prepare('SELECT COUNT(*) n FROM cmp_contacts').get().n, contactsBefore, 'nobody is added');
  assert.equal(events('both@people.example')[0].message_id, db.prepare('SELECT id FROM cmp_messages WHERE provider_id = ?').get(ref('both@people.example', b).slice(1).split('@')[0]).id, 'credited to the email they answered');

  await checkReplies(); await patch(a, { replyConnectionId: '' }); await patch(a, { replyConnectionId: box }); await checkReplies();
  assert.equal(events('threaded@people.example').length, 1, 'counted once, also when the mailbox is read from the start again');
  assert.equal((await admin.get(`/api/v1/campaigns/products/${a.id}`)).data.stats.replied, 4);
  // Only headers were asked for, and no text or sender is kept.
  const reads = mock.calls.filter((c) => /^\/gmail\/messages\/gm/.test(c.path));
  assert.ok(reads.length && reads.every((c) => c.query.format === 'metadata' && !/snippet|body/.test(c.query.fields)));
  assert.deepEqual(Object.keys(db.prepare('SELECT * FROM cmp_reply_seen').get()), ['connection_id', 'message_id', 'seen_at']);

  // Marked by hand first: the same reply is not recorded twice.
  const m = arrive('ooo@people.example', { 'In-Reply-To': ref('ooo@people.example', a) });
  await sleep(5);
  const { markReplied } = await import('../server/src/campaigns/store.js');
  markReplied(team.id, 'ooo@people.example', { productId: a.id });
  await checkReplies(); assert.equal(events('ooo@people.example').length, 1, m.id);

  // An answer from before a sequence started does not stop that sequence.
  arrive('keep@people.example', {}, { at: Date.now() - 3 * 3600e3 });
  db.prepare('UPDATE cmp_messages SET created_at = created_at - ? WHERE contact_id = ?').run(4 * 3600e3, cid('keep@people.example'));
  await patch(a, { replyConnectionId: '' }); await patch(a, { replyConnectionId: box }); await checkReplies();
  assert.equal(events('keep@people.example').length, 1); assert.equal(status('keep@people.example', sa), 'active');

  // Two answers found in one check, with a sequence started between them: the newer one must stop that sequence.
  const late = await seqOf(a, 'Started later'); const old = Date.now();
  db.prepare('UPDATE cmp_enrollments SET enrolled_at = ? WHERE sequence_id = ?').run(old - 3600e3, late.id);
  arrive('archived@people.example', {}, { at: old - 2 * 3600e3 }); arrive('archived@people.example', {}, { at: old });
  db.prepare('UPDATE cmp_messages SET created_at = created_at - ? WHERE contact_id = ?').run(4 * 3600e3, cid('archived@people.example'));
  await patch(a, { replyConnectionId: '' }); await patch(a, { replyConnectionId: box }); await checkReplies();
  assert.equal(events('archived@people.example').length, 2); assert.equal(status('archived@people.example', late), 'stopped:replied');

  // The mailbox cannot be read: visible, one alert, and replies that came in meanwhile are found afterwards.
  await patch(a, { alertConnectionId: mm, alertChannel: 'webforx/alerts' });
  const posts = (re) => mock.calls.filter((c) => c.path === '/mm/api/v4/posts' && re.test(c.body.message)).length;
  mock.state.gmailDown = 401;
  const now1 = await admin.post(`/api/v1/campaigns/products/${a.id}/check-replies`);
  assert.equal(now1.status, 502); assert.match(now1.data.error?.message || now1.data.error, /no longer accepts the sign-in/);
  for (let i = 0; i < 5; i++) await checkReplies();
  const probs = async () => (await admin.get(`/api/v1/campaigns/problems?workspaceId=${team.id}`)).data.replyProblems.map((x) => x.productName);
  assert.deepEqual(await probs(), ['Reply A', 'Reply B']);
  assert.equal(posts(/not being checked/), 1);
  arrive('bounce@people.example', { 'In-Reply-To': ref('bounce@people.example', a) });
  mock.state.gmailDown = 0;
  const back = await admin.post(`/api/v1/campaigns/products/${a.id}/check-replies`);
  assert.equal(back.status, 200); assert.equal(back.data.replies, 1); assert.equal(back.data.address, 'hello@wftconnect.com');
  assert.equal(status('bounce@people.example', sa), 'stopped:replied');
  assert.deepEqual(await probs(), []); assert.equal(posts(/being checked again/), 1);

  await admin.del(`/api/v1/connections/${box}`);
  assert.deepEqual(await probs(), ['Reply A', 'Reply B'], 'a removed connection is not silent');
  await patch(a, { replyConnectionId: '' }); await patch(b, { replyConnectionId: '' });
  assert.deepEqual(await probs(), []);
});

test('replies: telling a person from a machine', async () => {
  const { isAutomatic } = await import('../server/src/campaigns/replies.js');
  const auto = [{ 'auto-submitted': 'auto-replied' }, { 'auto-submitted': 'auto-generated; owner' }, { 'x-autoreply': 'yes' }, { 'x-auto-response-suppress': 'All' }, { precedence: 'bulk' }, { 'content-type': 'multipart/report; report-type=disposition-notification' },
    { 'return-path': '<>' }, { from: 'No Reply <no-reply@x.example>' }, { subject: 'Automatic reply: Hello' }, { subject: 'Out of Office Re: Hello' }, { subject: 'Réponse automatique : Hello' }, { subject: 'OOO: back Monday' }];
  const human = [{}, { 'auto-submitted': 'no' }, { subject: 'Re: Hello' }, { subject: 'Re: Out of office hours?' }, { precedence: 'list' }, { subject: 'Automation question' }, { 'return-path': '<ada@x.example>' }, { from: 'ada@x.example', 'content-type': 'multipart/alternative' }];
  for (const h of auto) assert.equal(isAutomatic(h), true, JSON.stringify(h));
  for (const h of human) assert.equal(isAutomatic(h), false, JSON.stringify(h));
});
