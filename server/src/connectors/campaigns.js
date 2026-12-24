// Campaigns as workflow steps (add contacts, track product events, enroll, stage, replies) and a trigger that
// starts workflows when campaign events happen (sign-ups, unsubscribes, bounces, clicks, replies…).
import { getDb, j } from '../db.js';
import { log } from '../logger.js';
import { bus } from '../engine/events.js';
import { enqueue } from '../engine/queue.js';
import { F } from './registry.js';
import { STAGES, BASES, upsertContact, setStage, productEvent, enroll, unsubscribe, markReplied, contactByEmail, normEmail, autoEnroll } from '../campaigns/store.js';

const db = () => getDb();
function product(ws, ref) {
  const p = db().prepare('SELECT * FROM cmp_products WHERE workspace_id = ? AND (id = ? OR slug = ? OR lower(name) = lower(?))').get(ws, String(ref || ''), String(ref || ''), String(ref || ''));
  if (!p) throw Object.assign(new Error(`No campaign product "${ref}" in this workspace (use its ID, slug or name)`), { noRetry: true });
  return p;
}
const contactOut = (c) => {
  const mem = db().prepare('SELECT m.product_id, p.name, m.stage, m.status, m.consent_basis FROM cmp_memberships m JOIN cmp_products p ON p.id = m.product_id WHERE m.contact_id = ?').all(c.id);
  return { id: c.id, email: c.email, firstName: c.first_name, lastName: c.last_name, company: c.company, tags: j(c.tags, []), attributes: j(c.attributes, {}), products: mem.map((m) => ({ productId: m.product_id, name: m.name, stage: m.stage, status: m.status, consentBasis: m.consent_basis })) };
};
const productField = F.str('product', 'Product', { required: true, placeholder: 'apexpredict', help: 'The campaign product\'s slug, name or ID (Campaigns → Products).' });
const emailField = F.str('email', 'Email', { required: true, placeholder: '{{ $json.email }}' });

// Events that may start workflows. stage_changed/enrolled are excluded so a workflow can't trigger itself in a loop.
export const TRIGGERABLE = ['signup', 'activated', 'subscribed', 'churned', 'form_submit', 'confirmed', 'unsubscribe', 'bounce', 'complaint', 'click', 'open', 'reply', 'send_failed', 'cannot_send', 'sending_restored'];

