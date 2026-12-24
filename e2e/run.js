// Browser end-to-end test: drives the real UI in Chrome as a new admin, a non-technical teammate, and a developer.
// Usage: node e2e/run.js   (CHROME_PATH overrides the browser; screenshots go to e2e/screenshots/)
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { startServer, startMock, PET_SPEC } from '../tests/helpers.js';

const SHOTS = path.resolve('e2e/screenshots');
fs.mkdirSync(SHOTS, { recursive: true });
const chrome = process.env.CHROME_PATH || ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'].find((p) => fs.existsSync(p));
const results = [];
const step = async (name, fn) => {
  const t = Date.now();
  try { await fn(); results.push({ name, ok: true, ms: Date.now() - t }); console.log(`  ✓ ${name}`); }
  catch (e) { results.push({ name, ok: false, error: e.message }); console.log(`  ✗ ${name}\n    ${e.message.split('\n')[0]}`); throw e; }
};

const mock = await startMock();
const srv = await startServer();
{ const { config } = await import('../server/src/config.js'); config.providerOverrides = { ...config.providerOverrides, 'https://api.resend.com': `${mock.base}/resend`, 'https://gmail.googleapis.com/gmail/v1/users/me': `${mock.base}/gmail`, 'https://oauth2.googleapis.com/token': `${mock.base}/google/token` }; }
const base = srv.base;
const browser = await chromium.launch({ executablePath: chrome, headless: true, args: ['--no-sandbox'] });
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
const page = await ctx.newPage();
const consoleErrors = [];
page.on('console', (m) => { if (m.type() === 'error' && !/favicon|401|404|Failed to load resource/.test(m.text())) consoleErrors.push(m.text()); });
page.on('pageerror', (e) => consoleErrors.push(e.message));
const shot = (n) => page.screenshot({ path: path.join(SHOTS, `${n}.png`) });

