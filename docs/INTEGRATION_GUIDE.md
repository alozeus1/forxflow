# ForxFlow integration guide — Web Forx Technology Limited

Step-by-step instructions to connect ForxFlow to the Web Forx stack: Forgejo (source control), Mattermost (chat), Taiga (ticket board), Google Workspace (Sheets, Drive, Gmail), email, social media, AI models, AI agents (Claude, Codex, Hermes, Muse) and CI/CD.

> **Conventions.** `https://flow.webforxtech.com` stands for your ForxFlow URL (`FORXFLOW_PUBLIC_URL`). Anything in `{{ $vars.NAME }}` is a **workspace variable**: create it under *Variables & data* and tick **Secret** for tokens. Never paste secrets into workflow steps.

---

## 0. Before you start (once)

1. **Deploy ForxFlow with HTTPS** using [RUNBOOK.md](RUNBOOK.md). Every webhook and OAuth callback depends on a correct `FORXFLOW_PUBLIC_URL`.
2. **Decide the network path.** Two directions matter:
   - *Inbound* (apps → ForxFlow webhooks): Forgejo, Mattermost and Taiga must be able to reach `https://flow.webforxtech.com/webhook/...`. SaaS services (Google, GitHub, tree.taiga.io) need a publicly reachable URL. Internal-only services can use a VPN-only hostname.
   - *Outbound* (ForxFlow → apps): ForxFlow **blocks private/internal IPs by default** (SSRF protection). For internal hosts such as Forgejo behind the VPN, add them to `FORXFLOW_EGRESS_ALLOW_HOSTS`, e.g. `git.webforxtech.internal,10.20.0.0/16`, then restart.
3. **Create the team structure.** The first admin gets a shared workspace named *Web Forx Technology Limited*. Add more shared workspaces per team or project (for example *Platform engineering* or *DevOps Easy Learning cohort*), and invite people under *Settings → Members*:
   - **viewer**: read only
   - **operator**: can also run and retry workflows (good for interns and support)
   - **editor**: can also build workflows and connections
   - **admin**: can also manage members
4. **Set up failure alerts first.** Install the *Workflow failure alerts* template, point it at your `#alerts` Mattermost channel, and select it as the **Error workflow** (editor → ⋯ → Workflow settings) on every production workflow.

---

## 1. Forgejo (source control)

**What you can automate:** announce pushes and PRs, open issues from alerts or forms, comment on PRs (for example AI review summaries), react to releases, and trigger ForxFlow from pipelines.

### 1a. Let ForxFlow call Forgejo (actions)
1. In Forgejo, go to **Settings → Applications → Generate New Token**. Name it `forxflow` and grant the minimum scopes: `read:repository`, `write:issue` (add `write:repository` only if needed). Use a bot or service user, not a personal admin account.
2. In ForxFlow, open **Connections → Add connection → Forgejo / Gitea**. Enter the base URL (`https://git.webforxtech.internal`) and the token, then choose **Save and test**. You should see *Connected as forx*.
3. If Forgejo sits on a private IP, add its host to `FORXFLOW_EGRESS_ALLOW_HOSTS` (step 0.2).

### 1b. Let Forgejo trigger ForxFlow (webhooks)
1. Install the **Forgejo pushes & PRs → Mattermost** template, or add a *Forgejo / Gitea → Repository event* trigger.
2. Create a variable `FORGEJO_WEBHOOK_SECRET` (Secret ✓) with a long random value (`openssl rand -hex 32`). The trigger's *Signing secret* field already references `{{ $vars.FORGEJO_WEBHOOK_SECRET }}`.
3. **Save** the workflow and copy the **Production URL** from the trigger panel.
4. In Forgejo, go to **Repo (or Organization) → Settings → Webhooks → Add webhook → Forgejo**:
   - Target URL: the production URL
   - HTTP method: POST
   - Content type: `application/json`
   - Secret: the same value as the variable
   - Trigger on: *Push events* and *Pull request events* (or pick custom events)
5. **Private-network note:** Forgejo refuses to deliver webhooks to private addresses unless `[webhook] ALLOWED_HOST_LIST` in `app.ini` allows them. If ForxFlow resolves to a private IP, add its host or CIDR there and restart Forgejo.
6. Turn the workflow **Active**, then press **Test Delivery** in Forgejo. Check *Executions*: you should see a *Webhook* run. Signature failures return 401 and are logged as `webhook rejected`.

