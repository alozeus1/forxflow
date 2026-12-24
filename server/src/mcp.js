// Model Context Protocol server (Streamable HTTP transport, JSON responses) at POST /mcp.
// Auth: "Authorization: Bearer ffk_..." API key with the "mcp" scope; every tool also checks its own scope.
// Lets agents (Claude Code, Codex, Hermes, Muse, any MCP client) discover, build, run and debug workflows.
import { Router, json } from 'express';
import { getDb, j } from './db.js';
import { uid } from './crypto.js';
import { wsAccess, HttpError } from './auth.js';
import { audit } from './audit.js';
import { catalog, getNodeType, visibleTo } from './connectors/registry.js';
import { serializeWorkflow, serializeExecution, webhookUrls } from './routes/util.js';
import { createWorkflow, runWorkflowNow } from './routes/workflows.js';
import { normalizeDefinition, validateDefinition } from './engine/validate.js';
import { syncWorkflowTriggers } from './engine/triggers.js';
import { enqueue, waitForExecution } from './engine/queue.js';
import { TEMPLATES, installTemplate } from './templates.js';
import { datastoreApi } from './engine/datastore.js';
import { log } from './logger.js';

const SUPPORTED = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const SERVER_INFO = { name: 'forxflow', title: 'ForxFlow automation (Web Forx Technology Limited)', version: '1.0.0' };

const obj = (properties, required = []) => ({ type: 'object', properties, required, additionalProperties: false });
const slug = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 40);

const DEFINITION_HELP = 'Workflow definition: { nodes: [{ id, type, name, position:{x,y}, params:{...}, credentialId?, settings?:{retries,retryDelayMs,onError:"stop"|"continue"|"errorOutput",timeoutMs} }], edges: [{ source, sourceHandle:"main"|"true"|"false"|"case_0"|"error"…, target, targetHandle:"in0"|"in1" }] }. Use list_node_types / describe_node_type for valid types and params. Parameters accept {{ expressions }} e.g. {{ $json.email }}, {{ $node["Step"].json.id }}, {{ $vars.KEY }}, {{ $trigger.field }}.';

