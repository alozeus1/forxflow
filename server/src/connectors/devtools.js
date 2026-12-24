// Team & engineering tools: Mattermost, Taiga, Forgejo/Gitea, GitHub, GitLab, Jira.
import { F, requireParams } from './registry.js';

const trim = (u) => String(u || '').replace(/\/+$/, '');
const webhookFields = (help) => [
  F.str('token', 'Webhook ID', { readonly: true }),
  F.str('secret', 'Signing secret / token', { placeholder: '{{ $vars.WEBHOOK_SECRET }}', help }),
  F.sel('responseMode', 'Respond', [{ value: 'immediately', label: 'Immediately' }, { value: 'lastNode', label: 'With last node output' }, { value: 'respondNode', label: 'Using a Respond node' }], { default: 'immediately' }),
];

// ---------------- Mattermost ----------------
const mm = (c) => ({ base: `${trim(c.serverUrl)}/api/v4`, headers: { authorization: `Bearer ${c.accessToken}` } });
async function mmChannelId(p, c, http) {
  if (p.channelId) return p.channelId;
  requireParams(p, ['team', 'channel']);
  const { base, headers } = mm(c);
  const ch = await http.requestOk({ url: `${base}/teams/name/${encodeURIComponent(p.team)}/channels/name/${encodeURIComponent(String(p.channel).replace(/^[~#]/, ''))}`, headers }, 'Mattermost channel lookup');
  return ch.id;
}
export const mattermost = {
  id: 'mattermost', name: 'Mattermost', category: 'Communication', icon: 'message-square', color: '#1e325c',
  description: 'Post messages, DMs, create channels, react — and trigger workflows from outgoing webhooks or slash commands.',
  docsUrl: 'https://developers.mattermost.com/integrate/reference/rest-api/',
  auth: {
    type: 'custom',
    fields: [F.str('serverUrl', 'Server URL', { required: true, placeholder: 'https://mattermost.edusuc.us' }), F.pw('accessToken', 'Bot / personal access token', { required: true })],
    help: 'System Console → Integrations → Bot Accounts → create a bot (or Profile → Security → Personal Access Tokens). Add the bot to the channels it posts in.',
    test: async (c, { http }) => { const { base, headers } = mm(c); const me = await http.requestOk({ url: `${base}/users/me`, headers }, 'Mattermost'); return { account: `@${me.username}` }; },
  },
  triggers: [{ id: 'event', name: 'Outgoing webhook / slash command', triggerKind: 'webhook', presetAuth: 'mattermost', requiresAuth: false,
    description: 'Point a Mattermost outgoing webhook or slash command at this URL. The token Mattermost shows you goes in "Signing secret / token".',
    fields: webhookFields('The token Mattermost generated for the outgoing webhook or slash command') }],
  actions: [
    { id: 'postMessage', name: 'Post message', mode: 'perItem', fields: [
      F.str('channelId', 'Channel ID', { help: 'Or leave blank and use team + channel name' }), F.str('team', 'Team name (URL slug)'), F.str('channel', 'Channel name (URL slug)', { placeholder: 'town-square' }),
      F.text('message', 'Message (Markdown)', { required: true }), F.str('rootId', 'Reply to post ID (thread)'), F.json('props', 'Props / attachments JSON (optional)')],
      async run({ params: p, credential: c, http }) {
        const { base, headers } = mm(c);
        const channel_id = await mmChannelId(p, c, http);
        const props = p.props && typeof p.props === 'object' ? p.props : (p.props ? JSON.parse(p.props) : undefined);
        const r = await http.requestOk({ url: `${base}/posts`, method: 'POST', headers, json: { channel_id, message: p.message, root_id: p.rootId || undefined, props } }, 'Mattermost post');
        return { id: r.id, channelId: r.channel_id, message: r.message, createAt: r.create_at };
      } },
    { id: 'directMessage', name: 'Send direct message', mode: 'perItem', fields: [F.str('username', 'Recipient username', { required: true }), F.text('message', 'Message', { required: true })],
      async run({ params: p, credential: c, http }) {
        const { base, headers } = mm(c);
        const [me, them] = await Promise.all([http.requestOk({ url: `${base}/users/me`, headers }), http.requestOk({ url: `${base}/users/username/${encodeURIComponent(String(p.username).replace(/^@/, ''))}`, headers }, 'Mattermost user lookup')]);
        const ch = await http.requestOk({ url: `${base}/channels/direct`, method: 'POST', headers, json: [me.id, them.id] }, 'Mattermost DM channel');
        const r = await http.requestOk({ url: `${base}/posts`, method: 'POST', headers, json: { channel_id: ch.id, message: p.message } }, 'Mattermost post');
        return { id: r.id, channelId: ch.id };
      } },
    { id: 'createChannel', name: 'Create channel', mode: 'perItem', fields: [F.str('team', 'Team name', { required: true }), F.str('name', 'Channel name (slug)', { required: true }), F.str('displayName', 'Display name', { required: true }), F.sel('type', 'Type', [{ value: 'O', label: 'Public' }, { value: 'P', label: 'Private' }], { default: 'O' }), F.text('purpose', 'Purpose')],
      async run({ params: p, credential: c, http }) {
        const { base, headers } = mm(c);
        const team = await http.requestOk({ url: `${base}/teams/name/${encodeURIComponent(p.team)}`, headers }, 'Mattermost team lookup');
        const r = await http.requestOk({ url: `${base}/channels`, method: 'POST', headers, json: { team_id: team.id, name: p.name, display_name: p.displayName, type: p.type || 'O', purpose: p.purpose || '' } }, 'Mattermost create channel');
        return { id: r.id, name: r.name };
      } },
    { id: 'addReaction', name: 'Add reaction', mode: 'perItem', fields: [F.str('postId', 'Post ID', { required: true }), F.str('emoji', 'Emoji name', { default: 'white_check_mark' })],
      async run({ params: p, credential: c, http }) {
        const { base, headers } = mm(c);
        const me = await http.requestOk({ url: `${base}/users/me`, headers });
        return http.requestOk({ url: `${base}/reactions`, method: 'POST', headers, json: { user_id: me.id, post_id: p.postId, emoji_name: p.emoji } }, 'Mattermost reaction');
      } },
    { id: 'listPosts', name: 'Get recent channel posts', mode: 'perItem', fields: [F.str('channelId', 'Channel ID'), F.str('team', 'Team name'), F.str('channel', 'Channel name'), F.num('perPage', 'Max posts', { default: 30 })],
      async run({ params: p, credential: c, http }) {
        const { base, headers } = mm(c);
        const id = await mmChannelId(p, c, http);
        const r = await http.requestOk({ url: `${base}/channels/${id}/posts`, headers, query: { per_page: Math.min(Number(p.perPage) || 30, 200) } }, 'Mattermost posts');
        return (r.order || []).map((pid) => r.posts[pid]).map((x) => ({ id: x.id, userId: x.user_id, message: x.message, createAt: x.create_at, rootId: x.root_id }));
      } },
  ],
};