export const campaigns = {
  id: 'campaigns', name: 'Campaigns', category: 'Marketing', icon: 'megaphone', color: '#0f766e',
  description: 'Contacts, product events and email sequences for your products. Consent and unsubscribes are enforced automatically.',
  triggers: [{
    id: 'onEvent', name: 'Campaign event', triggerKind: 'event', description: 'Starts when something happens to a contact: sign-up, unsubscribe, bounce, complaint, click, reply…',
    fields: [F.str('product', 'Product (blank = any)', { placeholder: 'wftconnect' }), F.str('types', 'Event types', { default: 'signup', help: `Comma-separated: ${TRIGGERABLE.join(', ')}, or your own app event names.` })],
    run: async ({ items }) => items,
  }],
  actions: [
    { id: 'upsertContact', name: 'Add or update contact', mode: 'perItem', description: 'Creates the contact if new and adds them to the product\'s list with a consent basis.',
      fields: [productField, emailField, F.str('firstName', 'First name'), F.str('lastName', 'Last name'), F.str('company', 'Company'),
        F.sel('consentBasis', 'Why may we email them?', BASES.map((b) => ({ value: b, label: { opt_in: 'They opted in', customer: 'They are a customer/user', legitimate_interest: 'B2B legitimate interest', unknown: 'Unknown (will not be emailed)' }[b] })), { default: 'opt_in', required: true }),
        F.sel('stage', 'Stage', ['', ...STAGES], { default: '' }), F.str('tags', 'Tags (comma-separated)'), F.json('attributes', 'Extra attributes (JSON)')],
      async run({ params: p, workflow }) {
        const prod = product(workflow.workspaceId, p.product);
        const out = upsertContact(workflow.workspaceId, { email: p.email, first_name: p.firstName, last_name: p.lastName, company: p.company },
          { productId: prod.id, consent: { basis: p.consentBasis || 'opt_in', source: `workflow: ${workflow.name}` }, stage: p.stage || undefined, tags: p.tags, attributes: typeof p.attributes === 'object' ? p.attributes : undefined, source: 'workflow' });
        if (out.newMember) autoEnroll(out.contact.id, prod.id, { kind: 'audience' });
        return { created: out.created, addedToList: out.newMember, ...contactOut(out.contact) };
      } },
    { id: 'trackEvent', name: 'Record product event', mode: 'perItem', description: 'Same as your app calling the events endpoint: moves the stage, attributes conversions, starts or stops sequences.',
      fields: [productField, emailField, F.str('type', 'Event', { required: true, default: 'signup', help: 'signup → trial, activated → active, subscribed → active, churned → churned, or any name of your own.' }), F.json('attributes', 'Attributes (JSON)')],
      run: async ({ params: p, workflow }) => productEvent(product(workflow.workspaceId, p.product), { type: p.type, email: p.email, attributes: typeof p.attributes === 'object' ? p.attributes : undefined }) },
    { id: 'setStage', name: 'Set stage', mode: 'perItem', fields: [productField, emailField, F.sel('stage', 'Stage', STAGES, { required: true, default: 'trial' })],
      async run({ params: p, workflow }) {
        const prod = product(workflow.workspaceId, p.product); const c = contactByEmail(workflow.workspaceId, normEmail(p.email) || '');
        if (!c) throw Object.assign(new Error(`No contact ${p.email}`), { noRetry: true });
        const m = setStage(c.id, prod.id, p.stage, { reason: `workflow: ${workflow.name}` });
        if (!m) throw Object.assign(new Error(`${p.email} is not on ${prod.name}'s list — add them first`), { noRetry: true });
        return { email: c.email, stage: m.stage };
      } },
    { id: 'enroll', name: 'Add to sequence', mode: 'perItem', description: 'Enroll a contact in an email sequence. Unsubscribed, suppressed or unconsented contacts are skipped.',
      fields: [F.str('sequence', 'Sequence ID or name', { required: true }), emailField],
      async run({ params: p, workflow }) {
        const s = db().prepare('SELECT * FROM cmp_sequences WHERE workspace_id = ? AND (id = ? OR lower(name) = lower(?))').get(workflow.workspaceId, String(p.sequence), String(p.sequence));
        if (!s) throw Object.assign(new Error(`No sequence "${p.sequence}"`), { noRetry: true });
        const c = contactByEmail(workflow.workspaceId, normEmail(p.email) || '');
        if (!c) return { enrolled: false, reason: 'no such contact' };
        const r = enroll(s, c.id, { manual: true });
        return { enrolled: r.ok, reason: r.reason || null, sequence: s.name, email: c.email };
      } },
    { id: 'unsubscribe', name: 'Unsubscribe contact', mode: 'perItem', fields: [F.str('product', 'Product (blank = all brands)'), emailField],
      async run({ params: p, workflow }) {
        const c = contactByEmail(workflow.workspaceId, normEmail(p.email) || ''); if (!c) return { ok: false, reason: 'no such contact' };
        unsubscribe(c.id, p.product ? product(workflow.workspaceId, p.product).id : null, { scope: p.product ? 'product' : 'all', source: `workflow: ${workflow.name}` });
        return { ok: true, email: c.email, scope: p.product ? 'product' : 'all' };
      } },
    { id: 'markReplied', name: 'Mark as replied', mode: 'perItem', description: 'Stops follow-ups for someone who answered (pair with the Gmail "new email" trigger).',
      fields: [emailField, F.str('product', 'Product (blank = all)')],
      run: async ({ params: p, workflow }) => markReplied(workflow.workspaceId, p.email, { productId: p.product ? product(workflow.workspaceId, p.product).id : undefined }) },
    { id: 'getContact', name: 'Get contact', mode: 'perItem', fields: [emailField],
      async run({ params: p, workflow }) { const c = contactByEmail(workflow.workspaceId, normEmail(p.email) || ''); return c ? { found: true, ...contactOut(c) } : { found: false, email: p.email }; } },
  ],
};

// Dispatch campaign events to active workflows with a "Campaign event" trigger in the same workspace.
let wired = false;
export function wireCampaignTriggers() {
  if (wired) return; wired = true;
  bus.on('campaign:event', (ev) => {
    if (['stage_changed', 'enrolled', 'subscribed_list', 'pending_confirmation', 'soft_bounce'].includes(ev.type)) return; // internal bookkeeping; also prevents loops
    try {
      const wfs = db().prepare("SELECT * FROM workflows WHERE workspace_id = ? AND active = 1 AND definition LIKE '%campaigns.onEvent%'").all(ev.workspaceId);
      if (!wfs.length) return;
      const prod = ev.productId ? db().prepare('SELECT id, slug, name FROM cmp_products WHERE id = ?').get(ev.productId) : null;
      const c = ev.contactId ? db().prepare('SELECT * FROM cmp_contacts WHERE id = ?').get(ev.contactId) : null;
      for (const wf of wfs) {
        for (const n of j(wf.definition, { nodes: [] }).nodes.filter((x) => x.type === 'campaigns.onEvent' && !x.disabled)) {
          const types = String(n.params?.types || 'signup').split(',').map((t) => t.trim().toLowerCase()).filter(Boolean);
          if (!types.includes(ev.type)) continue;
          const want = String(n.params?.product || '').trim().toLowerCase();
          if (want && (!prod || ![prod.id, prod.slug, prod.name.toLowerCase()].includes(want))) continue;
          enqueue({ workflow: wf, triggerNodeId: n.id, mode: 'event', items: [{ json: { event: ev.type, eventId: ev.id, product: prod ? { id: prod.id, slug: prod.slug, name: prod.name } : null,
            contact: c ? { id: c.id, email: c.email, firstName: c.first_name, lastName: c.last_name, company: c.company } : null, sequenceId: ev.sequenceId, data: ev.data, at: new Date().toISOString() } }] });
        }
      }
    } catch (e) { log.warn('campaign trigger dispatch failed', { error: e.message }); }
  });
}
