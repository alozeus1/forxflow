# ForxFlow vs Zapier vs n8n

ForxFlow was designed by taking what works in each product and closing the gaps that matter for Web Forx Technology Limited. Third-party facts below were checked in November 2026. Vendors change plans often, so re-check before quoting them.

| | Zapier | n8n (self-hosted Community) | **ForxFlow** |
|---|---|---|---|
| Hosting | Cloud only | Self-hosted or n8n Cloud | Self-hosted (container or VM, your AWS account) |
| Pricing model | Per-task plans (e.g. Free 100 tasks/mo; Professional from $19.99/mo for 750 tasks; Team from $69/mo for 2,000 tasks), pay-per-task overage | Free to self-host under the Sustainable Use License; some features are paid | No per-task cost; you pay for infrastructure |
| License | Proprietary SaaS | Sustainable Use License (fair-code, not OSI open source) plus an Enterprise License for `.ee` features | Internal software owned by Web Forx Technology Limited |
| Builder | Linear step editor, very approachable | Node canvas, very powerful, steeper for non-technical users | **Both:** canvas *and* Steps view on the same workflow |
| App catalog | 9,000+ apps | Hundreds of nodes plus HTTP | 33 built-in connectors tuned to our stack, **plus** any API with an OpenAPI/Swagger file (imported in the UI), 100+ notification services through Apprise, and Activepieces' MIT-licensed integrations run in a sandbox. All self-hosted, with no per-task fees. Still smaller than Zapier's catalog for niche SaaS without an OpenAPI file or an Activepieces piece |
| Polling app triggers ("new row") | Yes, core feature | Some nodes | Yes (Sheets, Drive, Gmail, Taiga, RSS); first poll never floods |
| Branching / loops / code | Paths, Filter, Code steps; task-counted | Full | Full: If/Switch/Merge/Split/Aggregate, sandboxed JS |
| Retry a failed run | Replay (plan dependent) | Retry with the original or current workflow | **Resume from the failed step**, reusing saved outputs so side effects don't repeat; or re-run from start |
| Error handling | Error notifications, paths | Error workflows, continue-on-fail, error output | Error workflows, continue, error branch, per-step retries with backoff (4xx not retried) |
| Workspaces / RBAC | Team plan and up | Projects and advanced roles are paid features | **Included:** personal isolated + shared workspaces, five roles, audit log |
| SSO | Higher plans | SAML/LDAP in paid editions | **Not yet** (roadmap OIDC); mitigate with VPN or identity-aware proxy |
| Version history | Plan dependent | Workflow history (plan/edition dependent) | Included (last 100 versions, one-click restore) |
| AI | AI steps (model-priced) | AI Agent and LangChain nodes | Chat, Extract, Classify (branch per label), tool-using Agent whose tools are your workflows; OpenAI, Anthropic, local Ollama |
| Agents operating the platform | Zapier MCP (actions) | n8n MCP (instance-level) | Built-in MCP: list/run/**build**/debug/activate workflows; every active workflow becomes an agent tool; scoped keys; stdio bridge for any client |
| Social scheduling | Via apps / separate tools | Via nodes, no calendar | Built-in **Social planner** (calendar, per-channel previews, AI drafts, retries) |
| Calling external MCP servers | Varies | MCP client node | MCP server connection + agent tools; **AWS MCP Server with SigV4** |
| SSRF protection on outbound calls | Vendor-managed | Configurable | **On by default**, checked at socket connect, redirect-aware, with an allow-list |
| Webhook verification | Per app | Header/basic auth, plus per-node handling | Built-in HMAC, GitHub, Forgejo, GitLab, Taiga, Mattermost, basic, header; idempotency |
| Scale | Vendor-managed | Queue mode with workers | Single node (~330 exec/s measured on 2 vCPU); HA/horizontal scale is roadmap (PostgreSQL + queue) |

## Honest gaps (and the plan)
1. **App breadth.** Cover the long tail with the HTTP node or MCP agents, and add first-class connectors as demand appears.
2. **SSO/OIDC.** Next priority for enterprise use.
3. **High availability.** PostgreSQL backend plus a separate worker tier.
4. **Live connector verification.** Mattermost, Taiga, Forgejo, Google Sheets/Gmail, OpenAI, Anthropic and HTTP are tested against API-faithful mocks. GitHub, GitLab, Jira, Drive, Calendar, Slack, Discord, Telegram, Mastodon, X, LinkedIn, Facebook/Instagram, SMTP, Resend, Microsoft 365 and AWS are implemented to the providers' documented APIs but **not yet exercised against live accounts**. Run each once with a real connection before relying on it.
5. **Real-time co-editing.** Concurrent edits are protected with optimistic version checks, not live cursors.