// ---------------- Taiga ----------------
const taigaTokens = new Map(); // cacheKey -> { token, exp }
async function taiga(c, http) {
  const base = `${trim(c.baseUrl || 'https://api.taiga.io')}/api/v1`;
  if (c.authToken) return { base, headers: { authorization: `Bearer ${c.authToken}` } };
  const key = `${base}|${c.username}`;
  const hit = taigaTokens.get(key);
  if (hit && hit.exp > Date.now()) return { base, headers: { authorization: `Bearer ${hit.token}` } };
  const r = await http.requestOk({ url: `${base}/auth`, method: 'POST', json: { type: 'normal', username: c.username, password: c.password } }, 'Taiga login');
  taigaTokens.set(key, { token: r.auth_token, exp: Date.now() + 30 * 60000 });
  return { base, headers: { authorization: `Bearer ${r.auth_token}` } };
}
async function taigaProjectId(p, base, headers, http) {
  if (/^\d+$/.test(String(p.project))) return Number(p.project);
  const r = await http.requestOk({ url: `${base}/projects/by_slug`, query: { slug: p.project }, headers }, 'Taiga project lookup');
  return r.id;
}
const taigaTags = (t) => (Array.isArray(t) ? t : String(t || '').split(',').map((s) => s.trim()).filter(Boolean));
export const taigaConnector = {
  id: 'taiga', name: 'Taiga', category: 'Project management', icon: 'kanban-square', color: '#83c3a5',
  description: 'Create and update user stories, issues and tasks on Taiga (tree.taiga.io or self-hosted).',
  docsUrl: 'https://docs.taiga.io/api.html',
  auth: {
    type: 'custom',
    fields: [F.str('baseUrl', 'API host', { default: 'https://api.taiga.io', help: 'Taiga cloud (tree.taiga.io) uses https://api.taiga.io. Self-hosted: your Taiga URL.' }),
      F.str('username', 'Username or email'), F.pw('password', 'Password'), F.pw('authToken', 'Or: existing auth token', { help: 'Use a dedicated service account with only the projects it needs.' })],
    test: async (c, { http }) => { const { base, headers } = await taiga(c, http); const me = await http.requestOk({ url: `${base}/users/me`, headers }, 'Taiga'); return { account: me.username }; },
  },
  triggers: [
    { id: 'webhook', name: 'Taiga webhook', triggerKind: 'webhook', presetAuth: 'taiga', requiresAuth: false, description: 'Project → Admin → Integrations → Webhooks. Paste this URL and the same secret key.', fields: webhookFields('The "secret key" you set on the Taiga webhook (verifies X-TAIGA-WEBHOOK-SIGNATURE)') },
    { id: 'newItem', name: 'New user story / issue (polling)', triggerKind: 'poll', fields: [F.str('project', 'Project slug or ID', { required: true }), F.sel('itemType', 'Type', ['userstories', 'issues', 'tasks'], { default: 'issues' }), F.num('intervalMinutes', 'Check every (minutes)', { default: 5 })],
      async poll({ params: p, credential: c, http, state }) {
        const { base, headers } = await taiga(c, http);
        const project = await taigaProjectId(p, base, headers, http);
        const list = await http.requestOk({ url: `${base}/${p.itemType || 'issues'}`, query: { project }, headers: { ...headers, 'x-disable-pagination': 'True' } }, 'Taiga list');
        const maxId = Math.max(0, ...list.map((x) => x.id));
        const fresh = state ? list.filter((x) => x.id > (state.maxId || 0)).sort((a, b) => a.id - b.id) : [];
        return { items: fresh.map((x) => ({ id: x.id, ref: x.ref, subject: x.subject, status: x.status_extra_info?.name, owner: x.owner_extra_info?.username, createdDate: x.created_date })), state: { maxId: Math.max(maxId, state?.maxId || 0) } };
      } },
  ],
  actions: [
    { id: 'createUserStory', name: 'Create user story', mode: 'perItem', fields: [F.str('project', 'Project slug or ID', { required: true }), F.str('subject', 'Subject', { required: true }), F.text('description', 'Description'), F.str('tags', 'Tags (comma-separated)'), F.str('statusId', 'Status ID (optional)')],
      async run({ params: p, credential: c, http }) {
        const { base, headers } = await taiga(c, http);
        const project = await taigaProjectId(p, base, headers, http);
        const r = await http.requestOk({ url: `${base}/userstories`, method: 'POST', headers, json: { project, subject: p.subject, description: p.description || '', tags: taigaTags(p.tags), ...(p.statusId ? { status: Number(p.statusId) } : {}) } }, 'Taiga create story');
        return { id: r.id, ref: r.ref, subject: r.subject, version: r.version, projectId: project };
      } },
    { id: 'createIssue', name: 'Create issue', mode: 'perItem', fields: [F.str('project', 'Project slug or ID', { required: true }), F.str('subject', 'Subject', { required: true }), F.text('description', 'Description'), F.str('tags', 'Tags (comma-separated)'),
      F.str('priorityId', 'Priority ID (optional)'), F.str('severityId', 'Severity ID (optional)'), F.str('typeId', 'Type ID (optional)')],
      async run({ params: p, credential: c, http }) {
        const { base, headers } = await taiga(c, http);
        const project = await taigaProjectId(p, base, headers, http);
        const body = { project, subject: p.subject, description: p.description || '', tags: taigaTags(p.tags) };
        if (p.priorityId) body.priority = Number(p.priorityId); if (p.severityId) body.severity = Number(p.severityId); if (p.typeId) body.type = Number(p.typeId);
        const r = await http.requestOk({ url: `${base}/issues`, method: 'POST', headers, json: body }, 'Taiga create issue');
        return { id: r.id, ref: r.ref, subject: r.subject, projectId: project };
      } },
    { id: 'createTask', name: 'Create task', mode: 'perItem', fields: [F.str('project', 'Project slug or ID', { required: true }), F.str('userStoryId', 'User story ID'), F.str('subject', 'Subject', { required: true }), F.text('description', 'Description')],
      async run({ params: p, credential: c, http }) {
        const { base, headers } = await taiga(c, http);
        const project = await taigaProjectId(p, base, headers, http);
        const r = await http.requestOk({ url: `${base}/tasks`, method: 'POST', headers, json: { project, subject: p.subject, description: p.description || '', ...(p.userStoryId ? { user_story: Number(p.userStoryId) } : {}) } }, 'Taiga create task');
        return { id: r.id, ref: r.ref, subject: r.subject };
      } },
    { id: 'updateItem', name: 'Update status / comment', mode: 'perItem', fields: [F.sel('itemType', 'Type', ['userstories', 'issues', 'tasks'], { default: 'userstories' }), F.str('id', 'Item ID', { required: true }), F.str('statusId', 'New status ID'), F.text('comment', 'Comment')],
      async run({ params: p, credential: c, http }) {
        const { base, headers } = await taiga(c, http);
        const url = `${base}/${p.itemType}/${p.id}`;
        const cur = await http.requestOk({ url, headers }, 'Taiga get item'); // Taiga uses optimistic concurrency: send current version
        const body = { version: cur.version };
        if (p.statusId) body.status = Number(p.statusId); if (p.comment) body.comment = p.comment;
        const r = await http.requestOk({ url, method: 'PATCH', headers, json: body }, 'Taiga update');
        return { id: r.id, ref: r.ref, status: r.status, version: r.version };
      } },
    { id: 'list', name: 'List items', mode: 'perItem', fields: [F.str('project', 'Project slug or ID', { required: true }), F.sel('itemType', 'Type', ['userstories', 'issues', 'tasks'], { default: 'userstories' }), F.str('statusId', 'Filter by status ID')],
      async run({ params: p, credential: c, http }) {
        const { base, headers } = await taiga(c, http);
        const project = await taigaProjectId(p, base, headers, http);
        const r = await http.requestOk({ url: `${base}/${p.itemType}`, query: { project, status: p.statusId || undefined }, headers: { ...headers, 'x-disable-pagination': 'True' } }, 'Taiga list');
        return r.map((x) => ({ id: x.id, ref: x.ref, subject: x.subject, status: x.status_extra_info?.name, statusId: x.status, assignedTo: x.assigned_to_extra_info?.username, createdDate: x.created_date, tags: x.tags }));
      } },
    { id: 'listStatuses', name: 'List statuses (find IDs)', mode: 'perItem', fields: [F.str('project', 'Project slug or ID', { required: true }), F.sel('itemType', 'Type', [{ value: 'userstory-statuses', label: 'User story' }, { value: 'issue-statuses', label: 'Issue' }, { value: 'task-statuses', label: 'Task' }], { default: 'userstory-statuses' })],
      async run({ params: p, credential: c, http }) {
        const { base, headers } = await taiga(c, http);
        const project = await taigaProjectId(p, base, headers, http);
        return (await http.requestOk({ url: `${base}/${p.itemType}`, query: { project }, headers }, 'Taiga statuses')).map((s) => ({ id: s.id, name: s.name, isClosed: s.is_closed }));
      } },
  ],
};

