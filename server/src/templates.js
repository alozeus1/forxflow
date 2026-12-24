// Ready-made workflows tailored to the Web Forx stack (Forgejo, Mattermost, Taiga, Google Workspace, AI, social).
import { createWorkflow } from './routes/workflows.js';

const N = (id, type, name, col, row, params = {}, extra = {}) => ({ id, type, name, position: { x: 80 + col * 280, y: 120 + row * 150 }, params, ...extra });
const E = (source, target, sourceHandle = 'main', targetHandle = 'in0') => ({ source, target, sourceHandle, targetHandle });

export const TEMPLATES = [
  { id: 'hello-world', name: 'Hello ForxFlow (start here)', category: 'Getting started', apps: ['core'], difficulty: 'Beginner',
    description: 'A 3-step tour: manual trigger → edit fields with expressions → filter. Run it and inspect each step.',
    build: () => ({ definition: { nodes: [
      N('start', 'core.manual', 'Start', 0, 1, { sampleInput: { name: 'Ada Lovelace', email: 'ADA@EXAMPLE.COM', score: 92 } }),
      N('set', 'core.set', 'Clean up data', 1, 1, { fields: [{ name: 'email', value: '{{ $json.email.toLowerCase() }}' }, { name: 'firstName', value: "{{ $json.name.split(' ')[0] }}" }, { name: 'greeting', value: 'Welcome aboard, {{ $json.name }}!' }], keepOthers: true }),
      N('if', 'core.if', 'High score?', 2, 1, { conditions: [{ left: '{{ $json.score }}', op: 'gte', right: '80' }], combine: 'and' }),
      N('yes', 'core.set', 'Mark VIP', 3, 0, { fields: [{ name: 'tier', value: 'VIP' }], keepOthers: true }),
      N('no', 'core.set', 'Mark standard', 3, 2, { fields: [{ name: 'tier', value: 'standard' }], keepOthers: true }),
    ], edges: [E('start', 'set'), E('set', 'if'), E('if', 'yes', 'true'), E('if', 'no', 'false')] } }) },
  { id: 'forgejo-to-mattermost', name: 'Forgejo pushes & PRs → Mattermost', category: 'Engineering', apps: ['forgejo', 'mattermost'], difficulty: 'Beginner',
    description: 'Announce pushes and pull requests from a Forgejo repo in a Mattermost channel, with signature verification.',
    build: () => ({ definition: { nodes: [
      N('hook', 'forgejo.event', 'Forgejo event', 0, 1, { secret: '{{ $vars.FORGEJO_WEBHOOK_SECRET }}', events: 'push,pull_request', responseMode: 'immediately' }),
      N('sw', 'core.switch', 'Which event?', 1, 1, { value: "{{ $json.headers['x-forgejo-event'] || $json.headers['x-gitea-event'] }}", rules: [{ op: 'equals', right: 'push', label: 'Push' }, { op: 'equals', right: 'pull_request', label: 'PR' }] }),
      N('push', 'mattermost.postMessage', 'Announce push', 2, 0, { team: 'webforx', channel: 'engineering', message: ':rocket: **{{ $json.body.pusher.login }}** pushed {{ $json.body.commits.length }} commit(s) to `{{ $json.body.repository.full_name }}` ({{ $json.body.ref.replace(\'refs/heads/\', \'\') }})\n{{ $json.body.commits.slice(0,5).map(c => \'- \' + c.message.split(\'\\n\')[0]).join(\'\\n\') }}' }),
      N('pr', 'mattermost.postMessage', 'Announce PR', 2, 2, { team: 'webforx', channel: 'engineering', message: ':twisted_rightwards_arrows: PR **#{{ $json.body.number }} {{ $json.body.pull_request.title }}** was {{ $json.body.action }} by {{ $json.body.sender.login }}\n{{ $json.body.pull_request.html_url }}' }),
    ], edges: [E('hook', 'sw'), E('sw', 'push', 'case_0'), E('sw', 'pr', 'case_1')] } }) },
  { id: 'mattermost-slash-taiga', name: '/ticket slash command → Taiga issue', category: 'Project management', apps: ['mattermost', 'taiga'], difficulty: 'Intermediate',
    description: 'Type "/ticket Login page is broken" in Mattermost to create a Taiga issue and get the link back in the channel.',
    build: () => ({ definition: { nodes: [
      N('slash', 'mattermost.event', 'Slash command /ticket', 0, 1, { secret: '{{ $vars.MATTERMOST_SLASH_TOKEN }}', responseMode: 'respondNode' }),
      N('taiga', 'taiga.createIssue', 'Create Taiga issue', 1, 1, { project: 'webforx-platform', subject: '{{ $json.body.text }}', description: 'Reported in Mattermost by @{{ $json.body.user_name }} in ~{{ $json.body.channel_name }}', tags: 'from-mattermost' }),
      N('reply', 'core.respondWebhook', 'Reply in Mattermost', 2, 1, { status: 200, body: { response_type: 'in_channel', text: ':white_check_mark: Created Taiga issue #{{ $json.ref }} — {{ $json.subject }}' } }),
    ], edges: [E('slash', 'taiga'), E('taiga', 'reply')] } }) },
  { id: 'taiga-to-mattermost', name: 'Taiga changes → Mattermost', category: 'Project management', apps: ['taiga', 'mattermost'], difficulty: 'Beginner',
    description: 'Post new and updated Taiga user stories / issues to a team channel (uses Taiga native webhooks, verified with HMAC).',
    build: () => ({ definition: { nodes: [
      N('hook', 'taiga.webhook', 'Taiga webhook', 0, 1, { secret: '{{ $vars.TAIGA_WEBHOOK_KEY }}' }),
      N('f', 'core.filter', 'Only stories & issues', 1, 1, { conditions: [{ left: '{{ $json.body.type }}', op: 'regex', right: '^(userstory|issue)$' }], combine: 'and' }),
      N('mm', 'mattermost.postMessage', 'Notify channel', 2, 1, { team: 'webforx', channel: 'delivery', message: ':clipboard: {{ $json.body.type }} **#{{ $json.body.data.ref }} {{ $json.body.data.subject }}** was {{ $json.body.action }}d by {{ $json.body.by.full_name }}\n{{ $json.body.data.permalink }}' }),
    ], edges: [E('hook', 'f'), E('f', 'mm')] } }) },
  { id: 'form-to-sheets-email', name: 'Website form → Google Sheets + confirmation email', category: 'Sales & marketing', apps: ['googleSheets', 'gmail'], difficulty: 'Beginner',
    description: 'Accept form posts, log them to a sheet (mapped by column header), email the person, and return JSON to the website.',
    build: () => ({ definition: { nodes: [
      N('hook', 'core.webhook', 'Form submitted', 0, 1, { method: 'POST', authMode: 'header', headerName: 'X-Form-Key', secret: '{{ $vars.FORM_KEY }}', responseMode: 'respondNode' }),
      N('sheet', 'googleSheets.appendRow', 'Log to sheet', 1, 1, { spreadsheetId: 'PASTE_SPREADSHEET_ID', sheet: 'Leads', mapping: 'columns', columns: [{ header: 'Date', value: '{{ $now }}' }, { header: 'Name', value: '{{ $json.body.name }}' }, { header: 'Email', value: '{{ $json.body.email }}' }, { header: 'Message', value: '{{ $json.body.message }}' }] }),
      N('mail', 'gmail.send', 'Confirmation email', 2, 1, { to: "{{ $node['Form submitted'].json.body.email }}", subject: 'Thanks for contacting Web Forx Technology Limited', text: "Hi {{ $node['Form submitted'].json.body.name }},\n\nThanks for reaching out — our team will reply within one business day.\n\nWeb Forx Technology Limited" }),
      N('ok', 'core.respondWebhook', 'Respond OK', 3, 1, { status: 200, body: { ok: true } }),
    ], edges: [E('hook', 'sheet'), E('sheet', 'mail'), E('mail', 'ok')] } }) },
  { id: 'daily-standup-digest', name: 'AI daily stand-up digest (Taiga → Mattermost)', category: 'AI', apps: ['taiga', 'ai', 'mattermost'], difficulty: 'Intermediate',
    description: 'Every weekday at 9:00, pull in-progress Taiga stories, have AI write a short digest, and post it.',
    build: () => ({ definition: { nodes: [
      N('cron', 'core.schedule', 'Weekdays 9:00', 0, 1, { mode: 'cron', cron: '0 9 * * 1-5', timezone: 'America/Chicago' }),
      N('list', 'taiga.list', 'In-progress stories', 1, 1, { project: 'webforx-platform', itemType: 'userstories' }),
      N('agg', 'core.aggregate', 'Collect', 2, 1, { outputField: 'stories' }),
      N('ai', 'ai.chat', 'Write digest', 3, 1, { system: 'You write crisp engineering stand-up digests in Markdown. Max 12 bullet points.', prompt: 'Summarise these Taiga stories grouped by status, flag anything unassigned:\n{{ JSON.stringify($json.stories) }}', maxTokens: 800 }),
      N('mm', 'mattermost.postMessage', 'Post digest', 4, 1, { team: 'webforx', channel: 'standup', message: '#### :sunrise: Daily digest — {{ $today }}\n{{ $json.text }}' }),
    ], edges: [E('cron', 'list'), E('list', 'agg'), E('agg', 'ai'), E('ai', 'mm')] } }) },
  { id: 'ai-support-triage', name: 'AI support triage → Taiga / Mattermost / Sheets', category: 'AI', apps: ['ai', 'taiga', 'mattermost', 'googleSheets'], difficulty: 'Advanced',
    description: 'Classify incoming requests with AI. Bugs become Taiga issues, sales leads alert the team, everything is logged.',
    build: () => ({ definition: { nodes: [
      N('hook', 'core.webhook', 'New request', 0, 1, { method: 'POST', authMode: 'header', headerName: 'X-Api-Key', secret: '{{ $vars.SUPPORT_HOOK_KEY }}' }),
      N('prep', 'core.set', 'Prepare text', 1, 1, { fields: [{ name: 'text', value: '{{ $json.body.subject }}\n\n{{ $json.body.message }}' }, { name: 'from', value: '{{ $json.body.email }}' }], keepOthers: false }),
      N('cls', 'ai.classify', 'Classify', 2, 1, { text: '{{ $json.text }}', categories: [{ label: 'bug', description: 'Something in our product is broken' }, { label: 'sales', description: 'Pricing, demo, or purchase interest' }, { label: 'question', description: 'How-to or general question' }] }),
      N('bug', 'taiga.createIssue', 'Taiga bug', 3, 0, { project: 'webforx-platform', subject: '{{ $json.text.split(\'\\n\')[0] }}', description: '{{ $json.text }}\n\nFrom: {{ $json.from }}', tags: 'support,ai-triaged' }),
      N('sales', 'mattermost.postMessage', 'Alert sales', 3, 1, { team: 'webforx', channel: 'sales', message: ':moneybag: New sales lead from {{ $json.from }}:\n> {{ $json.text }}' }),
      N('log', 'googleSheets.appendRow', 'Log request', 3, 2, { spreadsheetId: 'PASTE_SPREADSHEET_ID', sheet: 'Support', mapping: 'list', values: ['{{ $now }}', '{{ $json.from }}', '{{ $json.classification }}', '{{ $json.text }}'] }),
    ], edges: [E('hook', 'prep'), E('prep', 'cls'), E('cls', 'bug', 'case_0'), E('cls', 'sales', 'case_1'), E('cls', 'log', 'case_2'), E('cls', 'log', 'fallback')] } }) },
  { id: 'social-cross-post', name: 'Cross-post to LinkedIn, X, Facebook & Mattermost', category: 'Social media', apps: ['linkedin', 'x', 'facebook', 'mattermost'], difficulty: 'Intermediate',
    description: 'Run with { "text": "…" } (from the editor, API or an AI agent) to publish everywhere and log it.',
    build: () => ({ definition: { nodes: [
      N('start', 'core.manual', 'Post text', 0, 1, { sampleInput: { text: 'Web Forx Technology Limited is hiring cloud engineers! #DevOps #AWS', link: 'https://webforxtech.com' }, inputSchema: '{ "text": string, "link"?: string }' }),
      N('li', 'linkedin.post', 'LinkedIn', 1, 0, { text: '{{ $json.text }}\n{{ $json.link || "" }}' }, { settings: { onError: 'continue' } }),
      N('x', 'x.post', 'X', 1, 1, { text: '{{ $fn.truncate($json.text + " " + ($json.link || ""), 280) }}' }, { settings: { onError: 'continue' } }),
      N('fb', 'facebook.pagePost', 'Facebook Page', 1, 2, { message: '{{ $json.text }}', link: '{{ $json.link }}' }, { settings: { onError: 'continue' } }),
      N('merge', 'core.merge', 'Wait for all', 2, 1, { mode: 'wait' }),
      N('mm', 'mattermost.postMessage', 'Tell marketing', 3, 1, { team: 'webforx', channel: 'marketing', message: ":mega: Published: {{ $trigger.text }}" }),
    ], edges: [E('start', 'li'), E('start', 'x'), E('start', 'fb'), E('li', 'merge', 'main', 'in0'), E('x', 'merge', 'main', 'in1'), E('merge', 'mm')] } }) },
  { id: 'sheets-row-to-taiga', name: 'New Google Sheets row → Taiga user story', category: 'Project management', apps: ['googleSheets', 'taiga'], difficulty: 'Beginner',
    description: 'Zapier-style: every new row in a "Requests" sheet becomes a Taiga user story.',
    build: () => ({ definition: { nodes: [
      N('row', 'googleSheets.newRow', 'New row in Requests', 0, 1, { spreadsheetId: 'PASTE_SPREADSHEET_ID', sheet: 'Requests', intervalMinutes: 5 }),
      N('story', 'taiga.createUserStory', 'Create user story', 1, 1, { project: 'webforx-platform', subject: '{{ $json.Title }}', description: '{{ $json.Details }}\n\nRequested by {{ $json.Requester }} (sheet row {{ $json._row }})', tags: 'from-sheet' }),
    ], edges: [E('row', 'story')] } }) },
  { id: 'drive-file-to-mattermost', name: 'New Drive file → Mattermost', category: 'Files', apps: ['googleDrive', 'mattermost'], difficulty: 'Beginner',
    description: 'Tell a channel whenever someone drops a file into a shared Drive folder.',
    build: () => ({ definition: { nodes: [
      N('file', 'googleDrive.newFile', 'New file in folder', 0, 1, { folderId: 'PASTE_FOLDER_ID', intervalMinutes: 5 }),
      N('mm', 'mattermost.postMessage', 'Notify', 1, 1, { team: 'webforx', channel: 'documents', message: ':page_facing_up: New file **{{ $json.name }}** — {{ $json.webViewLink }}' }),
    ], edges: [E('file', 'mm')] } }) },
  { id: 'error-alerts', name: 'Workflow failure alerts (error workflow)', category: 'Operations', apps: ['core', 'mattermost'], difficulty: 'Beginner',
    description: 'Select this as the "Error workflow" in any workflow\'s settings to get a Mattermost alert with a link when it fails.',
    build: () => ({ definition: { nodes: [
      N('err', 'core.error', 'On failure', 0, 1),
      N('mm', 'mattermost.postMessage', 'Alert on-call', 1, 1, { team: 'webforx', channel: 'alerts', message: ':rotating_light: **{{ $json.workflow.name }}** failed at step *{{ $json.execution.error.nodeName }}*: {{ $json.execution.error.message }}\n{{ $json.execution.url }}' }),
    ], edges: [E('err', 'mm')] } }) },
  { id: 'ai-agent-mattermost', name: 'AI ops assistant in Mattermost (agent + memory)', category: 'AI', apps: ['mattermost', 'ai'], difficulty: 'Advanced',
    description: 'Outgoing webhook on a trigger word (e.g. "@forx") → AI agent with per-channel memory and your workflows as tools → reply in the channel.',
    build: () => ({ definition: { nodes: [
      N('mm', 'mattermost.event', 'Message to @forx', 0, 1, { secret: '{{ $vars.MATTERMOST_OUTGOING_TOKEN }}', responseMode: 'respondNode' }),
      N('agent', 'ai.agent', 'Ops agent', 1, 1, { system: 'You are Forx, the Web Forx Technology Limited operations assistant. Answer briefly. Use tools to act; never invent ticket numbers.', prompt: "{{ $json.body.text.replace(/^@?forx\\s*/i, '') }}", memoryKey: '{{ $json.body.channel_id }}', tools: [], maxIterations: 6 }),
      N('reply', 'core.respondWebhook', 'Reply', 2, 1, { status: 200, body: { text: '{{ $json.output }}' } }),
    ], edges: [E('mm', 'agent'), E('agent', 'reply')] } }) },
  { id: 'weekly-hours-reminder', name: 'Friday timesheet reminder', category: 'Operations', apps: ['core', 'mattermost'], difficulty: 'Beginner',
    description: 'Every Friday at 3pm, remind staff and interns to submit hours on the Web Forx timer.',
    build: () => ({ definition: { nodes: [
      N('cron', 'core.schedule', 'Fridays 15:00', 0, 1, { mode: 'cron', cron: '0 15 * * 5', timezone: 'America/Chicago' }),
      N('mm', 'mattermost.postMessage', 'Remind team', 1, 1, { team: 'webforx', channel: 'town-square', message: ':alarm_clock: Reminder: please submit this week\'s hours at https://timer.dev.webforxtech.com before 6pm.' }),
    ], edges: [E('cron', 'mm')] } }) },
  { id: 'rss-ai-digest', name: 'AWS news RSS → AI summary → Mattermost', category: 'AI', apps: ['rss', 'ai', 'mattermost'], difficulty: 'Intermediate',
    description: 'Watch the AWS "What\'s New" feed, summarise each item in one line with AI, and share it.',
    build: () => ({ definition: { nodes: [
      N('rss', 'rss.newItem', 'AWS What\'s New', 0, 1, { url: 'https://aws.amazon.com/about-aws/whats-new/recent/feed/', intervalMinutes: 60 }),
      N('ai', 'ai.chat', 'One-line summary', 1, 1, { prompt: 'In one sentence, why should a cloud DevOps team care about this? Title: {{ $json.title }}. Summary: {{ $json.summary }}', maxTokens: 120 }),
      N('mm', 'mattermost.postMessage', 'Share', 2, 1, { team: 'webforx', channel: 'cloud-news', message: ":cloud: [{{ $node['AWS What\\'s New'].json.title }}]({{ $node['AWS What\\'s New'].json.link }})\n{{ $json.text }}" }),
    ], edges: [E('rss', 'ai'), E('ai', 'mm')] } }) },
  { id: 'api-endpoint', name: 'Build an API endpoint (webhook → data store → JSON)', category: 'Developer', apps: ['core', 'datastore'], difficulty: 'Intermediate',
    description: 'A tiny authenticated REST endpoint: count calls per user in the data store and return JSON.',
    build: () => ({ definition: { nodes: [
      N('hook', 'core.webhook', 'GET /hits', 0, 1, { method: 'GET', authMode: 'header', headerName: 'X-Api-Key', secret: '{{ $vars.ENDPOINT_KEY }}', responseMode: 'respondNode' }),
      N('inc', 'datastore.increment', 'Count hit', 1, 1, { table: 'hits', key: "{{ $json.query.user || 'anonymous' }}", field: 'count', by: 1 }),
      N('resp', 'core.respondWebhook', 'Return JSON', 2, 1, { status: 200, body: { user: '{{ $json.key }}', hits: '{{ $json.count }}' } }),
    ], edges: [E('hook', 'inc'), E('inc', 'resp')] } }) },
  { id: 'aws-docs-slash', name: '/awsdocs in Mattermost → AWS MCP Server', category: 'AI', apps: ['mattermost', 'mcp'], difficulty: 'Intermediate',
    description: 'Type "/awsdocs s3 object lock" in Mattermost; ForxFlow asks the AWS MCP Server\'s documentation search and replies in the channel.',
    build: () => ({ definition: { nodes: [
      N('slash', 'mattermost.event', 'Slash command /awsdocs', 0, 1, { secret: '{{ $vars.MATTERMOST_AWSDOCS_TOKEN }}', responseMode: 'respondNode' }),
      N('docs', 'mcp.callTool', 'Search AWS docs (AWS MCP)', 1, 1, { tool: 'aws___search_documentation', arguments: { search_phrase: '{{ $json.body.text }}', limit: 3 }, failOnToolError: true, parseJson: true }, { settings: { retries: 2, retryDelayMs: 2000 } }),
      N('reply', 'core.respondWebhook', 'Reply in channel', 2, 1, { status: 200, body: { response_type: 'in_channel', text: ":books: **AWS docs for:** {{ $node['Slash command /awsdocs'].json.body.text }}\n\n{{ $json.text.slice(0, 3500) }}" } }),
    ], edges: [E('slash', 'docs'), E('docs', 'reply')] } }) },
  { id: 'aws-ops-agent', name: 'AWS cloud assistant (AI agent + AWS MCP, read-only)', category: 'AI', apps: ['ai', 'mcp'], difficulty: 'Advanced',
    description: 'An AI agent that answers AWS questions using the AWS MCP Server\'s documentation tools. Read-only by default; add aws___run_script only with a least-privilege role.',
    build: () => ({ definition: { nodes: [
      N('start', 'core.manual', 'Question', 0, 1, { sampleInput: { question: 'How do I enable S3 versioning with Terraform, and what does it cost?' }, inputSchema: '{ "question": string }' }),
      N('agent', 'ai.agent', 'AWS assistant', 1, 1, { system: 'You are the Web Forx cloud assistant. Use the AWS documentation tools to ground every answer and cite the URLs you used. Never guess service limits or prices.',
        prompt: '{{ $json.question }}', mcpServers: [{ connectionId: '', allow: 'aws___search_documentation, aws___read_documentation' }], maxIterations: 6, maxTokens: 1500 }),
    ], edges: [E('start', 'agent')] } }) },
  { id: 'social-weekly-hiring', name: 'Weekly AI-drafted social post (human approval)', category: 'Social media', apps: ['ai', 'social'], difficulty: 'Intermediate',
    description: 'Every Monday, AI drafts a post about the Web Forx internship programme and saves it as a draft in the Social planner for a human to approve and schedule.',
    build: () => ({ definition: { nodes: [
      N('cron', 'core.schedule', 'Mondays 09:00', 0, 1, { mode: 'cron', cron: '0 9 * * 1', timezone: 'America/Chicago' }),
      N('ai', 'ai.chat', 'Draft post', 1, 1, { system: 'You write upbeat, professional LinkedIn posts for Web Forx Technology Limited. Max 900 characters, 2-3 hashtags, no emojis overload.', prompt: 'Write this week\'s post inviting engineers in Africa to apply to the free, scholarship-based Web Forx internship programme. Contact: admin@webforxtech.com', maxTokens: 500 }),
      N('post', 'social.schedulePost', 'Save draft in planner', 2, 1, { content: '{{ $json.text }}', channels: '', draft: true }),
    ], edges: [E('cron', 'ai'), E('ai', 'post')] } }) },
];

export function installTemplate(id, workspaceId, userId) {
  const t = TEMPLATES.find((x) => x.id === id);
  if (!t) return null;
  const b = t.build();
  return createWorkflow({ workspaceId, name: b.name || t.name, description: t.description, definition: b.definition, tags: [t.category.toLowerCase().replace(/\s+/g, '-'), 'template'], userId });
}

export function seedWelcome(workspaceId, userId) {
  try { installTemplate('hello-world', workspaceId, userId); } catch { /* non-fatal */ }
}
