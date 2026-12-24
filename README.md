# ForxFlow

**Self-hosted workflow automation for Web Forx Technology Limited.** It combines Zapier's simplicity (step-by-step builder, polling app triggers, templates, guided onboarding) with n8n's power (visual canvas, branching, code, expressions, self-hosting), and adds what both lack for our use: workspaces with RBAC in the free build, resume-from-failed-step, built-in MCP for AI agents, and SSRF-safe egress by default.

```
Forgejo push ─▶ Switch ─▶ Mattermost #engineering
/ticket in Mattermost ─▶ Taiga issue ─▶ reply in channel
Google Sheets new row ─▶ AI classify ─▶ Taiga / Mattermost / Sheets log
Claude / Codex / Hermes ─(MCP)─▶ build, run and debug workflows
```

## What's in the box

| Area | Highlights |
|---|---|
| Builder | Drag-and-drop canvas (React Flow) **and** a Steps view for non-technical users; schema-driven forms; `{{ expressions }}`; per-step Data tab; test-event listener for webhooks; version history + restore; import/export |
| Engine | Items-based DAG executor; If / Switch / Filter / Merge / Split / Aggregate / Sort / Dedupe / Wait / Code / Sub-workflow / Respond-to-webhook; per-step retries with backoff, timeouts, `onError: stop / continue / error branch`; error workflows; **resume from failed step without repeating side effects**; durable Wait (survives restarts); persistent queue |
| Triggers | Manual/API, Webhook (HMAC, GitHub, Forgejo/Gitea, GitLab, Taiga, Mattermost, basic, header), Schedule (cron/interval, time zones), polling (Google Sheets rows, Drive files, Gmail, Taiga items, RSS), Error, Sub-workflow; idempotency on retries |
| Apps (33 built in) | Mattermost, Taiga, Forgejo/Gitea, GitHub, GitLab, Jira, Google Sheets/Drive/Gmail/Calendar, Microsoft 365 (Outlook, Excel), SMTP, Resend, Slack, Discord, Telegram, X, LinkedIn, Facebook Pages + Instagram, Mastodon, OpenAI(-compatible), Anthropic, Ollama, AI (chat / extract / classify / tool-using agent), AWS (S3/SNS/SQS/Lambda via SigV4 + instance role), HTTP Request, Data store, RSS |
| Custom apps | **Import any API from its OpenAPI 3 / Swagger 2 document** (URL, file or paste; one action per operation; API key, bearer, basic, OAuth 2.0 and client-credentials sign-in; re-import with impact report). **Apprise** for 100+ notification services through one self-hosted gateway. **Activepieces integrations** (MIT, hundreds of apps): admins install pinned versions or bake them into the image; each call runs in a locked-down sandbox with the egress guard. No per-task fees. |
| Campaigns | Marketing and follow-up per product (brand): contacts with **recorded consent**, CSV import, website sign-up forms with double opt-in, **signed sign-up/activation events from your apps**, email sequences (lead follow-up, welcome, win-back, announcements) with daily limits, domain warm-up and sending hours; sends through **Amazon SES (IAM role)**, SMTP or Resend; click/open tracking with UTM tags; **one-click unsubscribe (RFC 8058)**, do-not-email list, SES/SNS and Resend bounce + spam-report handling; sign-ups credited to the email that drove them; results dashboard per product; workflow steps, a *Campaign event* trigger and MCP tools for agents. Guide: `docs/CAMPAIGNS.md` |
| Social planner | Postiz-style calendar: connect LinkedIn, X, Facebook/Instagram, Mastodon, Telegram, Discord, Slack, Mattermost; compose once with per-channel previews and character limits; AI drafting; schedule ahead; per-channel retries; workflow node + MCP tools |
| MCP client | Call any MCP server from workflows and AI agents: **AWS MCP Server (SigV4 with instance role)**, AgentCore, GitHub MCP, internal agents, other ForxFlow instances |
| Academy | 18 self-checking labs, teacher notes, cohort progress for instructors; Instructor Manual, Learner Workbook and a 3-minute narrated walkthrough video in `docs/training/` |
| Teams | Personal (isolated) + shared workspaces; roles viewer → operator → editor → admin → owner; invites; audit log; instance admin |
| Developers | REST API + OpenAPI 3.1; scoped, workspace-bound, expiring API keys; **MCP server** (Streamable HTTP + stdio bridge) — agents can list/run/build/debug workflows; every active workflow becomes an agent tool |
| Security | AES-256-GCM credential encryption with key rotation; scrypt passwords + lockout; CSRF header; strict CSP/HSTS; SSRF guard at socket-connect time; sandboxed Code node (separate process, Node permission model, memory/time caps); secrets in variables are write-only |
| Ops | Single container or systemd VM; Caddy auto-TLS; Litestream → S3 backups; Prometheus `/metrics`; JSON logs; `/healthz` `/readyz`; Terraform for AWS (private EC2, ALB + ACM + WAF, KMS, Secrets Manager, ECR, alarms, auto-recover); CI with tests + gitleaks + Trivy + Checkov |