const STATIC_TOOLS = [
  { name: 'list_workflows', title: 'List workflows', description: 'List workflows in this workspace with id, name, description, active state and how they are triggered.', inputSchema: obj({ query: { type: 'string', description: 'Optional search text' } }), scope: 'workflows:read', annotations: { readOnlyHint: true } },
  { name: 'get_workflow', description: 'Get a workflow\'s full definition, webhook URLs and validation status.', inputSchema: obj({ workflowId: { type: 'string' } }, ['workflowId']), scope: 'workflows:read', annotations: { readOnlyHint: true } },
  { name: 'run_workflow', description: 'Run a workflow now with an input object and return its result (waits up to timeoutSeconds).', inputSchema: obj({ workflowId: { type: 'string' }, input: { type: 'object', description: 'Becomes $json of the trigger', additionalProperties: true }, wait: { type: 'boolean', default: true }, timeoutSeconds: { type: 'number', default: 60 } }, ['workflowId']), scope: 'workflows:run' },
  { name: 'get_execution', description: 'Get an execution: status, error, per-step status/duration and final output.', inputSchema: obj({ executionId: { type: 'string' }, includeStepOutputs: { type: 'boolean', default: false } }, ['executionId']), scope: 'executions:read', annotations: { readOnlyHint: true } },
  { name: 'list_executions', description: 'List recent executions, optionally filtered by workflow or status (success, error, running, waiting, queued, canceled).', inputSchema: obj({ workflowId: { type: 'string' }, status: { type: 'string' }, limit: { type: 'number', default: 20 } }), scope: 'executions:read', annotations: { readOnlyHint: true } },
  { name: 'retry_execution', description: 'Retry a failed execution. Default resumes from the failed step (no duplicate side effects); fromStart re-runs everything.', inputSchema: obj({ executionId: { type: 'string' }, fromStart: { type: 'boolean', default: false } }, ['executionId']), scope: 'executions:write' },
  { name: 'list_node_types', description: 'List available node types (triggers and actions) grouped by app, to build workflows.', inputSchema: obj({ app: { type: 'string', description: 'Optional connector id filter e.g. mattermost, taiga, googleSheets' } }), scope: 'workflows:read', annotations: { readOnlyHint: true } },
  { name: 'describe_node_type', description: 'Get the parameter schema of a node type (e.g. "mattermost.postMessage").', inputSchema: obj({ type: { type: 'string' } }, ['type']), scope: 'workflows:read', annotations: { readOnlyHint: true } },
  { name: 'list_connections', description: 'List saved app connections (id, app, name, status). Secrets are never returned. Use the id as a node\'s credentialId.', inputSchema: obj({}), scope: 'connections:read', annotations: { readOnlyHint: true } },
  { name: 'validate_workflow', description: 'Validate a workflow definition without saving. ' + DEFINITION_HELP, inputSchema: obj({ definition: { type: 'object', additionalProperties: true } }, ['definition']), scope: 'workflows:read', annotations: { readOnlyHint: true } },
  { name: 'create_workflow', description: 'Create a new (inactive) workflow. ' + DEFINITION_HELP, inputSchema: obj({ name: { type: 'string' }, description: { type: 'string' }, definition: { type: 'object', additionalProperties: true } }, ['name', 'definition']), scope: 'workflows:write' },
  { name: 'update_workflow', description: 'Update a workflow\'s name, description and/or definition (creates a new version; old versions can be restored in the UI).', inputSchema: obj({ workflowId: { type: 'string' }, name: { type: 'string' }, description: { type: 'string' }, definition: { type: 'object', additionalProperties: true } }, ['workflowId']), scope: 'workflows:write' },
  { name: 'set_workflow_active', description: 'Activate or deactivate a workflow (activates its webhooks, schedules and polling triggers).', inputSchema: obj({ workflowId: { type: 'string' }, active: { type: 'boolean' } }, ['workflowId', 'active']), scope: 'workflows:write', annotations: { destructiveHint: false } },
  { name: 'list_templates', description: 'List ready-made workflow templates.', inputSchema: obj({}), scope: 'workflows:read', annotations: { readOnlyHint: true } },
  { name: 'install_template', description: 'Create a workflow from a template id.', inputSchema: obj({ templateId: { type: 'string' } }, ['templateId']), scope: 'workflows:write' },
  { name: 'social_list_channels', description: 'List connected social media channels (connection id, platform, character limit) available to the social planner.', inputSchema: obj({}), scope: 'workflows:read', annotations: { readOnlyHint: true } },
  { name: 'social_list_posts', description: 'List scheduled, published, failed or draft social posts.', inputSchema: obj({ status: { type: 'string', description: 'draft | scheduled | published | partial | failed' } }), scope: 'workflows:read', annotations: { readOnlyHint: true } },
  { name: 'social_schedule_post', description: 'Schedule (or save as draft for human review) a social media post to one or more channels. Respect each channel\'s character limit.', inputSchema: obj({ content: { type: 'string' }, channelIds: { type: 'array', items: { type: 'string' } }, scheduledAt: { type: 'string', description: 'ISO 8601; omit to publish immediately' }, mediaUrl: { type: 'string' }, draft: { type: 'boolean', default: true, description: 'Default true: a human approves in the planner' } }, ['content', 'channelIds']), scope: 'workflows:write' },
  { name: 'datastore_get', description: 'Read a row from the workspace data store.', inputSchema: obj({ table: { type: 'string' }, key: { type: 'string' } }, ['table', 'key']), scope: 'datastore:read', annotations: { readOnlyHint: true } },
  { name: 'datastore_set', description: 'Write (merge) a row in the workspace data store.', inputSchema: obj({ table: { type: 'string' }, key: { type: 'string' }, data: { type: 'object', additionalProperties: true } }, ['table', 'key', 'data']), scope: 'datastore:write' },
  { name: 'campaign_overview', description: 'Marketing campaign results per product for the last N days: sent, open/click rates, replies, unsubscribes, bounces, sign-ups and conversions attributed to email, contacts by stage, and each sequence.', inputSchema: obj({ days: { type: 'number', default: 30 } }), scope: 'campaigns:read', annotations: { readOnlyHint: true } },
  { name: 'campaign_contact_upsert', description: 'Add or update a marketing contact on a product\'s list. consentBasis is required for new list members: opt_in (they asked), customer (they use the product), legitimate_interest (B2B, relevant to their job), unknown (never emailed). Never add people without a lawful basis.', inputSchema: obj({ product: { type: 'string', description: 'Product slug, name or ID' }, email: { type: 'string' }, firstName: { type: 'string' }, lastName: { type: 'string' }, company: { type: 'string' }, consentBasis: { type: 'string', enum: ['opt_in', 'customer', 'legitimate_interest', 'unknown'] }, stage: { type: 'string', enum: ['lead', 'subscriber', 'trial', 'active', 'churned'] }, tags: { type: 'array', items: { type: 'string' } } }, ['product', 'email', 'consentBasis']), scope: 'campaigns:write' },
  { name: 'campaign_record_event', description: 'Record a product event for a contact (signup, activated, subscribed, churned or a custom name). Moves their stage, stops nurture sequences on conversion and starts event-triggered sequences.', inputSchema: obj({ product: { type: 'string' }, email: { type: 'string' }, type: { type: 'string' } }, ['product', 'email', 'type']), scope: 'campaigns:write' },
  { name: 'campaign_draft_sequence', description: 'Draft an email sequence for a product. It is saved as a DRAFT: a human reviews and activates it in Campaigns. Bodies use Markdown; merge fields: {{ first_name | there }}, {{ company }}, {{ product_name }}; buttons: [[button: Label | https://url]]. An unsubscribe footer and postal address are added automatically.', inputSchema: obj({ product: { type: 'string' }, name: { type: 'string' }, steps: { type: 'array', items: obj({ subject: { type: 'string' }, body: { type: 'string' }, delayHours: { type: 'number' } }, ['subject', 'body']) }, audienceStages: { type: 'array', items: { type: 'string' } } }, ['product', 'name', 'steps']), scope: 'campaigns:write' },
];