Optional: set *Only these events* (`push,pull_request`) on the trigger so other events are acknowledged and ignored.

### 1c. GitHub / GitLab
The same pattern applies with the **GitHub** (signature `X-Hub-Signature-256`) and **GitLab** (`X-Gitlab-Token`) triggers. GitHub retries are de-duplicated automatically using `X-GitHub-Delivery`.

---

## 2. Mattermost (`mattermost.edusuc.us`)

**What you can automate:** post to channels and DMs, create channels, add reactions, build slash commands (`/ticket`, `/deploy-status`) and chat assistants (an AI agent with per-channel memory).

### 2a. Bot connection (posting)
1. As a system admin, go to **System Console → Integrations → Bot Accounts** and check *Enable Bot Account Creation*.
2. Under **Integrations → Bot Accounts → Add Bot Account**, create a bot (for example `forxbot`) and copy its **access token**.
3. **Add the bot to every channel and team it posts in.** Bots can't post to channels they aren't members of.
4. In ForxFlow, open **Connections → Mattermost**. Enter the server URL `https://mattermost.edusuc.us` and the bot token, then choose **Save and test** (you should see *@forxbot*).
5. In a *Post message* step, either paste a **Channel ID** (channel menu → *View Info*) or fill in **Team name** and **Channel name**. Those are the URL slugs, e.g. `webforx` and `engineering`.

### 2b. Slash command → ForxFlow (for example `/ticket`)
1. Install the template **/ticket slash command → Taiga issue** and save it.
2. In Mattermost, go to **Integrations → Slash Commands → Add Slash Command**:
   - Trigger word: `ticket`
   - Request URL: the trigger's production URL
   - Request method: POST
   - Response username: ForxFlow
   - Autocomplete: on
3. Mattermost shows a **Token** after saving. Store it as the variable `MATTERMOST_SLASH_TOKEN` (Secret ✓). The trigger verifies every request against it.
4. Activate the workflow. In any channel, type `/ticket Login page returns 500`. You get a reply with the new Taiga issue number.

The trigger is set to *Respond using a "Respond to webhook" node*, and that node returns `{ "response_type": "in_channel", "text": "…" }`, which Mattermost displays.

### 2c. Outgoing webhook / chat assistant
1. Go to **Integrations → Outgoing Webhooks → Add**. Set the content type, channel, trigger words (for example `@forx`) and callback URL. Store the generated token as `MATTERMOST_OUTGOING_TOKEN`.
2. Use the **AI ops assistant in Mattermost** template. Add an AI connection (section 6), then add tools: pick workflows such as "create Taiga issue" or "look up sheet row" in the agent's *Tools* list.

**If Mattermost can't reach ForxFlow on an internal address:** Mattermost blocks integrations from calling internal IPs unless they're listed under **System Console → Environment → Developer → Allow untrusted internal connections to**. Add the ForxFlow host there.

---

## 3. Taiga (ticket board — tree.taiga.io / tickets.edusuc.net)

**What you can automate:** create user stories, issues and tasks from chat, forms, alerts and sheets; post board changes to Mattermost; produce daily AI digests; move statuses.

### 3a. Connection
1. Create a **service user** in Taiga (for example `svc-forxflow`) and add it as a member of only the projects it needs.
2. In ForxFlow, open **Connections → Taiga**:
   - API host: `https://api.taiga.io` for Taiga cloud (tree.taiga.io), or your self-hosted Taiga URL (for example `https://tickets.edusuc.net`)
   - Username and password of the service user (ForxFlow logs in and caches the token for 30 minutes). Alternatively, paste an existing auth token.
3. Choose **Save and test**. You should see *Connected as svc-forxflow*.
4. Steps accept a **project slug** (from the project URL, e.g. `webforx-platform`) or a numeric ID.
5. Status, priority and type are numeric IDs that differ per project. Run a *List statuses (find IDs)* step once and copy the IDs you need into variables (e.g. `TAIGA_STATUS_IN_PROGRESS`).

### 3b. Taiga → ForxFlow
- **Real-time (recommended):** go to **Project → Admin → Integrations → Webhooks → Add**. Set the URL to the *Taiga webhook* trigger's production URL and the secret key to the same value as the trigger's secret. ForxFlow verifies `X-TAIGA-WEBHOOK-SIGNATURE` (HMAC-SHA1). Template: **Taiga changes → Mattermost**.
- **Polling (no admin rights needed):** use the trigger *New user story / issue (polling)*. The first poll records what already exists and only new items fire after that.

