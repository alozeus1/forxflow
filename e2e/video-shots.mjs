// Captures the walkthrough video's scenes from a real running ForxFlow (seeded with demo data) at 1920x1080.
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { startServer, startMock, client, N, E } from '../tests/helpers.js';

const OUT = path.resolve(process.argv[2] || 'e2e/video/shots');
fs.mkdirSync(OUT, { recursive: true });
const mock = await startMock();
const srv = await startServer();
const c = client(srv.base);
const setup = (await c.post('/api/v1/auth/setup', { name: 'Godwill Ocheme', email: 'godwill@webforxtech.com', password: 'Sup3r-Secret-Pass!' })).data;
await c.patch('/api/v1/auth/me', { onboarded: true });
const team = setup.workspaces.find((w) => w.kind === 'team');
const W = team.id;
const conn = async (connector, name, data) => { const r = await c.post('/api/v1/connections', { workspaceId: W, connector, name, data }); await c.post(`/api/v1/connections/${r.data.connection.id}/test`); return r.data.connection.id; };
const mm = await conn('mattermost', 'Mattermost — Web Forx', { serverUrl: `${mock.base}/mm`, accessToken: 'mm-token' });
const tg = await conn('taiga', 'Taiga — service account', { baseUrl: `${mock.base}/taiga`, username: 'svc', password: 'taiga-pw' });
await conn('forgejo', 'Forgejo — git.webforxtech', { baseUrl: `${mock.base}/git`, token: 'fj' });
const oa = await conn('openai', 'OpenAI', { apiKey: 'sk', baseUrl: `${mock.base}/openai/v1`, defaultModel: 'gpt-model' });
const awsmcp = await conn('mcp', 'AWS MCP Server', { url: `${mock.base}/plainmcp`, authType: 'none' });
await c.patch(`/api/v1/social/channels/${mm}`, { defaults: { team: 'webforx', channel: 'marketing' } });
await c.post('/api/v1/variables', { workspaceId: W, key: 'FORGEJO_WEBHOOK_SECRET', value: 'x'.repeat(32), isSecret: true });
const install = async (id) => (await c.post(`/api/v1/templates/${id}/install`, { workspaceId: W })).data.workflow;
const hello = await install('hello-world');
const fj = await install('forgejo-to-mattermost');
const slash = await install('mattermost-slash-taiga');
const agent = await install('aws-ops-agent');
await install('daily-standup-digest');
// wire connections into templates
const setCreds = async (wf, map) => { const g = (await c.get(`/api/v1/workflows/${wf.id}`)).data.workflow; for (const n of g.definition.nodes) { const k = Object.keys(map).find((p) => n.type.startsWith(p)); if (k) n.credentialId = map[k]; if (n.type === 'ai.agent') n.params.mcpServers = [{ connectionId: awsmcp, allow: 'aws___search_documentation' }]; } await c.put(`/api/v1/workflows/${wf.id}`, { definition: g.definition }); };
await setCreds(fj, { mattermost: mm }); await setCreds(slash, { taiga: tg }); await setCreds(agent, { 'ai.': oa });
await c.post(`/api/v1/workflows/${fj.id}/activate`, { active: true });
for (let i = 0; i < 6; i++) await c.post(`/api/v1/workflows/${hello.id}/run`, {});
await c.post(`/api/v1/workflows/${agent.id}/run`, {});
const failing = (await c.post('/api/v1/workflows', { workspaceId: W, name: 'Invoice intake', definition: { nodes: [N('t', 'core.manual', { sampleInput: { invoice: 'INV-204' } }, { name: 'New invoice', position: { x: 80, y: 200 } }), N('s', 'core.set', { fields: [{ name: 'amount', value: '{{ $json.total.amount }}' }] }, { name: 'Read amount', position: { x: 360, y: 200 } }), N('m', 'mattermost.postMessage', { team: 'webforx', channel: 'finance', message: 'Invoice {{ $json.invoice }}' }, { name: 'Notify finance', credentialId: mm, position: { x: 640, y: 200 } })], edges: [E('t', 's'), E('s', 'm')] } })).data.workflow;
const failRun = (await c.post(`/api/v1/workflows/${failing.id}/run`, {})).data;
// social posts
const day = (d, h, m = 0) => { const x = new Date(); x.setDate(x.getDate() + d); x.setHours(h, m, 0, 0); return x.getTime(); };
await c.post('/api/v1/social/posts', { workspaceId: W, content: 'Web Forx Technology Limited is hiring DevOps interns — scholarship-based and free. #DevOps #Africa', channels: [{ connectionId: mm }], publishNow: true });
for (const [d, h, t] of [[1, 10, 'Cohort 4 of the AI-Native Cloud DevOps programme starts Monday'], [3, 9, 'Case study: how ForxFlow cut ticket triage time in half'], [6, 15, 'Friday tip: store secrets in variables, never in steps'], [9, 11, 'Live session: building AI agents with MCP'], [13, 10, 'Meet our engineering team in Lagos']]) await c.post('/api/v1/social/posts', { workspaceId: W, content: t, channels: [{ connectionId: mm }], scheduledAt: day(d, h) });
await c.post('/api/v1/social/posts', { workspaceId: W, content: 'Draft: year-end thank you to our interns', channels: [{ connectionId: mm }], draft: true });
await c.post('/api/v1/api-keys', { workspaceId: W, name: 'Claude Code — Godwill', scopes: ['mcp', 'workflows:read', 'workflows:run', 'executions:read'] });