function dynamicTools(ws) {
  return getDb().prepare('SELECT * FROM workflows WHERE workspace_id = ? AND active = 1').all(ws).flatMap((w) => {
    const settings = j(w.settings, {});
    if (settings.mcpEnabled === false) return [];
    const trig = j(w.definition).nodes.find((n) => n.type === 'core.manual' || n.type === 'core.subworkflow');
    if (!trig) return [];
    return [{ name: `wf_${slug(w.name)}_${w.id.slice(-4)}`.slice(0, 64), title: w.name, workflowId: w.id, scope: 'workflows:run',
      description: `Run the "${w.name}" automation. ${settings.mcpDescription || w.description || ''} ${trig.params?.inputSchema ? `Input: ${trig.params.inputSchema}` : ''}`.trim(),
      inputSchema: { type: 'object', properties: { input: { type: 'object', additionalProperties: true, description: trig.params?.inputSchema || 'Input passed to the workflow trigger' } } } }];
  });
}

const text = (o) => ({ content: [{ type: 'text', text: typeof o === 'string' ? o : JSON.stringify(o, null, 2) }], ...(typeof o === 'object' ? { structuredContent: Array.isArray(o) ? { items: o } : o } : {}) });

function loadWf(req, id, role, scope) {
  const wf = getDb().prepare('SELECT * FROM workflows WHERE id = ?').get(id);
  if (!wf) throw new HttpError(404, 'Workflow not found');
  wsAccess(req, wf.workspace_id, role, scope);
  return wf;
}