// ---------------- Forgejo / Gitea ----------------
const fj = (c) => ({ base: `${trim(c.baseUrl)}/api/v1`, headers: { authorization: `token ${c.token}`, accept: 'application/json' } });
const repoFields = [F.str('owner', 'Owner / org', { required: true }), F.str('repo', 'Repository', { required: true })];
export const forgejo = {
  id: 'forgejo', name: 'Forgejo / Gitea', category: 'Developer', icon: 'git-branch', color: '#fb923c',
  description: 'Issues, comments, PRs and push/PR webhooks for Forgejo or Gitea (works behind your VPN).',
  docsUrl: 'https://forgejo.org/docs/latest/user/api-usage/',
  auth: { type: 'custom', fields: [F.str('baseUrl', 'Forgejo URL', { required: true, placeholder: 'https://git.webforxtech.internal' }), F.pw('token', 'Access token', { required: true, help: 'Settings → Applications → Generate token. Scopes: read:repository, write:issue (add more only if needed).' })],
    test: async (c, { http }) => { const { base, headers } = fj(c); const u = await http.requestOk({ url: `${base}/user`, headers }, 'Forgejo'); return { account: u.login }; } },
  triggers: [{ id: 'event', name: 'Repository event (push, PR, issue…)', triggerKind: 'webhook', presetAuth: 'forgejo', requiresAuth: false,
    description: 'Repo → Settings → Webhooks → Add webhook → Forgejo. Content type: application/json. Set the same secret here.',
    fields: [...webhookFields('Webhook secret (verifies X-Forgejo-Signature / X-Gitea-Signature HMAC-SHA256)'), F.str('events', 'Only these events (X-Forgejo-Event, comma-separated, optional)', { placeholder: 'push,pull_request' })] }],
  actions: [
    { id: 'createIssue', name: 'Create issue', mode: 'perItem', fields: [...repoFields, F.str('title', 'Title', { required: true }), F.text('body', 'Body (Markdown)'), F.str('labels', 'Label IDs (comma-separated, optional)')],
      async run({ params: p, credential: c, http }) {
        const { base, headers } = fj(c);
        const labels = p.labels ? String(p.labels).split(',').map((x) => Number(x.trim())).filter(Boolean) : undefined;
        const r = await http.requestOk({ url: `${base}/repos/${p.owner}/${p.repo}/issues`, method: 'POST', headers, json: { title: p.title, body: p.body || '', labels } }, 'Forgejo create issue');
        return { number: r.number, id: r.id, url: r.html_url, title: r.title };
      } },
    { id: 'comment', name: 'Comment on issue / PR', mode: 'perItem', fields: [...repoFields, F.num('number', 'Issue or PR number', { required: true }), F.text('body', 'Comment', { required: true })],
      run: async ({ params: p, credential: c, http }) => { const { base, headers } = fj(c); const r = await http.requestOk({ url: `${base}/repos/${p.owner}/${p.repo}/issues/${p.number}/comments`, method: 'POST', headers, json: { body: p.body } }, 'Forgejo comment'); return { id: r.id, url: r.html_url }; } },
    { id: 'setIssueState', name: 'Close / reopen issue', mode: 'perItem', fields: [...repoFields, F.num('number', 'Issue number', { required: true }), F.sel('state', 'State', ['closed', 'open'], { default: 'closed' })],
      run: async ({ params: p, credential: c, http }) => { const { base, headers } = fj(c); const r = await http.requestOk({ url: `${base}/repos/${p.owner}/${p.repo}/issues/${p.number}`, method: 'PATCH', headers, json: { state: p.state } }, 'Forgejo update issue'); return { number: r.number, state: r.state }; } },
    { id: 'listPulls', name: 'List pull requests', mode: 'perItem', fields: [...repoFields, F.sel('state', 'State', ['open', 'closed', 'all'], { default: 'open' })],
      run: async ({ params: p, credential: c, http }) => { const { base, headers } = fj(c); return (await http.requestOk({ url: `${base}/repos/${p.owner}/${p.repo}/pulls`, query: { state: p.state, limit: 50 }, headers }, 'Forgejo PRs')).map((x) => ({ number: x.number, title: x.title, author: x.user?.login, url: x.html_url, head: x.head?.ref, base: x.base?.ref, createdAt: x.created_at, mergeable: x.mergeable })); } },
    { id: 'listIssues', name: 'List issues', mode: 'perItem', fields: [...repoFields, F.sel('state', 'State', ['open', 'closed', 'all'], { default: 'open' }), F.str('labels', 'Label names (comma-separated)')],
      run: async ({ params: p, credential: c, http }) => { const { base, headers } = fj(c); return (await http.requestOk({ url: `${base}/repos/${p.owner}/${p.repo}/issues`, query: { state: p.state, labels: p.labels || undefined, type: 'issues', limit: 50 }, headers }, 'Forgejo issues')).map((x) => ({ number: x.number, title: x.title, author: x.user?.login, url: x.html_url, labels: (x.labels || []).map((l) => l.name), createdAt: x.created_at })); } },
  ],
};