---

## 4. Google Workspace (Sheets, Drive, Gmail, Calendar)

One **Google account** connection serves all four apps. Choose one of two methods.

### Option A — OAuth (acts as a user; needed for Gmail)
1. In Google Cloud Console, create a project such as `forxflow`.
2. Under **APIs & Services → Library**, enable the *Google Sheets API*, *Google Drive API*, *Gmail API* and *Google Calendar API*.
3. Configure the **OAuth consent screen**. Use the **Internal** user type if you're on Google Workspace, which avoids Google's app verification for internal users.
4. Under **Credentials → Create credentials → OAuth client ID → Web application**, set the authorized redirect URI to the URL shown in ForxFlow's connection dialog: `https://flow.webforxtech.com/oauth/callback`.
5. In ForxFlow, open **Connections → Google account → OAuth**, paste the client ID and secret, then choose **Save and sign in with Google** and approve. Tokens refresh automatically.

### Option B — Service account (best for Sheets/Drive automations)
1. Go to **IAM & Admin → Service accounts → Create**, then **Keys → Add key → JSON**.
2. **Share each sheet or Drive folder with the service account's email** (`…@….iam.gserviceaccount.com`), as Editor where it needs to write.
3. In ForxFlow, choose **Google account → Service account JSON** and paste the key. Store it only here, where it's encrypted.
4. Gmail and Calendar for a user require domain-wide delegation plus the *Impersonate user* field. Prefer Option A for Gmail.

### Using it
- **Append row (by column header)** maps values to the header row, so column order doesn't matter. Unknown headers fail with a clear error.
- **New row** trigger: polls every N minutes and fires once per new row. Each row arrives as `{ Header: value, _row: 12 }`.
- **Find rows by column value** → **Update row** (use `{{ $json._row }}`) gives you upsert patterns.
- Spreadsheet ID: the long ID in `docs.google.com/spreadsheets/d/<ID>/edit`.
- Templates: *Website form → Google Sheets + confirmation email*, *New Google Sheets row → Taiga user story*, *New Drive file → Mattermost*.
- **Microsoft Excel / Outlook:** use the *Microsoft 365* connection (Entra ID app registration; redirect URI as above). It can add rows to an Excel table and send Outlook mail.

---

## 5. Email

| Option | When | Setup |
|---|---|---|
| **Gmail** | Sending as a Google user | Google OAuth connection (section 4A) |
| **SMTP** | Amazon SES, Postmark, M365 relay, your mail server | *Email (SMTP)* connection: host, port 587 (STARTTLS) or 465 (TLS), username and password, default *From*. For SES, create SMTP credentials in the SES console and verify the sending domain. |
| **Resend** | Transactional email with good deliverability | *Resend* connection with an API key; verify the domain in Resend |

Sending domains need SPF, DKIM and DMARC records, or your mail lands in spam. Gmail can also act as a *trigger*: **New email matching search** (e.g. `from:no-reply@aws.amazon.com is:unread`).

---

## 6. AI models

| Provider | Connection fields | Notes |
|---|---|---|
| **Anthropic (Claude)** | API key, default model (e.g. `claude-sonnet-5-5`) | Check the current model IDs in the Anthropic docs |
| **OpenAI / compatible** | API key, base URL, default model | Change the base URL for OpenRouter, Groq, vLLM, LiteLLM or other gateways |
| **Ollama (local)** | URL (e.g. `http://ollama:11434`) | Data never leaves your network. Run with `docker compose --profile ai up -d`, then `docker compose exec ollama ollama pull llama3.1`. Add `ollama` to `FORXFLOW_EGRESS_ALLOW_HOSTS`. |

AI steps, all usable with any of these connections:
- **Ask AI**: a prompt, optionally returning JSON
- **Extract structured data**: turns emails or tickets into fields and returns `null` instead of guessing
- **Classify**: one output branch per category, plus *otherwise*
- **AI Agent**: an LLM that calls your **workflows as tools** (and optionally a web-fetch tool), with conversation memory keyed by e.g. Mattermost `channel_id`. Give each tool a precise name and description, because the model chooses tools from those.