async function callTool(req, name, args = {}) {
  const ws = req.apiKey.workspace_id;
  const db = getDb();
  const tool = STATIC_TOOLS.find((t) => t.name === name) || dynamicTools(ws).find((t) => t.name === name);
  if (!tool) throw new HttpError(404, `Unknown tool ${name}`);
  wsAccess(req, ws, tool.scope.endsWith(':read') ? 'viewer' : tool.scope === 'workflows:run' || tool.scope === 'executions:write' ? 'operator' : 'editor', tool.scope);
  if (tool.workflowId) {
    const wf = loadWf(req, tool.workflowId, 'operator', 'workflows:run');
    return text(await runWorkflowNow({ wf, input: args.input || {}, mode: 'mcp', userId: req.user.id }));
  }
  switch (name) {
    case 'list_workflows': {
      const q = `%${String(args.query || '').toLowerCase()}%`;
      return text(db.prepare('SELECT * FROM workflows WHERE workspace_id = ? AND (lower(name) LIKE ? OR lower(description) LIKE ?) ORDER BY updated_at DESC LIMIT 200').all(ws, q, q).map((w) => serializeWorkflow(w, { full: false })));
    }
    case 'get_workflow': { const wf = loadWf(req, args.workflowId, 'viewer', 'workflows:read'); return text({ workflow: serializeWorkflow(wf), webhooks: webhookUrls(j(wf.definition)), validation: validateDefinition(j(wf.definition), ws) }); }
    case 'run_workflow': {
      const wf = loadWf(req, args.workflowId, 'operator', 'workflows:run');
      const out = await runWorkflowNow({ wf, input: args.input, wait: args.wait !== false, timeoutMs: Math.min(Number(args.timeoutSeconds) || 60, 300) * 1000, mode: 'mcp', userId: req.user.id });
      audit(req, 'workflow.run', { workspaceId: ws, targetType: 'workflow', targetId: wf.id, meta: { via: 'mcp', executionId: out.executionId } });
      return { ...text(out), isError: out.status === 'error' };
    }
    case 'get_execution': {
      const e = db.prepare('SELECT * FROM executions WHERE id = ? AND workspace_id = ?').get(args.executionId, ws);
      if (!e) throw new HttpError(404, 'Execution not found');
      const st = j(e.state, { nodes: {} });
      return text({ ...serializeExecution(e), steps: Object.entries(st.nodes || {}).map(([id, n]) => ({ nodeId: id, name: n.name, type: n.type, status: n.status, durationMs: n.durationMs, attempts: n.attempts, error: n.error, inputItems: n.inputCount,
        ...(args.includeStepOutputs ? { output: Object.fromEntries(Object.entries(n.outputs || {}).map(([h, it]) => [h, it.slice(0, 5).map((i) => i.json)])) } : { outputItems: Object.fromEntries(Object.entries(n.outputs || {}).map(([h, it]) => [h, it.length])) }) })),
        result: (st.result || []).slice(0, 20).map((i) => i.json), logs: (st.logs || []).slice(-30) });
    }
    case 'list_executions': {
      const where = ['workspace_id = ?']; const a = [ws];
      if (args.workflowId) { where.push('workflow_id = ?'); a.push(args.workflowId); }
      if (args.status) { where.push('status = ?'); a.push(args.status); }
      return text(db.prepare(`SELECT * FROM executions WHERE ${where.join(' AND ')} ORDER BY created_at DESC LIMIT ?`).all(...a, Math.min(Number(args.limit) || 20, 100)).map((e) => serializeExecution(e)));
    }
    case 'retry_execution': {
      const e = db.prepare('SELECT * FROM executions WHERE id = ? AND workspace_id = ?').get(args.executionId, ws);
      if (!e) throw new HttpError(404, 'Execution not found');
      const snap = j(e.workflow_snapshot);
      const state = args.fromStart ? null : { nodes: Object.fromEntries(Object.entries(j(e.state, { nodes: {} }).nodes).filter(([, n]) => n.status === 'success' || n.status === 'error-continued')) };
      const id = enqueue({ workflow: { id: snap.id, name: snap.name, workspace_id: ws, definition: snap.definition, settings: snap.settings, version: snap.version }, triggerNodeId: e.trigger_node, items: j(e.input, []), mode: 'retry', userId: req.user.id, retryOf: e.id, state });
      const out = await waitForExecution(id, 60000);
      return text({ executionId: id, status: out.status, error: out.error, result: (out.result || []).map((i) => i.json).slice(0, 20) });
    }
    case 'list_node_types': {
      return text(catalog(ws).filter((c) => !args.app || c.id === args.app).map((c) => ({ app: c.id, name: c.name, category: c.category, needsConnection: !!c.auth || undefined,
        triggers: c.triggers.map((t) => ({ type: t.type, name: t.name, kind: t.triggerKind })), actions: c.actions.map((a) => ({ type: a.type, name: a.name, outputs: a.outputs })) })));
    }
    case 'describe_node_type': {
      const nt = getNodeType(args.type);
      if (!nt || !visibleTo(nt.connector, ws)) throw new HttpError(404, `Unknown node type ${args.type}`);
      const c = catalog(ws).find((x) => x.id === nt.connector.id);
      const d = [...c.actions, ...c.triggers].find((x) => x.type === args.type);
      return text({ ...d, app: c.name, connectionApp: nt.def.authConnectors || nt.connector.authConnectors || (nt.connector.authConnector || (nt.connector.auth ? nt.connector.id : null)) });
    }
    case 'list_connections': return text(db.prepare('SELECT id, connector, name, status FROM connections WHERE workspace_id = ? ORDER BY name').all(ws));
    case 'validate_workflow': return text(validateDefinition(normalizeDefinition(args.definition), ws));
    case 'create_workflow': {
      const def = normalizeDefinition(args.definition);
      const v = validateDefinition(def, ws);
      if (v.errors.some((e) => /Unknown node type|cycle/.test(e.message))) return { ...text({ error: 'Invalid workflow', validation: v }), isError: true };
      const wf = createWorkflow({ workspaceId: ws, name: String(args.name).slice(0, 120), description: String(args.description || '').slice(0, 1000), definition: def, userId: req.user.id, tags: ['created-by-agent'] });
      audit(req, 'workflow.created', { workspaceId: ws, targetType: 'workflow', targetId: wf.id, meta: { via: 'mcp' } });
      return text({ workflowId: wf.id, editorUrl: `/app/workflows/${wf.id}`, validation: v });
    }
    case 'update_workflow': {
      const wf = loadWf(req, args.workflowId, 'editor', 'workflows:write');
      const def = args.definition ? normalizeDefinition(args.definition) : j(wf.definition);
      const v = validateDefinition(def, ws);
      if (v.errors.some((e) => /Unknown node type|cycle/.test(e.message)) || (wf.active && !v.valid)) return { ...text({ error: 'Invalid workflow', validation: v }), isError: true };
      db.prepare('UPDATE workflows SET name = ?, description = ?, definition = ?, version = version + 1, updated_by = ?, updated_at = ? WHERE id = ?')
        .run(args.name ? String(args.name).slice(0, 120) : wf.name, args.description !== undefined ? String(args.description).slice(0, 1000) : wf.description, JSON.stringify(def), req.user.id, Date.now(), wf.id);
      const upd = db.prepare('SELECT * FROM workflows WHERE id = ?').get(wf.id);
      db.prepare('INSERT OR IGNORE INTO workflow_versions (id, workflow_id, version, name, definition, settings, note, created_by, created_at) VALUES (?,?,?,?,?,?,?,?,?)').run(uid('ver_'), upd.id, upd.version, upd.name, upd.definition, upd.settings, 'Updated via MCP', req.user.id, Date.now());
      syncWorkflowTriggers(upd);
      audit(req, 'workflow.updated', { workspaceId: ws, targetType: 'workflow', targetId: wf.id, meta: { via: 'mcp', version: upd.version } });
      return text({ workflowId: wf.id, version: upd.version, validation: v });
    }
    case 'set_workflow_active': {
      const wf = loadWf(req, args.workflowId, 'editor', 'workflows:write');
      if (args.active) { const v = validateDefinition(j(wf.definition), ws); const blocking = [...v.errors, ...v.warnings.filter((w) => /is required|no connection/.test(w.message))]; if (blocking.length) return { ...text({ error: 'Cannot activate', problems: blocking }), isError: true }; }
      db.prepare('UPDATE workflows SET active = ? WHERE id = ?').run(args.active ? 1 : 0, wf.id);
      syncWorkflowTriggers(db.prepare('SELECT * FROM workflows WHERE id = ?').get(wf.id));
      audit(req, args.active ? 'workflow.activated' : 'workflow.deactivated', { workspaceId: ws, targetType: 'workflow', targetId: wf.id, meta: { via: 'mcp' } });
      return text({ workflowId: wf.id, active: !!args.active });
    }
    case 'list_templates': return text(TEMPLATES.map(({ build, ...t }) => t));
    case 'install_template': { const wf = installTemplate(args.templateId, ws, req.user.id); if (!wf) throw new HttpError(404, 'Template not found'); return text({ workflowId: wf.id, name: wf.name }); }
    case 'social_list_channels': {
      const { PLATFORMS, platformFor } = await import('./engine/social.js');
      return text(db.prepare(`SELECT * FROM connections WHERE workspace_id = ? AND connector IN (${Object.keys(PLATFORMS).map(() => '?').join(',')})`).all(ws, ...Object.keys(PLATFORMS))
        .map((c) => ({ channelId: c.id, name: c.name, platform: c.connector, limit: platformFor(c.connector, j(c.meta, {}).socialDefaults || {}).limit, status: c.status })));
    }
    case 'social_list_posts': {
      const { serializePost } = await import('./engine/social.js');
      return text(db.prepare(`SELECT * FROM social_posts WHERE workspace_id = ? ${args.status ? 'AND status = ?' : ''} ORDER BY COALESCE(scheduled_at, created_at) DESC LIMIT 100`).all(...(args.status ? [ws, args.status] : [ws])).map(serializePost));
    }
    case 'campaign_overview': {
      const { productsIn } = await import('./campaigns/store.js');
      const days = Math.min(365, Math.max(1, Number(args.days) || 30));
      const since = Date.now() - days * 86400e3;
      return text(productsIn(ws).map((p) => {
        const m = db.prepare("SELECT COUNT(*) sent, SUM(opened_at IS NOT NULL) opened, SUM(clicked_at IS NOT NULL) clicked, SUM(status='bounced') bounced, SUM(status='complained') complained FROM cmp_messages WHERE product_id = ? AND test = 0 AND sent_at >= ?").get(p.id, since);
        const ev = Object.fromEntries(db.prepare('SELECT type, COUNT(DISTINCT contact_id) n FROM cmp_events WHERE product_id = ? AND created_at >= ? GROUP BY type').all(p.id, since).map((x) => [x.type, x.n]));
        const stages = Object.fromEntries(db.prepare("SELECT stage, COUNT(*) n FROM cmp_memberships WHERE product_id = ? AND status != 'unsubscribed' GROUP BY stage").all(p.id).map((x) => [x.stage, x.n]));
        const seqs = db.prepare('SELECT id, name, status FROM cmp_sequences WHERE product_id = ?').all(p.id);
        return { product: p.name, slug: p.slug, days, sent: m.sent || 0, opened: m.opened || 0, clicked: m.clicked || 0, bounced: m.bounced || 0, complained: m.complained || 0, replies: ev.reply || 0, unsubscribes: ev.unsubscribe || 0, signups: ev.signup || 0, activations: ev.activated || 0, paid: ev.subscribed || 0, stages, sequences: seqs };
      }));
    }
    case 'campaign_contact_upsert': case 'campaign_record_event': case 'campaign_draft_sequence': {
      const store = await import('./campaigns/store.js');
      const p = db.prepare('SELECT * FROM cmp_products WHERE workspace_id = ? AND (id = ? OR slug = ? OR lower(name) = lower(?))').get(ws, String(args.product || ''), String(args.product || ''), String(args.product || ''));
      if (!p) return { ...text({ error: `No campaign product "${args.product}". Products: ${store.productsIn(ws).map((x) => x.slug).join(', ') || 'none yet'}` }), isError: true };
      try {
        if (name === 'campaign_contact_upsert') {
          const out = store.upsertContact(ws, { email: args.email, first_name: args.firstName, last_name: args.lastName, company: args.company }, { productId: p.id, consent: { basis: args.consentBasis, source: 'agent via MCP' }, stage: args.stage, tags: args.tags, source: 'agent' });
          if (out.newMember) store.autoEnroll(out.contact.id, p.id, { kind: 'audience' });
          audit(req, 'contact.upserted', { workspaceId: ws, targetType: 'contact', targetId: out.contact.id, meta: { via: 'mcp' } });
          return text({ created: out.created, addedToList: out.newMember, contactId: out.contact.id, stage: out.membership?.stage, status: out.membership?.status });
        }
        if (name === 'campaign_record_event') return text(store.productEvent(p, { type: args.type, email: args.email }));
        const steps = (args.steps || []).slice(0, 20).map((st, i) => ({ id: uid('st_').toLowerCase(), subject: String(st.subject || '').slice(0, 200), body: String(st.body || '').slice(0, 50000), format: 'markdown', preheader: '', delayHours: Math.max(0, Math.min(2160, Number(st.delayHours ?? (i === 0 ? 0 : 72)) || 0)) }));
        if (!steps.length) return { ...text({ error: 'Add at least one step' }), isError: true };
        const id = uid('seq_').toLowerCase(); const nm = String(args.name || 'Agent draft').slice(0, 100);
        db.prepare('INSERT INTO cmp_sequences (id, workspace_id, product_id, name, slug, status, audience, steps, settings, created_by, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)')
          .run(id, ws, p.id, nm, nm.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 50) || 'sequence', 'draft', JSON.stringify({ stages: (args.audienceStages || []).filter((x) => store.STAGES.includes(x)) }), JSON.stringify(steps), JSON.stringify({ trigger: 'audience', stopOnConversion: true, stopOnReply: true }), req.user.id, Date.now(), Date.now());
        audit(req, 'sequence.created', { workspaceId: ws, targetType: 'cmp_sequence', targetId: id, meta: { via: 'mcp', name: nm } });
        return text({ sequenceId: id, status: 'draft', note: 'Saved as a draft. A person must review it and press Activate in Campaigns → Sequences.' });
      } catch (e) { return { ...text({ error: e.message }), isError: true }; }
    }
    case 'social_schedule_post': {
      const { validatePost, createPost, serializePost } = await import('./engine/social.js');
      const channels = (args.channelIds || []).map((connectionId) => ({ connectionId }));
      const draft = args.draft !== false;
      const at = args.scheduledAt ? Date.parse(args.scheduledAt) : null;
      if (args.scheduledAt && Number.isNaN(at)) return { ...text({ error: 'Invalid scheduledAt' }), isError: true };
      const problems = draft ? [] : validatePost({ content: args.content, mediaUrl: args.mediaUrl, channels }, ws);
      if (problems.length) return { ...text({ error: 'Cannot schedule', problems }), isError: true };
      const post = createPost({ workspaceId: ws, content: args.content, mediaUrl: args.mediaUrl, channels, scheduledAt: at, draft, source: 'agent', userId: req.user.id });
      audit(req, draft ? 'social.draft_saved' : 'social.scheduled', { workspaceId: ws, targetType: 'social_post', targetId: post.id, meta: { via: 'mcp' } });
      return text(serializePost(post));
    }
    case 'datastore_get': return text(datastoreApi(ws).get(args.table, args.key) || { found: false });
    case 'datastore_set': return text(datastoreApi(ws).set(args.table, args.key, args.data || {}));
    default: throw new HttpError(404, `Unknown tool ${name}`);
  }
}