const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'] });
const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1.5 });
await ctx.addCookies([{ name: 'ff_session', value: c.cookie.split('=')[1], url: srv.base }]);
const page = await ctx.newPage();
await page.addInitScript((ws) => localStorage.setItem('ff_ws', ws), W);
const shot = async (name) => { await page.waitForTimeout(500); await page.screenshot({ path: path.join(OUT, `${name}.jpg`), type: 'jpeg', quality: 92 }); console.log('shot', name); };
const go = async (p) => { await page.goto(srv.base + p); await page.waitForLoadState('networkidle'); };

await go('/app'); await page.getByText('Getting started').waitFor(); await shot('02-home');
await go('/app/templates'); await page.getByText('Use template').first().waitFor(); await shot('03-templates');
await go(`/app/workflows/${hello.id}`); await page.locator('.ffn .st').first().waitFor(); await shot('04-editor');
await page.locator('.react-flow__node', { hasText: 'Mark VIP' }).click(); await page.getByRole('tab', { name: /Data/ }).click(); await shot('05-editor-data');
await go('/app/connections'); await page.getByRole('button', { name: 'Add connection' }).click(); await page.getByPlaceholder('Search apps').waitFor(); await shot('06-connections-grid');
await page.getByRole('button', { name: /^Mattermost/ }).first().click(); await page.getByLabel('Server URL').fill('https://mattermost.edusuc.us'); await page.getByLabel('Bot / personal access token').fill('xxxxxxxxxxxxxxxx'); await shot('07-connect-mattermost');
await go(`/app/workflows/${fj.id}`); await page.locator('.react-flow__node').first().waitFor(); await page.locator('.react-flow__node', { hasText: 'Forgejo event' }).click(); await page.getByText('Production URL').waitFor(); await shot('08-forgejo-webhook');
await go(`/app/workflows/${slash.id}`); await page.locator('.react-flow__node').first().waitFor(); await page.getByRole('button', { name: 'Steps', exact: true }).click(); await page.getByText('When this happens:').waitFor(); await shot('09-steps-view'); await page.getByRole('button', { name: 'Canvas', exact: true }).click();
await go('/app/connections'); await page.getByRole('button', { name: 'Add connection' }).click(); await page.getByPlaceholder('Search apps').fill('mcp'); await page.getByRole('button', { name: /MCP server/ }).click();
await page.getByLabel('MCP endpoint URL').fill('https://aws-mcp.us-east-1.api.aws/mcp'); await page.getByLabel('Authentication').selectOption('awsSigv4'); await page.getByLabel('Default AWS Region for operations').fill('us-east-1'); await shot('10-aws-mcp-connection');
await go(`/app/workflows/${agent.id}`); await page.locator('.react-flow__node').first().waitFor(); await page.locator('.react-flow__node', { hasText: 'AWS assistant' }).click(); await page.locator('.inspector').getByText('MCP servers (their tools become agent tools)').waitFor(); await page.locator('.inspector .ib').evaluate((el) => { el.scrollTop = 420; }); await shot('11-agent-mcp');
await go('/app/developer'); await page.getByRole('tab', { name: 'Connect AI agents (MCP)' }).click(); await page.getByText('claude mcp add').waitFor(); await shot('12-developer-mcp');
await go('/app/social'); await page.locator('.cal-post').first().waitFor(); await page.locator('.cal-post').first().evaluate((el) => el.scrollIntoView({ block: 'center' })); await shot('13-social-calendar');
await page.getByRole('button', { name: 'New post', exact: true }).click(); const dlg = page.getByRole('dialog', { name: 'New post' }); await dlg.getByPlaceholder('What do you want to share?').fill('Applications are open for the Web Forx scholarship internship programme. Engineers across Africa: build real cloud and AI systems with mentors. Apply via admin@webforxtech.com #DevOps #Cloud'); await shot('14-social-composer');
await go(`/app/executions/${failRun.executionId}`); await page.getByText(/failed/).first().waitFor(); await shot('15-execution-failed');
await go('/app/academy'); await page.getByText('Your progress').waitFor(); await page.getByLabel(/Show teacher notes/).check(); await page.getByText('Teacher notes', { exact: true }).first().waitFor(); await shot('16-academy');
await browser.close(); await srv.stop(); await mock.close();