// ---------------- GitHub ----------------
const gh = (c) => ({ base: trim(c.apiUrl || 'https://api.github.com'), headers: { authorization: `Bearer ${c.token}`, accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28' } });
export const github = {
  id: 'github', name: 'GitHub', category: 'Developer', icon: 'github', color: '#24292f', description: 'Issues, comments, PRs, Actions dispatch and webhooks.',
  auth: { type: 'custom', fields: [F.pw('token', 'Fine-grained personal access token', { required: true }), F.str('apiUrl', 'API URL', { default: 'https://api.github.com', help: 'GitHub Enterprise Server: https://HOST/api/v3' })],
    test: async (c, { http }) => { const { base, headers } = gh(c); const u = await http.requestOk({ url: `${base}/user`, headers }, 'GitHub'); return { account: u.login }; } },
  triggers: [{ id: 'event', name: 'Repository event', triggerKind: 'webhook', presetAuth: 'github', requiresAuth: false, description: 'Repo → Settings → Webhooks. Content type application/json.', fields: [...webhookFields('Webhook secret (verifies X-Hub-Signature-256)'), F.str('events', 'Only these events (X-GitHub-Event, comma-separated)')] }],
  actions: [
    { id: 'createIssue', name: 'Create issue', mode: 'perItem', fields: [...repoFields, F.str('title', 'Title', { required: true }), F.text('body', 'Body'), F.str('labels', 'Labels (comma-separated)')],
      run: async ({ params: p, credential: c, http }) => { const { base, headers } = gh(c); const r = await http.requestOk({ url: `${base}/repos/${p.owner}/${p.repo}/issues`, method: 'POST', headers, json: { title: p.title, body: p.body || '', labels: p.labels ? String(p.labels).split(',').map((s) => s.trim()) : undefined } }, 'GitHub create issue'); return { number: r.number, url: r.html_url }; } },
    { id: 'comment', name: 'Comment on issue / PR', mode: 'perItem', fields: [...repoFields, F.num('number', 'Number', { required: true }), F.text('body', 'Comment', { required: true })],
      run: async ({ params: p, credential: c, http }) => { const { base, headers } = gh(c); const r = await http.requestOk({ url: `${base}/repos/${p.owner}/${p.repo}/issues/${p.number}/comments`, method: 'POST', headers, json: { body: p.body } }, 'GitHub comment'); return { id: r.id, url: r.html_url }; } },
    { id: 'dispatchWorkflow', name: 'Run Actions workflow', mode: 'perItem', fields: [...repoFields, F.str('workflow', 'Workflow file or ID', { required: true, placeholder: 'deploy.yml' }), F.str('ref', 'Branch/tag', { default: 'main' }), F.json('inputs', 'Inputs')],
      run: async ({ params: p, credential: c, http }) => { const { base, headers } = gh(c); await http.requestOk({ url: `${base}/repos/${p.owner}/${p.repo}/actions/workflows/${encodeURIComponent(p.workflow)}/dispatches`, method: 'POST', headers, json: { ref: p.ref || 'main', inputs: typeof p.inputs === 'object' && p.inputs ? p.inputs : {} } }, 'GitHub dispatch'); return { dispatched: true, workflow: p.workflow, ref: p.ref }; } },
    { id: 'listPulls', name: 'List pull requests', mode: 'perItem', fields: [...repoFields, F.sel('state', 'State', ['open', 'closed', 'all'], { default: 'open' })],
      run: async ({ params: p, credential: c, http }) => { const { base, headers } = gh(c); return (await http.requestOk({ url: `${base}/repos/${p.owner}/${p.repo}/pulls`, query: { state: p.state, per_page: 50 }, headers }, 'GitHub PRs')).map((x) => ({ number: x.number, title: x.title, author: x.user?.login, url: x.html_url, draft: x.draft })); } },
  ],
};

// ---------------- GitLab ----------------
const gl = (c) => ({ base: `${trim(c.baseUrl || 'https://gitlab.com')}/api/v4`, headers: { 'private-token': c.token } });
const glProject = (p) => encodeURIComponent(p.project);
export const gitlab = {
  id: 'gitlab', name: 'GitLab', category: 'Developer', icon: 'gitlab', color: '#fc6d26', description: 'Issues, notes, pipelines and webhooks (gitlab.com or self-managed).',
  auth: { type: 'custom', fields: [F.str('baseUrl', 'GitLab URL', { default: 'https://gitlab.com' }), F.pw('token', 'Access token (api scope)', { required: true })],
    test: async (c, { http }) => { const { base, headers } = gl(c); const u = await http.requestOk({ url: `${base}/user`, headers }, 'GitLab'); return { account: u.username }; } },
  triggers: [{ id: 'event', name: 'Project event', triggerKind: 'webhook', presetAuth: 'gitlab', requiresAuth: false, description: 'Project → Settings → Webhooks. Set the secret token.', fields: webhookFields('Secret token (verifies X-Gitlab-Token)') }],
  actions: [
    { id: 'createIssue', name: 'Create issue', mode: 'perItem', fields: [F.str('project', 'Project ID or path (group/name)', { required: true }), F.str('title', 'Title', { required: true }), F.text('description', 'Description'), F.str('labels', 'Labels (comma-separated)')],
      run: async ({ params: p, credential: c, http }) => { const { base, headers } = gl(c); const r = await http.requestOk({ url: `${base}/projects/${glProject(p)}/issues`, method: 'POST', headers, json: { title: p.title, description: p.description || '', labels: p.labels || undefined } }, 'GitLab create issue'); return { iid: r.iid, url: r.web_url }; } },
    { id: 'comment', name: 'Comment on issue', mode: 'perItem', fields: [F.str('project', 'Project ID or path', { required: true }), F.num('iid', 'Issue IID', { required: true }), F.text('body', 'Comment', { required: true })],
      run: async ({ params: p, credential: c, http }) => { const { base, headers } = gl(c); const r = await http.requestOk({ url: `${base}/projects/${glProject(p)}/issues/${p.iid}/notes`, method: 'POST', headers, json: { body: p.body } }, 'GitLab note'); return { id: r.id }; } },
    { id: 'runPipeline', name: 'Run pipeline', mode: 'perItem', fields: [F.str('project', 'Project ID or path', { required: true }), F.str('ref', 'Branch', { default: 'main' })],
      run: async ({ params: p, credential: c, http }) => { const { base, headers } = gl(c); const r = await http.requestOk({ url: `${base}/projects/${glProject(p)}/pipeline`, method: 'POST', query: { ref: p.ref || 'main' }, headers }, 'GitLab pipeline'); return { id: r.id, status: r.status, url: r.web_url }; } },
  ],
};

// ---------------- Jira (Cloud) ----------------
export const jira = {
  id: 'jira', name: 'Jira Cloud', category: 'Project management', icon: 'trello', color: '#0052cc', description: 'Create issues and comments in Jira Cloud.',
  auth: { type: 'custom', fields: [F.str('siteUrl', 'Site URL', { required: true, placeholder: 'https://yourco.atlassian.net' }), F.str('email', 'Account email', { required: true }), F.pw('apiToken', 'API token', { required: true })],
    test: async (c, { http }) => { const u = await http.requestOk({ url: `${trim(c.siteUrl)}/rest/api/3/myself`, headers: { authorization: 'Basic ' + Buffer.from(`${c.email}:${c.apiToken}`).toString('base64') } }, 'Jira'); return { account: u.displayName }; } },
  actions: [{ id: 'createIssue', name: 'Create issue', mode: 'perItem', fields: [F.str('projectKey', 'Project key', { required: true }), F.str('issueType', 'Issue type', { default: 'Task' }), F.str('summary', 'Summary', { required: true }), F.text('description', 'Description (plain text)')],
    async run({ params: p, credential: c, http }) {
      const description = p.description ? { type: 'doc', version: 1, content: [{ type: 'paragraph', content: [{ type: 'text', text: String(p.description) }] }] } : undefined;
      const r = await http.requestOk({ url: `${trim(c.siteUrl)}/rest/api/3/issue`, method: 'POST', headers: { authorization: 'Basic ' + Buffer.from(`${c.email}:${c.apiToken}`).toString('base64') }, json: { fields: { project: { key: p.projectKey }, issuetype: { name: p.issueType || 'Task' }, summary: p.summary, description } } }, 'Jira create issue');
      return { key: r.key, id: r.id, url: `${trim(c.siteUrl)}/browse/${r.key}` };
    } }],
};