async function handleMessage(req, msg) {
  const { id, method, params } = msg || {};
  const ok = (result) => ({ jsonrpc: '2.0', id, result });
  const err = (code, message, data) => ({ jsonrpc: '2.0', id: id ?? null, error: { code, message, ...(data ? { data } : {}) } });
  if (!msg || msg.jsonrpc !== '2.0' || typeof method !== 'string') return err(-32600, 'Invalid Request');
  if (id === undefined || id === null) return null; // notification (e.g. notifications/initialized)
  try {
    switch (method) {
      case 'initialize': {
        const v = SUPPORTED.includes(params?.protocolVersion) ? params.protocolVersion : SUPPORTED[0];
        return ok({ protocolVersion: v, capabilities: { tools: { listChanged: false } }, serverInfo: SERVER_INFO,
          instructions: 'ForxFlow is Web Forx Technology Limited\'s automation platform. Use list_workflows and run_workflow to use existing automations; wf_* tools run specific active workflows directly. To build: list_node_types → describe_node_type → list_connections → validate_workflow → create_workflow → run_workflow (test) → set_workflow_active. Never put secrets in params — reference workspace variables with {{ $vars.NAME }}.' });
      }
      case 'ping': return ok({});
      case 'tools/list': {
        const tools = [...STATIC_TOOLS, ...dynamicTools(req.apiKey.workspace_id)].filter((t) => req.apiKey.scopes.includes(t.scope))
          .map(({ scope, workflowId, ...t }) => t);
        return ok({ tools });
      }
      case 'tools/call': {
        try { return ok(await callTool(req, params?.name, params?.arguments || {})); } catch (e) {
          return ok({ content: [{ type: 'text', text: `Error: ${e.message}${e.details ? '\n' + JSON.stringify(e.details) : ''}` }], isError: true });
        }
      }
      case 'resources/list': return ok({ resources: [] });
      case 'prompts/list': return ok({ prompts: [] });
      default: return err(-32601, `Method not found: ${method}`);
    }
  } catch (e) {
    log.error('mcp error', { method, error: e.message });
    return err(-32603, e.message);
  }
}