Cost control: set *Max output tokens*, use Classify or Extract (short outputs) before Agent, and route low-risk work to Ollama.

---

## 7. AI agents operating ForxFlow (MCP) — Claude, Codex, Hermes, Muse

ForxFlow is an MCP server at `https://flow.webforxtech.com/mcp`.

1. Go to **Developer & API → API keys → Create**, choose the purpose *AI agent (MCP)*, the workspace, and an expiry (90 days). Copy the key. **Use one key per agent** so you can revoke each independently.
2. Connect your client:
   - **Claude Code**
     ```bash
     export FORXFLOW_API_KEY=ffk_...
     claude mcp add --transport http forxflow https://flow.webforxtech.com/mcp \
       --header "Authorization: Bearer $FORXFLOW_API_KEY"
     ```
   - **Clients that support remote HTTP MCP servers** (JSON config):
     ```json
     { "mcpServers": { "forxflow": { "type": "http", "url": "https://flow.webforxtech.com/mcp",
       "headers": { "Authorization": "Bearer ffk_..." } } } }
     ```
   - **Codex CLI, Hermes, Muse and other stdio-only clients** — use the bundled bridge (copy `bin/forxflow-mcp-stdio.js` to the agent's machine; it needs Node 18+):
     ```toml
     # ~/.codex/config.toml
     [mcp_servers.forxflow]
     command = "node"
     args = ["/opt/forxflow/bin/forxflow-mcp-stdio.js"]
     env = { FORXFLOW_URL = "https://flow.webforxtech.com", FORXFLOW_API_KEY = "ffk_..." }
     ```
     For Hermes or Muse, register a stdio MCP server with the same command, args and env in that agent's own MCP configuration. Check each client's current docs for the exact file and format, because these change between versions.
3. Verify by asking the agent *"list my ForxFlow workflows"*.

**What agents can do (scope-limited):** `list_workflows`, `run_workflow`, `get_execution`, `retry_execution`, `list_node_types`, `describe_node_type`, `list_connections`, `validate_workflow`, `create_workflow`, `update_workflow`, `set_workflow_active`, templates and the data store. Every **active** workflow with a Manual or *Called by another workflow* trigger is also exposed as its own tool (`wf_<name>_<id>`). Describe it under *Workflow settings → Description for agents*.

**Guardrails:** an agent's power is the key's scopes ∩ the key owner's role. Use the *Run workflows only* preset for agents that shouldn't build. Every agent action is audited with `via=mcp`. Agents never see secrets, only connection names and IDs.

### 7b. ForxFlow calling other MCP servers — including the AWS MCP Server
ForxFlow is also an MCP **client**. Add an **MCP server** connection, then either call its tools in a workflow (*MCP server → Call tool*) or give them to an **AI Agent** (agent step → *MCP servers*).

**AWS MCP Server**
1. Choose an AWS identity:
   - **Recommended:** run ForxFlow on EC2/ECS with an **instance/task role**; nothing secret is stored.
   - Otherwise, use access keys for a dedicated IAM user.
   - Grant least privilege, and prefer read-only. AWS documents IAM condition keys for the AWS MCP Server; use them to restrict what agents can do.
2. In ForxFlow, open **Connections → Add connection → MCP server**:
   - URL: `https://aws-mcp.us-east-1.api.aws/mcp` (or `https://aws-mcp.eu-central-1.api.aws/mcp`)
   - Authentication: **AWS SigV4**. Credentials: *IAM role of this server*, or access keys.
   - SigV4 service name: `aws-mcp` (default; confirm in AWS's current docs)
   - Default AWS Region for operations: e.g. `us-east-1` (sent as `AWS_REGION` in MCP `_meta`, the same as `mcp-proxy-for-aws --metadata`)
3. Choose **Save and test**. You should see *&lt;server name&gt; · N tools*.
4. Run *MCP server → List tools* once to see the exact tool names. Documentation search is `aws___search_documentation` with `{"search_phrase": "…"}`.
5. Templates:
   - **/awsdocs in Mattermost → AWS MCP Server**: chat-based documentation lookup.
   - **AWS cloud assistant (AI agent + AWS MCP, read-only)**: the agent is limited to documentation tools by default.

> **Write access:** `aws___run_script` executes Python with AWS API access. Expose it to an agent only with a tightly scoped, ideally read-only role, and keep a human approval step for anything that changes infrastructure.

**Other MCP servers** use *Bearer token* or *Custom header* auth: GitHub's MCP server, internal agents, or another ForxFlow instance (`https://…/mcp` with an `ffk_` key). Servers that answer with JSON or SSE both work.

---

## 8. Social media

All platforms require **your own developer app**. Posting permissions usually need **app review** and sometimes a paid API tier. Set this up early, because review can take days. These connectors are marked *verify on setup*, so test each against the platform's current docs before relying on it.

| Platform | Steps |
|---|---|
| **LinkedIn** | linkedin.com/developers → create app (linked to the Web Forx company page) → products *Share on LinkedIn* + *Sign In with LinkedIn using OpenID Connect* → Auth → redirect URL `https://flow.webforxtech.com/oauth/callback` → in ForxFlow, *LinkedIn* connection with client ID and secret → sign in. Posting as the **company page** needs `w_organization_social` (Community Management API approval); set *Author URN* to `urn:li:organization:<id>`. |
| **X** | developer.x.com → project and app → *User authentication settings*: OAuth 2.0, type *Web App*, callback URL as above → in ForxFlow, *X* connection with client ID and secret → sign in. Posting requires an API tier that includes write access. |
| **Facebook Page / Instagram** | developers.facebook.com → app → add *Facebook Login* → generate a **long-lived Page access token** with `pages_manage_posts` (plus `instagram_content_publish` and the IG business account ID for Instagram) → *Facebook Pages & Instagram* connection. Store the token here only. |
| **Mastodon, Telegram, Discord, Slack** | Token or webhook-URL connections — no app review needed. |

Template: **Cross-post to LinkedIn, X, Facebook & Mattermost**. Each post step is set to *Continue on error*, so one platform failing doesn't block the others.

### 8b. Social planner (Postiz-style scheduling)
1. Open **Social planner → Add channel** and connect each account (the same connections as above). Use the ⚙ button on a channel to set its defaults: the Telegram chat, Slack or Mattermost channel, LinkedIn author URN, or Facebook Page vs Instagram.
2. Choose **New post** (or + on a calendar day). Write once, pick channels, optionally customise the text per channel, and watch the per-platform character counters. Use **Write with AI** (any AI connection) to draft.
3. Choose **Schedule**, **Post now** or **Save draft**. A publisher runs every 15 s. Each channel is retried up to 3 times on transient errors; 4xx errors fail immediately with the reason shown. A post that only partly succeeds is marked *Partly published*, and **Retry failed channels** re-sends only to the failed ones.
4. Automate it:
   - The workflow step **Social planner → Schedule post** (template *Weekly AI-drafted social post*) saves AI drafts for human approval.
   - The MCP tools `social_list_channels`, `social_schedule_post` (drafts by default) and `social_list_posts` let agents propose posts.

### 8c. Custom apps — any API, 100+ notification services, Activepieces integrations (no subscriptions)
All three run on your own server. Nothing is billed per task.

**A. Any API with an OpenAPI (Swagger) document** — editors, per workspace
1. Find the API's document: usually `/openapi.json`, `/swagger.json`, `/v3/api-docs` or a link in the provider's developer docs. ForxFlow supports OpenAPI 3.x and Swagger 2.0, in JSON or YAML, up to 5 MB and 500 operations.
2. **Connections → Custom apps → Import an API.** Paste the URL, upload the file or paste the text, then press **Preview**.
3. Check what ForxFlow detected:
   - **Base URL:** relative server URLs are resolved against the document URL.
   - **Sign-in:** API key (header or query), bearer token, basic auth, OAuth 2.0 (authorization code with PKCE) or OAuth 2.0 client credentials.
   - **Operations:** untick anything you don't need (deprecated ones start unticked). Read any **Import notes**; for example, file uploads and cookie parameters are not supported.
4. Press **Import**, then **Connect**. Create one connection per environment (dev, staging, prod); each can override the base URL and add extra headers. **Save and test** calls a GET that needs no inputs (ForxFlow prefers `/me`, `/user`, `/health`).
5. In the editor, the app appears in the step library under its name, with one action per operation. Path, query and header parameters and JSON body fields become form fields, all of which accept `{{ expressions }}`. Two options are available on every action: **Return status and headers too**, and **Do not fail on HTTP errors**. Arrays in a response become one item per element.
6. When the provider ships a new version, use **Re-import**. Workflows keep working unless an operation disappeared, and ForxFlow lists the workflows affected.
- **Sharing:** instance admins can tick *Make available in every workspace*. Imports made with API keys are always limited to one workspace.
- **Agents:** imported apps also appear in the MCP tools `list_node_types` and `describe_node_type`, so Claude, Codex, Hermes and Muse can build workflows with them.

**B. Apprise — Microsoft Teams, PagerDuty, Signal, ntfy, Pushover, Gotify, SMS, email and 100+ more through one connection**
1. Run Apprise API next to ForxFlow, on the internal network only (Apprise API is MIT-licensed; the library is BSD-2-Clause):
   ```yaml
   # add to deploy/docker-compose.yml
   apprise:
     image: caronc/apprise:latest   # pin a digest in production
     environment: { APPRISE_STATEFUL_MODE: simple, APPRISE_WORKER_COUNT: "1" }
     volumes: [ "apprise-config:/config" ]
     # no "ports:" — reachable only from ForxFlow on the compose network
   ```
   Add `apprise` to `FORXFLOW_EGRESS_ALLOW_HOSTS`, because it is a private address.
2. Open Apprise's web UI (`/cfg/<key>`, through an SSH tunnel or port-forward) and save a configuration under a key such as `webforx`. Tag each destination (`devops`, `oncall`, `leadership`). The service tokens stay inside Apprise.
3. In ForxFlow: **Add connection → Apprise**. Set URL `http://apprise:8000`, Mode *Saved configuration key*, Key `webforx`. **Save and test** shows how many destinations and tags it found.
4. Use the **Apprise → Send notification** step:
   - **Tags:** a comma means OR and a space means AND, e.g. `devops, oncall`.
   - **Type:** `info`, `success`, `warning` or `failure`.
   - **Format:** text, markdown or HTML.
   - **Errors:** "no destination matched the tags, or at least one notification failed" comes from Apprise's HTTP 424.
- **Stateless mode** (Apprise URLs stored, encrypted, in the ForxFlow connection) also works, but the saved-key mode keeps tokens out of ForxFlow entirely.
- If you turn on `APPRISE_AUTH_REQUIRED`, add the basic-auth username and password to the connection.

**C. Activepieces integrations (Slack, Notion, Trello, HubSpot and hundreds more)** — instance admins
Activepieces publishes its integrations ("pieces") as MIT-licensed npm packages. The enterprise folder is a separate license, and ForxFlow does not use it. ForxFlow runs each piece call in a short-lived, locked-down process:
- **Files:** it can only read the piece's own folder.
- **Processes:** it cannot start other processes or workers.
- **Environment:** its environment is empty, with no server secrets.
- **Network:** every outbound connection passes the same egress policy as workflows, so private networks and cloud metadata are blocked unless allow-listed.
- **Limits:** memory is capped at 256 MB and calls time out after `FORXFLOW_PIECE_TIMEOUT_MS` (default 120 s).

1. Find a piece and its exact version at [activepieces.com/pieces](https://www.activepieces.com/pieces), or with `npm view @activepieces/piece-trello version`.
2. Choose either path:
   - **Runtime install (quick):** **Connections → Custom apps → Activepieces → Install from npm**, e.g. `@activepieces/piece-trello` and version `0.9.0`. Install scripts never run and versions must be exact. Installing a newer version later upgrades the piece in place, and workflows keep working.
   - **Baked into the image (recommended for production):**
     ```bash
     docker build --build-arg PIECES="@activepieces/piece-trello@0.9.0 @activepieces/piece-notion@0.8.3" -t forxflow:1.2.0 .
     ```
     Then set `FORXFLOW_PIECES_INSTALL=disabled`. Admins see the baked pieces under **Ready to turn on**.
3. **Connect:** pieces that offer a token sign-in (API key, bot token, username and password) use it. OAuth-only pieces use ForxFlow's OAuth flow; register an app with the provider and set its redirect URL to `<PUBLIC_URL>/oauth/callback`. **Save and test** runs the piece's own credential check when it has one.
4. **Use:** each piece action is a step. For dynamic dropdowns (channels, boards, lists), choose the connection, then press **Load** to fetch live options; you can always type an ID or an expression instead. Every input item runs in the same sandbox call.

**Limits:**
- Piece *triggers* are not used. Start workflows with Schedule, Webhook or polling triggers.
- "Wait for approval" style actions (waitpoints) and agent tools inside pieces are not supported.
- Files written by pieces come back as `data:` URIs (10 MB max).

**Settings:**

| Setting | Default | Purpose |
|---|---|---|
| `FORXFLOW_PIECES_INSTALL` | `enabled` | `disabled` blocks installs from the UI/API |
| `FORXFLOW_PIECES_ALLOW` | `@activepieces/piece-` | Package name prefixes that may be installed |
| `FORXFLOW_PIECES_DIRS` | `/app/pieces` in the image | Read-only folders with pre-installed pieces |
| `FORXFLOW_NPM_REGISTRY` | npm default | Use your own registry mirror (Verdaccio, Artifactory, Nexus) |
| `FORXFLOW_PIECE_TIMEOUT_MS` | `120000` | Per-call time limit |

---

### 8d. Campaigns — marketing email for your products
See **docs/CAMPAIGNS.md** for the full setup:
- **DNS:** SPF, DKIM and DMARC on a sending subdomain.
- **SES:** production access, plus an IAM role scoped to your sending identities.
- **Your apps:** signed sign-up events.
- **Website:** the sign-up form.
- **Bounces:** SES/SNS or Resend bounce webhooks.
- **Rollout:** a week-by-week launch plan for WFT Connect, ApexPredict and EduSuc.

---

## 9. CI/CD and your own services

Trigger any workflow from a Forgejo or GitHub Actions job (use an API key with the *Run workflows only* preset, stored as a CI secret):
```yaml
- name: Notify ForxFlow
  run: |
    curl -sf -X POST "https://flow.webforxtech.com/api/v1/workflows/${{ vars.FORXFLOW_WORKFLOW_ID }}/run" \
      -H "Authorization: Bearer ${{ secrets.FORXFLOW_API_KEY }}" -H "Content-Type: application/json" \
      -d '{"input": {"repo": "${{ github.repository }}", "sha": "${{ github.sha }}", "status": "deployed"}, "wait": false}'
```
- `wait: true` returns the workflow's output synchronously (up to the timeout), which is useful as a lightweight internal API.
- Webhook workflows set to *Respond using a node* behave like serverless endpoints (see the template *Build an API endpoint*).
- The OpenAPI spec is at `/api/v1/openapi.json`. Import it into Postman or generate a client.

### AWS
Use the **AWS** connection in *IAM role* mode on EC2 or ECS. No access keys are stored; grant the instance role least-privilege permissions (e.g. `s3:PutObject` on one prefix, `sns:Publish` on one topic). Available steps: S3 put/get/list (with SSE-KMS), SNS publish, SQS send and Lambda invoke.

---

## 10. Go-live checklist (per workflow)

- [ ] Uses connections and `$vars` secrets; nothing secret is typed into steps
- [ ] Webhook triggers verify signatures and tokens (not "Nothing")
- [ ] External steps have **Retries** (2–3) and a deliberate **If this step fails** choice
- [ ] **Error workflow** set to the alerts workflow
- [ ] Tested with **Run** (or *Listen for test event*) and the Data tab checked for every step
- [ ] Ran once end to end against real systems in a personal or staging workspace, then **Duplicate → copy to workspace** into the shared workspace and reconnected
- [ ] *Save run data: only for failed runs* if payloads contain personal data
- [ ] Owner named in the workflow description

## Troubleshooting

| Symptom | Fix |
|---|---|
| `Blocked request to private address …` | Add the host to `FORXFLOW_EGRESS_ALLOW_HOSTS` and restart |
| Webhook returns 404 *Workflow is not active* | Turn **Active** on (test URLs only work while the editor is listening) |
| Webhook returns 401 | Secret mismatch: compare the provider's secret with the variable; check for whitespace |
| Mattermost post 403 | The bot isn't a member of the channel or team |
| Taiga 400 *version* | Concurrent edit; *Update status / comment* retries with the latest version, so re-run |
| Google 403 | Sheet not shared with the service account, or the API isn't enabled in the Cloud project |
| OAuth *redirect_uri_mismatch* | The redirect URI must exactly equal `FORXFLOW_PUBLIC_URL` + `/oauth/callback` |
| `needs a … connection` | Pick a connection in the step's *Setup* tab |
| Run *interrupted by a server restart* | Open the execution → **Retry from failed step** |