## Quick start

**Docker (single host, 2 minutes)**
```bash
docker build -t forxflow:1.0.0 .
docker run -d --name forxflow -p 5680:5680 -v forxflow-data:/data \
  -e FORXFLOW_ENCRYPTION_KEYS="k1:$(openssl rand -base64 32)" \
  -e FORXFLOW_PUBLIC_URL=http://localhost:5680 \
  --read-only --tmpfs /tmp --cap-drop ALL --security-opt no-new-privileges forxflow:1.0.0
open http://localhost:5680        # first visit creates the admin account
```
Save the encryption key somewhere safe (password manager / Secrets Manager). Without it, saved connections can't be decrypted.

**Production on a VM with HTTPS:** `deploy/docker-compose.yml` (Caddy + optional Litestream/Ollama) or `deploy/install-vm.sh` (systemd, no Docker). **AWS:** `deploy/terraform/`. See [docs/RUNBOOK.md](docs/RUNBOOK.md).

**Local development**
```bash
npm ci && npm ci --prefix web
npm run build:web && npm run dev      # http://localhost:5680
# or: (cd web && npx vite) for hot-reload UI on :5173 proxying the API
```

## Tests
```bash
npm test                  # 58 tests: engine, API/RBAC/webhook security, connectors vs mock providers, MCP, SSRF, sandboxes, OpenAPI, Apprise, pieces
npm run test:e2e          # 28 browser journeys in Chrome (admin, operator, developer, mobile, custom apps, campaigns)
node tests/load.mjs       # throughput check (1,000 webhooks @ 50 concurrent)
```
Measured in a 2-vCPU sandbox: **~330 webhook-triggered executions/sec**, p50 ingest 108 ms, 0 errors.

## Documentation
- [docs/INTEGRATION_GUIDE.md](docs/INTEGRATION_GUIDE.md) — step-by-step: Forgejo, Mattermost, Taiga, Google, email, social, AI, agents (MCP), CI/CD, AWS
- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) — components, data model, execution model
- [docs/SECURITY.md](docs/SECURITY.md) — threat model, controls, residual risks
- [docs/RUNBOOK.md](docs/RUNBOOK.md) — deploy, upgrade, backup/restore, key rotation, incidents
- [docs/training/INSTRUCTOR_MANUAL.md](docs/training/INSTRUCTOR_MANUAL.md), [docs/training/LEARNER_WORKBOOK.md](docs/training/LEARNER_WORKBOOK.md) and [docs/training/forxflow-walkthrough.mp4](docs/training/forxflow-walkthrough.mp4) — teaching ForxFlow (DevOps Easy Learning)
- [docs/COMPARISON.md](docs/COMPARISON.md) — how ForxFlow maps to Zapier and n8n, and honest gaps

## Layout
```
server/src/          Node 22 API, engine, connectors, MCP (plain ESM JavaScript)
  engine/            executor, expressions, queue, triggers, sandbox, validation
  connectors/        one file per app family — add a connector by registering a definition
  routes/            REST API
web/                 React + Vite UI
tests/  e2e/         node:test suites, mock provider, Playwright journeys, load test
bin/                 MCP stdio bridge
deploy/              compose, Caddy, Litestream, systemd + VM installer, Terraform (AWS)
.github/ .forgejo/   CI/CD pipelines
```

© Web Forx Technology Limited. Internal software — not for redistribution.