export const mcpRouter = Router();
mcpRouter.post('/', json({ limit: '4mb' }), async (req, res) => {
  if (!req.user || !req.apiKey) return res.status(401).set('WWW-Authenticate', 'Bearer realm="forxflow"').json({ jsonrpc: '2.0', id: null, error: { code: -32001, message: 'Send an API key with the "mcp" scope: Authorization: Bearer ffk_…' } });
  if (!req.apiKey.scopes.includes('mcp')) return res.status(403).json({ jsonrpc: '2.0', id: null, error: { code: -32001, message: 'API key lacks the "mcp" scope' } });
  // DNS-rebinding protection: browsers send Origin; only allow our own origin.
  const origin = req.headers.origin;
  if (origin && !String(process.env.FORXFLOW_PUBLIC_URL || '').startsWith(origin) && !/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)) return res.status(403).json({ jsonrpc: '2.0', id: null, error: { code: -32001, message: 'Origin not allowed' } });
  req.authVia = 'mcp';
  const body = req.body;
  const sid = req.headers['mcp-session-id'] || uid('mcp_');
  res.setHeader('Mcp-Session-Id', sid);
  if (Array.isArray(body)) {
    const out = (await Promise.all(body.map((m) => handleMessage(req, m)))).filter(Boolean);
    return out.length ? res.json(out) : res.status(202).end();
  }
  const out = await handleMessage(req, body);
  if (!out) return res.status(202).end();
  res.json(out);
});
mcpRouter.get('/', (req, res) => res.status(405).set('Allow', 'POST').json({ error: 'This MCP server does not offer an SSE stream; use POST.' }));
mcpRouter.delete('/', (req, res) => res.status(204).end());