try {
  console.log('Admin journey');
  await step('first-run setup creates the instance', async () => {
    await page.goto(base);
    await page.getByRole('heading', { name: 'Set up your ForxFlow instance' }).waitFor();
    await shot('01-setup');
    await page.getByLabel('Your name').fill('Godwill Ocheme');
    await page.getByLabel('Work email').fill('godwill@webforxtech.com');
    await page.getByLabel('Password').fill('weak');
    await page.getByRole('button', { name: 'Create instance' }).click();
    await page.getByText(/at least 12 characters/i).first().waitFor();
    await page.getByLabel('Password').fill('Sup3r-Secret-Pass!');
    await page.getByRole('button', { name: 'Create instance' }).click();
    await page.getByRole('heading', { name: /Welcome, Godwill/ }).waitFor();
  });
  await step('onboarding explains workspaces, picks goals and a template', async () => {
    await shot('02-onboarding');
    await page.getByRole('button', { name: 'Continue' }).click();
    await page.getByRole('button', { name: /Tickets & project tracking/ }).click();
    await page.getByRole('button', { name: 'Continue' }).click();
    await page.getByRole('button', { name: /Hello ForxFlow/ }).click();
    await shot('03-onboarding-template');
    await page.getByRole('button', { name: 'Open in editor' }).click();
    await page.locator('.react-flow__node').first().waitFor();
  });
  await step('guided tour runs over the shell', async () => {
    await page.getByRole('dialog', { name: 'Product tour' }).waitFor({ timeout: 5000 });
    await shot('04-tour');
    for (let i = 0; i < 12 && !(await page.getByRole('button', { name: 'Done' }).count()); i++) await page.getByRole('button', { name: 'Next' }).click();
    await page.getByRole('button', { name: 'Done' }).click();
  });
  await step('editor: run the template and inspect step data', async () => {
    await page.goto(base + '/app/workflows');
    await page.getByText(/Hello ForxFlow/).first().click();
    await page.locator('.react-flow__node').nth(4).waitFor();
    await page.getByRole('button', { name: 'Run', exact: true }).click();
    await page.getByRole('dialog', { name: 'Run workflow' }).waitFor();
    await page.getByRole('button', { name: 'Run now' }).click();
    await page.getByText(/Run succeeded/).last().waitFor();
    await page.locator('.ffn .st.success').first().waitFor();
    assert.equal(await page.locator('.ffn .st.skipped').count(), 1, 'one branch skipped');
    await shot('05-editor-after-run');
    await page.locator('.react-flow__node', { hasText: 'Mark VIP' }).click();
    await page.getByRole('tab', { name: /Data/ }).click();
    await page.getByText('"tier": "VIP"').waitFor();
    await shot('06-inspector-data');
  });
  await step('editor: add a step from the palette, configure it with an expression, save', async () => {
    await page.locator('.react-flow__node', { hasText: 'Mark VIP' }).click();
    await page.getByPlaceholder('Search apps and actions').fill('crypto');
    await page.locator('.pal-item', { hasText: 'Crypto / hash' }).click();
    await page.locator('.inspector').getByRole('textbox', { name: 'Value', exact: true }).fill('{{ $json.email }}');
    assert.ok(await page.locator('.inspector input.expr').count() > 0, 'expression styling');
    await page.getByRole('button', { name: 'Save' }).click();
    await page.getByText(/Saved — version/).last().waitFor();
    await page.getByRole('button', { name: 'Run', exact: true }).click();
    await page.getByRole('button', { name: 'Run now' }).click();
    await page.getByText(/Run succeeded/).last().waitFor();
    await page.locator('.react-flow__node', { hasText: 'Crypto / hash' }).click();
    await page.getByRole('tab', { name: /Data/ }).click();
    await page.getByText(/"result": "[0-9a-f]{64}"/).last().waitFor();
  });
  await step('editor: field labels stay tied to inputs when Insert data is shown', async () => {
    const insp = page.locator('.inspector');
    await insp.getByRole('tab', { name: 'Setup' }).click();
    await insp.getByRole('button', { name: /Insert data into Value/ }).waitFor();
    const valInput = insp.getByRole('textbox', { name: 'Value', exact: true });
    await valInput.waitFor();
    const byLabel = insp.getByLabel('Value', { exact: true });
    assert.equal(await byLabel.inputValue(), await valInput.inputValue(), 'label resolves to Value textbox');
    const labelHasButton = await insp.locator('label.lbl', { hasText: /^Value$/ }).evaluate((el) => !!el.querySelector('button'));
    assert.equal(labelHasButton, false, 'Insert data button must not live inside <label>');
    await insp.locator('label.lbl', { hasText: /^Value$/ }).click();
    const focusedId = await page.evaluate(() => document.activeElement?.id);
    const valId = await valInput.getAttribute('id');
    assert.ok(valId && focusedId === valId, 'clicking label focuses its input');
  });
  await step('editor: drag a node from the palette onto the canvas', async () => {
    const before = await page.locator('.react-flow__node').count();
    await page.getByPlaceholder('Search apps and actions').fill('wait');
    await page.locator('.pal-item', { hasText: 'Wait' }).dragTo(page.locator('.react-flow__pane'), { targetPosition: { x: 400, y: 520 } });
    await page.waitForFunction((n) => document.querySelectorAll('.react-flow__node').length === n + 1, before);
  });
  await step('steps view (Zapier-style) lists the workflow and opens settings', async () => {
    await page.getByRole('button', { name: 'Steps', exact: true }).click();
    await page.getByText('When this happens: Core · Manual / API trigger').waitFor();
    await page.getByText(/This workflow has branches/).last().waitFor();
    await shot('07-steps-view');
    await page.getByRole('button', { name: 'Canvas', exact: true }).click();
  });
  await step('version history and restore', async () => {
    await page.getByRole('button', { name: 'More actions' }).click();
    await page.getByRole('menuitem', { name: 'Version history' }).click();
    await page.getByText('v1').first().waitFor();
    await page.getByRole('button', { name: 'Restore' }).first().click();
    await page.getByText(/Restored — now version/).last().waitFor();
  });

  let wfUrl;
  await step('build a Mattermost workflow from scratch with an inline new connection', async () => {
    await page.goto(base + '/app/workflows');
    await page.getByRole('button', { name: 'New workflow' }).click();
    await page.locator('.react-flow__node').first().waitFor();
    wfUrl = page.url();
    await page.locator('.react-flow__node').first().click();
    await page.getByPlaceholder('Search apps and actions').fill('post message');
    await page.locator('.pal-item', { hasText: 'Post message' }).filter({ has: page.locator('.s', { hasText: 'Action' }) }).first().click();
    await page.getByRole('button', { name: 'New', exact: true }).click();
    const dlg = page.getByRole('dialog', { name: /Connect Mattermost/ });
    await dlg.getByLabel('Server URL').fill(`${mock.base}/mm`);
    await dlg.getByLabel('Bot / personal access token').fill('mm-token');
    await shot('08-new-connection');
    await dlg.getByRole('button', { name: 'Save and test' }).click();
    await page.getByText('Connected as @forxbot').waitFor();
    const insp = page.locator('.inspector');
    await insp.getByLabel('Team name (URL slug)').fill('webforx');
    await insp.getByLabel('Channel name (URL slug)').fill('engineering');
    await insp.getByLabel('Message (Markdown)').fill('Hello from the UI test — {{ $json.hello }}');
    await page.locator('input.name').fill('UI: post to Mattermost');
    await page.getByRole('button', { name: 'Run', exact: true }).click();
    await page.getByRole('button', { name: 'Run now' }).click();
    await page.getByText(/Run succeeded/).last().waitFor();
    assert.ok(mock.calls.some((c) => c.path === '/mm/api/v4/posts' && c.body.message === 'Hello from the UI test — world'), 'mattermost post sent');
    await shot('09-mattermost-workflow');
  });
  await step('activate workflow from the editor', async () => {
    await page.getByRole('switch', { name: 'Active' }).click();
    await page.getByText(/Workflow is active/).last().waitFor();
  });
  await step('a failing run can be inspected and retried from the failed step', async () => {
    await page.goto(base + '/app/templates');
    await page.locator('.tpl', { hasText: 'Hello ForxFlow' }).getByRole('button', { name: 'Use template' }).click();
    await page.locator('.react-flow__node').first().waitFor();
    await page.locator('.react-flow__node', { hasText: 'Clean up data' }).click();
    await page.locator('.inspector').getByRole('textbox', { name: 'Value' }).first().fill('{{ $json.missing.field }}');
    await page.getByRole('button', { name: 'Run', exact: true }).click();
    await page.getByRole('button', { name: 'Run now' }).click();
    await page.getByText(/Run failed at "Clean up data"/).last().waitFor();
    await page.locator('.ffn.ran-error').waitFor();
    await shot('10-failed-run');
    await page.getByRole('link', { name: /Open run/ }).click();
    await page.getByText(/Step "Clean up data" failed/).last().waitFor();
    await shot('11-execution-detail');
    await page.getByRole('button', { name: 'Retry from failed step' }).click();
    await page.getByText(/Retry failed|Retry error/).last().waitFor();
  });
  await step('executions list filters', async () => {
    await page.goto(base + '/app/executions');
    await page.getByRole('button', { name: 'Failed' }).or(page.getByRole('button', { name: 'Error' })).first().click();
    await page.locator('table.t tbody tr').first().waitFor();
    await shot('12-executions');
  });
  await step('variables: secrets are write-only', async () => {
    await page.goto(base + '/app/data');
    await page.getByLabel('Name').fill('forgejo_secret');
    await page.getByLabel('Value').fill('super-secret-value');
    await page.getByRole('button', { name: 'Save variable' }).click();
    await page.getByText('FORGEJO_SECRET', { exact: true }).waitFor();
    assert.equal(await page.getByText('super-secret-value').count(), 0);
  });
  let apiKey;
  await step('developer: create an MCP key and see agent setup', async () => {
    await page.goto(base + '/app/developer');
    await page.getByRole('button', { name: 'Create API key' }).click();
    await page.getByLabel('Name').fill('Claude Code');
    await page.getByRole('button', { name: 'Create key' }).click();
    apiKey = await page.locator('.copy-row code').first().innerText();
    assert.match(apiKey, /^ffk_/);
    await shot('13-api-key');
    await page.getByRole('tab', { name: 'Connect AI agents (MCP)' }).click();
    await page.getByText('claude mcp add --transport http forxflow').waitFor();
    await shot('14-mcp');
    await page.getByRole('tab', { name: 'API reference' }).click();
    await page.getByText('/api/v1/workflows/{id}/run').waitFor();
  });
  await step('developer key works against REST and MCP', async () => {
    const r = await fetch(`${base}/api/v1/workflows`, { headers: { authorization: `Bearer ${apiKey}` } });
    assert.equal(r.status, 200);
    const m = await fetch(`${base}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) });
    const tools = (await m.json()).result.tools.map((t) => t.name);
    assert.ok(tools.some((t) => t.startsWith('wf_ui_post_to_mattermost')), 'active workflow exposed as tool');
  });

  await step('social planner: configure channel, post now, schedule ahead on the calendar', async () => {
    await page.goto(base + '/app/social');
    await page.getByText('Mattermost — Web Forx').first().waitFor();
    await page.getByRole('button', { name: /Settings for Mattermost/ }).click();
    await page.getByLabel('Team').fill('webforx');
    await page.getByLabel('Channel', { exact: true }).fill('marketing');
    await page.getByRole('button', { name: 'Save' }).click();
    await page.getByText('Channel settings saved').last().waitFor();
    mock.reset();
    await page.getByRole('button', { name: 'New post', exact: true }).click();
    const dlg = page.getByRole('dialog', { name: 'New post' });
    { const b = dlg.getByRole('button', { name: /Mattermost — Web Forx/ }); if (await b.getAttribute('aria-pressed') !== 'true') await b.click(); }
    await dlg.getByPlaceholder('What do you want to share?').fill('Web Forx Technology Limited is hiring DevOps interns! #DevOps');
    await dlg.getByText('/16383').waitFor();
    await shot('19-social-composer');
    await dlg.getByRole('button', { name: 'Post now' }).click();
    await page.getByText('Published').last().waitFor();
    assert.ok(mock.calls.some((c) => c.path === '/mm/api/v4/posts' && c.body.channel_id === 'chan-marketing' && /hiring DevOps interns/.test(c.body.message)), 'planner published to Mattermost');
    await page.getByRole('button', { name: 'New post', exact: true }).click();
    const d2 = page.getByRole('dialog', { name: 'New post' });
    { const b = d2.getByRole('button', { name: /Mattermost — Web Forx/ }); if (await b.getAttribute('aria-pressed') !== 'true') await b.click(); }
    await d2.getByPlaceholder('What do you want to share?').fill('Cohort 4 kicks off next week');
    const t = new Date(Date.now() + 2 * 86400000); const pad = (n) => String(n).padStart(2, '0');
    await d2.getByLabel('Publish at (your local time)').fill(`${t.getFullYear()}-${pad(t.getMonth() + 1)}-${pad(t.getDate())}T10:30`);
    await d2.getByRole('button', { name: 'Schedule' }).click();
    await page.getByText(/Scheduled for/).last().waitFor();
    if (t.getMonth() !== new Date().getMonth()) await page.getByRole('button', { name: 'Next month' }).click();
    await page.locator('.cal-post.s-scheduled', { hasText: 'Cohort 4' }).waitFor();
    await shot('20-social-calendar');
  });
  await step('connect an external MCP server (AWS MCP-style) from the UI', async () => {
    await page.goto(base + '/app/connections');
    await page.getByRole('button', { name: 'Add connection' }).click();
    await page.getByPlaceholder('Search apps').fill('mcp');
    await page.getByRole('button', { name: /MCP server/ }).click();
    const dlg = page.getByRole('dialog', { name: /Connect MCP server/ });
    await dlg.getByLabel('MCP endpoint URL').fill(`${mock.base}/plainmcp`);
    await dlg.getByLabel('Authentication').selectOption('none');
    await shot('21-mcp-connection');
    await dlg.getByRole('button', { name: 'Save and test' }).click();
    await page.getByText(/aws-mcp-mock · 1 tools/).last().waitFor();
  });
  await step('academy: labs auto-check, teacher notes, cohort view', async () => {
    await page.goto(base + '/app/academy');
    await page.getByRole('heading', { name: 'Academy' }).waitFor();
    await page.getByRole('button', { name: /Run your first workflow/ }).click();
    await page.getByRole('button', { name: /Check my work|Check again/ }).click();
    await page.getByText(/Lab complete|Not yet/).last().waitFor();
    await page.getByText(/of \d+ labs/).waitFor();
    await page.getByLabel(/Show teacher notes/).check();
    await page.getByText('Teacher notes', { exact: true }).first().waitFor();
    await shot('22-academy');
    await page.getByRole('tab', { name: /Cohort progress/ }).click();
    await page.getByText('Godwill Ocheme').first().waitFor();
    await shot('23-academy-cohort');
  });

  const apiCall = async (method, p, data) => { const r = await page.request.fetch(base + '/api/v1' + p, { method, headers: { 'x-forxflow-csrf': '1', 'content-type': 'application/json' }, data }); const j = await r.json(); if (!r.ok()) throw new Error(`${method} ${p}: ${JSON.stringify(j)}`); return j; };
  const currentWs = () => page.evaluate(() => localStorage.getItem('ff_ws'));
  await step('custom app: import an API from its OpenAPI document, connect it, run it', async () => {
    await page.goto(base + '/app/connections');
    await page.getByRole('button', { name: 'Import an API' }).click();
    const dlg = page.getByRole('dialog', { name: 'Import an API' });
    await dlg.getByRole('tab', { name: 'Paste it' }).click();
    await dlg.getByLabel('OpenAPI document').fill(PET_SPEC);
    await dlg.getByRole('button', { name: 'Preview' }).click();
    await dlg.getByLabel('App name').waitFor();
    assert.equal(await dlg.getByLabel('App name').inputValue(), 'Pet API');
    await dlg.getByLabel('Base URL').fill(`${mock.base}/petapi/v1`);
    await dlg.getByText('/pets/{petId}').first().waitFor();
    await shot('24-openapi-import');
    await dlg.getByRole('button', { name: /Import 5 actions/ }).click();
    await page.getByText(/Pet API added/).last().waitFor();
    await page.getByRole('row', { name: /Pet API/ }).getByRole('button', { name: 'Connect' }).click();
    const cd = page.getByRole('dialog', { name: /Pet API/ });
    await cd.getByLabel(/API key \(header "X-API-Key"\)/).fill('pet-key');
    await cd.getByRole('button', { name: 'Save and test' }).click();
    await page.getByText(/GET \/me OK/).last().waitFor();
    const ws = await currentWs();
    const conns = (await apiCall('GET', `/connections?workspaceId=${ws}`)).connections;
    const pet = conns.find((c) => c.name.startsWith('Pet API'));
    const types = (await apiCall('GET', `/connectors?workspaceId=${ws}`)).connectors.find((c) => c.name === 'Pet API');
    const wf = (await apiCall('POST', '/workflows', { workspaceId: ws, name: 'New pets digest', definition: { nodes: [
      { id: 't', type: 'core.manual', name: 'Start', position: { x: 80, y: 200 }, params: { sampleInput: { tag: 'dog' } } },
      { id: 'l', type: `${types.id}.listPets`, name: 'List pets', position: { x: 380, y: 200 }, credentialId: pet.id, params: { query_limit: 2, query_tag: '{{ $json.tag }}' } }],
      edges: [{ source: 't', target: 'l' }] } })).workflow;
    await page.goto(`${base}/app/workflows/${wf.id}`);
    await page.locator('.react-flow__node', { hasText: 'List pets' }).click();
    await page.locator('.inspector').getByText('tag').first().waitFor();
    await page.getByRole('button', { name: 'Run', exact: true }).click();
    await page.getByRole('button', { name: 'Run now' }).click();
    await page.getByText(/2 items/).first().waitFor();
    await shot('25-openapi-step');
  });
  await step('custom app: turn on an Activepieces piece, connect, pick from live options, run', async () => {
    await page.goto(base + '/app/connections');
    await page.getByRole('button', { name: 'Activepieces' }).click();
    const dlg = page.getByRole('dialog', { name: 'Activepieces integrations' });
    await dlg.getByText('@forxflow/piece-demo').waitFor();
    await shot('26-pieces');
    await dlg.getByRole('button', { name: 'Turn on' }).first().click();
    await page.getByText(/Demo Piece added with 9 actions/).last().waitFor();
    await page.getByRole('row', { name: /Demo Piece/ }).getByRole('button', { name: 'Connect' }).click();
    const cd = page.getByRole('dialog', { name: /Demo Piece/ });
    await cd.getByLabel('Base URL').fill(mock.base);
    await cd.getByLabel('Token').fill('demo-token');
    await cd.getByRole('button', { name: 'Save and test' }).click();
    await page.getByText(/Demo Piece connection verified/).last().waitFor();
    const ws = await currentWs();
    const demo = (await apiCall('GET', `/connections?workspaceId=${ws}`)).connections.find((c) => c.connector === 'ap_forxflow_demo');
    const wf = (await apiCall('POST', '/workflows', { workspaceId: ws, name: 'Ping the devops channel', definition: { nodes: [
      { id: 't', type: 'core.manual', name: 'Start', position: { x: 80, y: 200 }, params: { sampleInput: { who: 'team' } } },
      { id: 's', type: 'ap_forxflow_demo.send_message', name: 'Send message', position: { x: 380, y: 200 }, credentialId: demo.id, params: {} }],
      edges: [{ source: 't', target: 's' }] } })).workflow;
    await page.goto(`${base}/app/workflows/${wf.id}`);
    await page.locator('.react-flow__node', { hasText: 'Send message' }).click();
    const insp = page.locator('.inspector');
    await insp.getByText('Messages appear instantly.').waitFor();
    await insp.getByRole('button', { name: 'Load' }).click();
    await insp.locator('select').filter({ hasText: 'devops' }).selectOption('C2');
    await insp.getByLabel('Text').fill('Deploy finished for {{ $json.who }}');
    await insp.getByLabel('Priority').selectOption({ label: 'High' });
    await shot('27-piece-step');
    await page.getByRole('button', { name: 'Save' }).click();
    await page.getByRole('button', { name: 'Run', exact: true }).click();
    await page.getByRole('button', { name: 'Run now' }).click();
    await page.getByText(/1 item/).first().waitFor();
    const last = mock.calls.filter((c) => c.path === '/demo/messages').pop();
    assert.equal(last.body.channel, 'C2'); assert.equal(last.body.text, 'Deploy finished for team'); assert.equal(last.body.priority, 2);
  });

  await step('editor: Insert data offers only directly connected upstream fields across branches and resolves non-identifier keys', async () => {
    const ws = await currentWs();
    const wf = (await apiCall('POST', '/workflows', {
      workspaceId: ws,
      name: 'Upstream data picker test',
      definition: {
        nodes: [
          { id: 'n_start', type: 'core.manual', name: 'Start', position: { x: 60, y: 200 }, params: { sampleInput: { startOnly: 'from-start', route: 'yes' } } },
          { id: 'n_branch', type: 'core.if', name: 'Route check', position: { x: 320, y: 200 }, params: { conditions: [{ left: '{{ $json.route }}', op: 'equals', right: 'yes' }], combine: 'and' } },
          { id: 'n_shape', type: 'core.set', name: 'Shape profile', position: { x: 600, y: 120 }, params: { keepOthers: false, fields: [{ name: 'first-name', value: 'Ada' }, { name: 'stepTwoOnly', value: 'beta-42' }] } },
          { id: 'n_final', type: 'core.set', name: 'Build greeting', position: { x: 880, y: 120 }, params: { keepOthers: false, fields: [{ name: 'greeting', value: 'placeholder' }] } },
          { id: 'n_untaken', type: 'core.set', name: 'Untaken branch', position: { x: 600, y: 310 }, params: { keepOthers: false, fields: [{ name: 'fallbackVal', value: 'never' }] } },
          { id: 'n_after_untaken', type: 'core.set', name: 'After untaken', position: { x: 880, y: 310 }, params: { keepOthers: false, fields: [{ name: 'neverRan', value: 'none' }] } },
        ],
        edges: [
          { id: 'e1', source: 'n_start', sourceHandle: 'main', target: 'n_branch', targetHandle: 'in0' },
          { id: 'e2', source: 'n_branch', sourceHandle: 'true', target: 'n_shape', targetHandle: 'in0' },
          { id: 'e3', source: 'n_shape', sourceHandle: 'main', target: 'n_final', targetHandle: 'in0' },
          { id: 'e4', source: 'n_branch', sourceHandle: 'false', target: 'n_untaken', targetHandle: 'in0' },
          { id: 'e5', source: 'n_untaken', sourceHandle: 'main', target: 'n_after_untaken', targetHandle: 'in0' },
        ],
      },
    })).workflow;
    await page.goto(`${base}/app/workflows/${wf.id}`);
    await page.locator('.react-flow__node', { hasText: 'Build greeting' }).waitFor();
    await page.getByRole('button', { name: 'Run', exact: true }).click();
    await page.getByRole('button', { name: 'Run now' }).click();
    await page.getByText(/Run succeeded/).last().waitFor();

    const insp = page.locator('.inspector');
    // Untaken branch (connected to false handle with 0 output items) must not offer fields from true branch or earlier steps.
    await page.locator('.react-flow__node', { hasText: 'Untaken branch' }).click();
    await insp.getByRole('textbox', { name: 'Value', exact: true }).waitFor();
    assert.equal(await insp.getByRole('button', { name: /Insert data/ }).count(), 0, 'untaken branch offers no fields');

    // Step after an unrun/skipped upstream step must not offer fields either.
    await page.locator('.react-flow__node', { hasText: 'After untaken' }).click();
    await insp.getByRole('textbox', { name: 'Value', exact: true }).waitFor();
    assert.equal(await insp.getByRole('button', { name: /Insert data/ }).count(), 0, 'step after unrun upstream offers no fields');

    // Step 3 (connected to true branch of Route check) sees Start's routed fields, not downstream fields.
    await page.locator('.react-flow__node', { hasText: 'Shape profile' }).click();
    await insp.getByRole('button', { name: /Insert data into Value/ }).first().click();
    const shapePop = insp.getByRole('listbox', { name: 'Insert data from previous step' });
    await shapePop.waitFor();
    const shapeOpts = await shapePop.locator('[role="option"] code').allInnerTexts();
    assert.ok(shapeOpts.includes('startOnly') && shapeOpts.includes('route'), `Shape profile sees true-branch upstream fields: ${shapeOpts}`);
    assert.ok(!shapeOpts.includes('first-name') && !shapeOpts.includes('stepTwoOnly') && !shapeOpts.includes('greeting'), `Shape profile excludes own/downstream fields: ${shapeOpts}`);
    await page.keyboard.press('Escape');

    // Step 4 (Build greeting) connects directly to Shape profile: must see only Shape profile's fields, not Start's.
    await page.locator('.react-flow__node', { hasText: 'Build greeting' }).click();
    const valInput = insp.getByRole('textbox', { name: 'Value', exact: true });
    await valInput.fill('');
    await insp.getByRole('button', { name: /Insert data into Value/ }).click();
    const finalPop = insp.getByRole('listbox', { name: 'Insert data from previous step' });
    await finalPop.waitFor();
    const finalOpts = await finalPop.locator('[role="option"] code').allInnerTexts();
    assert.ok(finalOpts.includes('first-name') && finalOpts.includes('stepTwoOnly'), `Build greeting sees Shape profile fields: ${finalOpts}`);
    assert.ok(!finalOpts.includes('startOnly') && !finalOpts.includes('route') && !finalOpts.includes('greeting'), `Build greeting excludes Step 1 & own fields: ${finalOpts}`);

    // Pick the non-identifier field "first-name", confirm bracket notation, save, run, and verify runtime resolution.
    await finalPop.getByRole('option', { name: /first-name/ }).click();
    assert.equal(await valInput.inputValue(), '{{ $json["first-name"] }}', 'non-identifier key uses bracket notation');
    await page.getByRole('button', { name: 'Save' }).click();
    await page.getByText(/Saved — version/).last().waitFor();
    await page.getByRole('button', { name: 'Run', exact: true }).click();
    await page.getByRole('button', { name: 'Run now' }).click();
    await page.getByText(/Run succeeded/).last().waitFor();
    await page.locator('.react-flow__node', { hasText: 'Build greeting' }).click();
    await insp.getByRole('tab', { name: /Data/ }).click();
    await insp.getByText('"greeting": "Ada"').waitFor();
  });

  await step('editor: every saved connection is drawn, on every load', async () => {
    const node = (id, type, x, y, params) => ({ id, type, name: id, position: { x, y }, params });
    const wf = (await apiCall('POST', '/workflows', { workspaceId: await currentWs(), name: 'Branch lines', definition: {
      nodes: [node('start', 'core.manual', 60, 200, {}), node('check', 'core.if', 350, 200, { conditions: [{ left: '1', op: 'equals', right: '1' }], combine: 'and' }),
        node('yes', 'core.set', 640, 120, { fields: [] }), node('no', 'core.set', 640, 300, { fields: [] })],
      edges: [['start', 'main', 'check'], ['check', 'true', 'yes'], ['check', 'false', 'no']].map(([source, sourceHandle, target]) => ({ id: `e_${target}`, source, sourceHandle, target, targetHandle: 'in0' })),
    } })).workflow;
    for (let load = 1; load <= 8; load++) {
      await page.goto(`${base}/app/workflows/${wf.id}`);
      await page.locator('.react-flow__node').nth(3).waitFor();
      await page.waitForTimeout(700); // the lines used to vanish shortly after the first paint
      assert.equal(await page.locator('.react-flow__edge').count(), 3, `load ${load} draws all three connections`);
    }
  });

  await step('campaigns: add a product, configure the sender, import contacts with consent', async () => {
    const ws = await currentWs();
    const rs = await apiCall('POST', '/connections', { workspaceId: ws, connector: 'resend', name: 'Resend — growth', data: { apiKey: 're_e2e' } });
    await page.goto(base + '/app/campaigns');
    await page.getByRole('heading', { name: 'Campaigns' }).waitFor();
    await page.getByRole('button', { name: 'Add product' }).first().click();
    const dlg = page.getByRole('dialog', { name: 'Add a product' });
    await dlg.getByLabel('Product name').fill('ApexPredict');
    await dlg.getByLabel('Website').fill('https://apexpredict.com');
    await dlg.getByRole('button', { name: 'Add product' }).click();
    await page.getByRole('tab', { name: 'Sender & rules', selected: true }).waitFor();
    await page.getByLabel('Send with').selectOption(rs.connection.id);
    await page.getByLabel('From name').fill('Godwill at ApexPredict');
    await page.getByLabel('From address').fill('tips@apexpredict.com');
    await page.getByLabel('Postal address (shown in every email)').fill('Igando, Lagos, Nigeria');
    for (const d of ['Sun', 'Sat']) await page.getByRole('button', { name: d, exact: true }).click();
    await page.getByLabel('From hour').selectOption('0'); await page.getByLabel('To hour').selectOption('24');
    await page.getByRole('button', { name: 'Save settings' }).click();
    await page.getByText('Saved', { exact: true }).last().waitFor();
    await shot('28-campaign-product-settings');
    await page.getByRole('tab', { name: 'Connect your app' }).click();
    await page.getByText('Tell ForxFlow when people sign up').waitFor();
    await shot('29-campaign-connect-app');
    await page.goto(base + '/app/campaigns?tab=contacts');
    await page.getByRole('button', { name: 'Import CSV' }).click();
    const im = page.getByRole('dialog', { name: 'Import contacts' });
    await im.getByText('They opted in').click();
    await im.getByLabel('Where did this list come from?').fill('Lagos Tech Fest sign-up sheet');
    await im.getByLabel('…or paste').fill('email,first_name,company,tags\nada@acme.io,Ada,Acme,vip\nbola@beta.ng,Bola,Beta,\nchi@gamma.co,Chi,Gamma,ngo\nnot-an-email,X,,');
    await shot('30-campaign-import');
    await im.getByRole('button', { name: /Import 4 contacts/ }).click();
    await im.getByText(/3<\/b> new contacts|3 new contacts/).waitFor().catch(() => {});
    await im.getByText('Skipped 1:').waitFor();
    await im.getByRole('button', { name: 'Done' }).click();
    await page.getByText('ada@acme.io').first().waitFor();
  });
  await step('campaigns: build a follow-up sequence, preview, send a test, activate and send', async () => {
    await page.goto(base + '/app/campaigns?tab=sequences');
    await page.getByRole('button', { name: 'New sequence' }).click();
    const dlg = page.getByRole('dialog', { name: 'New sequence' });
    await dlg.getByLabel('Name').fill('Weekend tipsters — intro');
    await dlg.getByText('Lead follow-up').click();
    await dlg.getByRole('button', { name: 'Create draft' }).click();
    await page.getByLabel('Sequence name').waitFor();
    await page.getByLabel('Subject').fill('{{ first_name | there }}, your first weekend tip is free');
    await page.getByLabel('Message body').fill('Hi {{ first_name | there }},\n\nApexPredict gives you **data-backed** picks for the weekend.\n\n[[button: Get my free tip | https://apexpredict.com/free]]\n\nGodwill');
    await page.frameLocator('iframe[title="Email preview"]').getByText('Get my free tip').waitFor();
    await page.getByRole('button', { name: 'Save' }).click();
    await page.getByRole('button', { name: /Send a test to/ }).click();
    await page.getByText(/Test sent to godwill@webforxtech.com/).last().waitFor();
    await shot('31-campaign-sequence-editor');
    page.once('dialog', (d) => d.accept());
    await page.getByRole('button', { name: 'Activate' }).click();
    await page.getByText(/Email 2 still has unfinished text: "\[Write: one new reason to reply\]"/).last().waitFor();
    await page.locator('.step-card').nth(1).click();
    await page.getByLabel('Message body').fill('Hi {{ first_name | there }}, one more idea: compare our picks with last weekend.');
    await page.locator('.step-card').nth(2).click();
    await page.getByLabel('Message body').fill('Hi {{ first_name | there }}, this is my last email. Reply any time.');
    await page.getByRole('button', { name: 'Save' }).click();
    await page.getByRole('button', { name: 'Saved' }).waitFor();
    page.once('dialog', (d) => d.accept());
    await page.getByRole('button', { name: 'Activate' }).click();
    await page.getByText(/Active — 3 people started/).last().waitFor();
    await apiCall('POST', '/campaigns/send-now', { workspaceId: await currentWs(), ignoreWindow: true });
    const sent = mock.state.resend.filter((m) => !/^\[TEST/.test(m.subject));
    assert.ok(sent.some((m) => m.to[0] === 'ada@acme.io' && m.subject === 'Ada, your first weekend tip is free'), 'real send rendered for Ada');
  });
  await step('campaigns: app sign-up event is attributed and shows on the results dashboard and contact timeline', async () => {
    const ws = await currentWs();
    const prods = (await apiCall('GET', `/campaigns/overview?workspaceId=${ws}`)).products;
    const ap = prods.find((p) => p.name === 'ApexPredict');
    const ada = mock.state.resend.find((m) => m.to[0] === 'ada@acme.io' && !/^\[TEST/.test(m.subject));
    const click = [...ada.html.matchAll(/href="([^"]+\/t\/c\/[^"]+)"/g)][0][1];
    await fetch(click, { redirect: 'manual' });
    await apiCall('POST', `/campaigns/products/${ap.id}/events`, { type: 'signup', email: 'ada@acme.io' });
    await page.goto(`${base}/app/campaigns/products/${ap.id}`);
    await page.getByText('Sign-ups from email').first().waitFor();
    await page.locator('.activity').getByText('Signed up').first().waitFor();
    await shot('32-campaign-results');
    await page.goto(base + '/app/campaigns');
    await page.locator('.prod-card', { hasText: 'ApexPredict' }).waitFor();
    await shot('33-campaign-overview');
    await page.goto(base + '/app/campaigns?tab=contacts');
    await page.getByText('ada@acme.io').first().click();
    const dr = page.getByRole('complementary', { name: /Contact ada@acme.io/ });
    await dr.getByText('Clicked').first().waitFor();
    await dr.getByText('Signed up').first().waitFor();
    await shot('34-campaign-contact');
    await dr.getByRole('button', { name: 'Replied', exact: true }).click();
    await page.getByText('Marked as replied. Follow-ups stopped').waitFor();
    await dr.getByText('Replied', { exact: true }).nth(1).waitFor();
  });

  let inviteUrl;
  await step('campaigns: an email outage shows a banner, alerts Mattermost once, and clears when mail is back', async () => {
    const ws = await currentWs();
    const ap = (await apiCall('GET', `/campaigns/overview?workspaceId=${ws}`)).products.find((p) => p.name === 'ApexPredict');
    await apiCall('POST', '/connections', { workspaceId: ws, connector: 'mattermost', name: 'Ops chat', data: { serverUrl: `${mock.base}/mm`, accessToken: 'mm-token' } });
    await page.goto(`${base}/app/campaigns/products/${ap.id}?tab=settings`);
    await page.getByLabel('Mattermost connection').selectOption({ label: 'Ops chat' });
    await page.getByLabel('Alert channel').fill('webforx/alerts');
    await page.getByRole('button', { name: 'Save settings' }).click();
    await page.getByRole('button', { name: 'Send a test alert' }).click();
    await page.getByText('Test alert sent to Mattermost').last().waitFor();

    const seq = (await apiCall('POST', '/campaigns/sequences', { workspaceId: ws, productId: ap.id, name: 'Outage check', settings: { trigger: 'manual' }, steps: [{ subject: 'Outage check', body: 'Hello' }] })).sequence;
    await apiCall('POST', `/campaigns/sequences/${seq.id}/status`, { status: 'active' });
    await apiCall('POST', '/campaigns/contacts', { workspaceId: ws, productId: ap.id, email: 'waiting@acme.io', consentBasis: 'opt_in' });
    assert.equal((await apiCall('POST', `/campaigns/sequences/${seq.id}/enroll`, { emails: ['waiting@acme.io'] })).enrolled, 1);
    mock.state.resendDown = 503;
    for (let i = 0; i < 3; i++) await apiCall('POST', '/campaigns/send-now', { workspaceId: ws, ignoreWindow: true });
    assert.equal(mock.calls.filter((c) => c.path === '/mm/api/v4/posts' && /ApexPredict cannot send email/.test(c.body.message)).length, 1, 'one alert');

    await page.goto(base + '/app');
    const banner = page.getByRole('alert').filter({ hasText: 'ApexPredict cannot send email' });
    await banner.getByText(/HTTP 503/).waitFor(); await banner.getByText(/person is waiting|people are waiting/).waitFor(); await banner.getByText(/Mattermost channel has been told/).waitFor();
    await shot('34-campaign-outage-home');
    await page.setViewportSize({ width: 390, height: 844 });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'banner fits a phone');
    await shot('35-campaign-outage-mobile');
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${base}/app/campaigns/sequences/${seq.id}`);
    await page.locator('.seq-head').getByText('Cannot send').waitFor();

    mock.state.resendDown = 0;
    await apiCall('POST', '/campaigns/send-now', { workspaceId: ws, ignoreWindow: true });
    await page.goto(`${base}/app/campaigns/products/${ap.id}`);
    await page.locator('.activity').getByText('Sending works again').first().waitFor();
    assert.equal(await page.getByRole('alert').count(), 0, 'banner is gone');
    assert.equal(mock.state.resend.filter((m) => m.to[0] === 'waiting@acme.io' && m.subject === 'Outage check').length, 1, 'delivered once');
  });
  await step('campaigns: choose a reply mailbox, find a reply, and see a warning when the mailbox cannot be read', async () => {
    const ws = await currentWs();
    const ap = (await apiCall('GET', `/campaigns/overview?workspaceId=${ws}`)).products.find((p) => p.name === 'ApexPredict');
    const { generateKeyPairSync } = await import('node:crypto');
    const key = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' });
    await apiCall('POST', '/connections', { workspaceId: ws, connector: 'google', name: 'Hello mailbox', data: { authMethod: 'serviceAccount', serviceAccountJson: JSON.stringify({ client_email: 'svc@x.iam.gserviceaccount.com', private_key: key, token_uri: 'https://oauth2.googleapis.com/token' }), impersonate: 'hello@wftconnect.com' } });
    const seq = (await apiCall('POST', '/campaigns/sequences', { workspaceId: ws, productId: ap.id, name: 'Reply check', settings: { trigger: 'manual' }, steps: [{ subject: 'Reply check', body: 'Hello' }, { subject: 'Still there?', body: 'Hi', delayHours: 72 }] })).sequence;
    await page.goto(`${base}/app/campaigns/sequences/${seq.id}`);
    await page.getByText('No mailbox is being watched').waitFor();
    await apiCall('POST', `/campaigns/sequences/${seq.id}/status`, { status: 'active' });
    await apiCall('POST', '/campaigns/contacts', { workspaceId: ws, productId: ap.id, email: 'answers@acme.io', consentBasis: 'opt_in' });
    await apiCall('POST', `/campaigns/sequences/${seq.id}/enroll`, { emails: ['answers@acme.io'] });
    await apiCall('POST', '/campaigns/send-now', { workspaceId: ws, ignoreWindow: true });
    mock.state.mailbox = [{ id: 'g1', at: Date.now(), headers: { From: 'Ada <answers@acme.io>', Subject: 'Re: Reply check' } }];

    await page.goto(`${base}/app/campaigns/products/${ap.id}?tab=settings`);
    await page.getByLabel('Watch this mailbox for replies').selectOption({ label: 'Hello mailbox' });
    await page.getByRole('button', { name: 'Save settings' }).click();
    await page.getByRole('button', { name: 'Check now' }).click();
    await page.getByText(/1 reply, 0 automatic/).waitFor();
    await page.getByText(/Watching hello@wftconnect\.com\. Last checked/).waitFor();
    await shot('36-campaign-replies');
    await page.goto(`${base}/app/campaigns/products/${ap.id}`);
    await page.locator('.activity').getByText('Replied').first().waitFor();
    assert.equal((await apiCall('GET', `/campaigns/sequences/${seq.id}`)).sequence.enrollments.stopped, 1, 'follow-ups stopped');

    mock.state.gmailDown = 401;
    await page.goto(`${base}/app/campaigns/products/${ap.id}?tab=settings`);
    await page.getByRole('button', { name: 'Check now' }).click();
    await page.getByText(/Could not read the mailbox/).waitFor();
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(base + '/app');
    await page.getByRole('alert').filter({ hasText: 'Replies to ApexPredict are not being checked' }).getByText(/no longer accepts the sign-in/).waitFor();
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'banner fits a phone');
    await shot('37-campaign-replies-broken-mobile');
    await page.setViewportSize({ width: 1440, height: 900 });
    mock.state.gmailDown = 0;
    await apiCall('POST', `/campaigns/products/${ap.id}/check-replies`);
  });
  await step('shared workspace + invite a non-technical teammate as operator', async () => {
    await page.goto(base + '/app/settings');
    await page.getByRole('button', { name: /Switch to Web Forx Technology Limited/ }).click();
    await page.getByRole('tab', { name: 'Members' }).click();
    await page.getByLabel('Add someone by email').fill('intern@webforxtech.com');
    await page.getByLabel('Role').selectOption('operator');
    await page.getByRole('button', { name: 'Add member' }).click();
    inviteUrl = await page.locator('.copy-row code').first().innerText();
    assert.match(inviteUrl, /\/invite\//);
    await shot('15-members');
    await page.goto(base + '/app/templates');
    await page.locator('.tpl', { hasText: 'Hello ForxFlow' }).getByRole('button', { name: 'Use template' }).click();
    await page.locator('.react-flow__node').first().waitFor();
  });
  await step('home dashboard shows stats and checklist', async () => {
    await page.goto(base + '/app');
    await page.getByText('Getting started').waitFor();
    await shot('16-home');
  });

  console.log('Teammate journey (operator, non-technical)');
  const ctx2 = await browser.newContext({ viewport: { width: 1280, height: 860 } });
  const p2 = await ctx2.newPage();
  p2.on('pageerror', (e) => consoleErrors.push(e.message));
  await step('teammate accepts invite and finishes onboarding', async () => {
    await p2.goto(inviteUrl.replace(/^https?:\/\/[^/]+/, base));
    await p2.getByText(/invited as intern@webforxtech.com/).last().waitFor();
    await p2.getByLabel('Your name').fill('Ada Intern');
    await p2.getByLabel('Choose a password').fill('Intern-Strong-Pass1');
    await p2.getByRole('button', { name: 'Create account' }).click();
    await p2.getByRole('heading', { name: /Welcome, Ada/ }).waitFor();
    await p2.getByRole('button', { name: 'Skip setup' }).click();
    await p2.getByRole('dialog', { name: 'Product tour' }).waitFor();
    await p2.getByRole('button', { name: 'Skip tour' }).click();
  });
  await step('operator can run but not edit shared workflows', async () => {
    await p2.locator('.ws-btn', { hasText: 'Web Forx Technology Limited' }).waitFor(); // shared workspace is the default for invited members
    await p2.goto(base + '/app/workflows');
    await p2.getByText('Hello ForxFlow (start here)').first().click();
    await p2.locator('.react-flow__node').first().waitFor();
    assert.equal(await p2.getByRole('button', { name: 'Save' }).count(), 0, 'no save for operator');
    await p2.getByText('You have view-only access').waitFor();
    await p2.getByRole('button', { name: 'Run', exact: true }).click();
    await p2.getByRole('button', { name: 'Run now' }).click();
    await p2.getByText(/Run succeeded/).last().waitFor();
    await p2.screenshot({ path: path.join(SHOTS, '17-operator-view.png') });
  });
  await step('mobile layout renders', async () => {
    await p2.setViewportSize({ width: 390, height: 844 });
    await p2.goto(base + '/app');
    await p2.getByRole('button', { name: 'Open menu' }).waitFor();
    await p2.screenshot({ path: path.join(SHOTS, '18-mobile.png') });
  });

  assert.deepEqual(consoleErrors, [], `browser console errors: ${consoleErrors.join(' | ')}`);
  console.log(`\nE2E: ${results.filter((r) => r.ok).length}/${results.length} passed, 0 browser errors`);
} catch (e) {
  await shot('zz-failure').catch(() => {});
  console.error('\nE2E FAILED:', e.message);
  if (consoleErrors.length) console.error('Browser errors:', consoleErrors);
  process.exitCode = 1;
} finally {
  await browser.close(); await srv.stop(); await mock.close();
  fs.writeFileSync(path.join(SHOTS, 'results.json'), JSON.stringify(results, null, 2));
}
