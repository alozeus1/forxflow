# ForxFlow Instructor Manual

**For DevOps Easy Learning Institute instructors and Web Forx Technology Limited internship mentors**

This manual helps you teach ForxFlow to learners who have **little or no IT background**. It pairs with:
- **Academy** inside ForxFlow (menu → *Academy*): 18 hands-on labs that check themselves. Turn on **Show teacher notes** to see the notes from this manual next to each lab.
- **Learner Workbook** (`LEARNER_WORKBOOK.md`): the printable version of the same labs, with a glossary, a quiz and the capstone.
- **Walkthrough video** (`forxflow-walkthrough.mp4`, 3 minutes, 1080p): a narrated tour to play in session 1 or send before class. Pause at each chapter and let learners repeat the step in their own workspace.

| Time | Chapter | Pair with lab |
|---|---|---|
| 0:00 | Introduction | — |
| 0:13 | Home and workspaces | first-run |
| 0:25 | Start from a template | first-run |
| 0:34 | Run on the canvas, read the Data tab | expressions |
| 0:50 | Connect an app (Mattermost) | connection |
| 1:11 | Forgejo webhook trigger | webhook |
| 1:22 | Steps view (plain-language mode) | branching |
| 1:33 | AWS MCP Server connection (SigV4 + IAM role) | aws-mcp |
| 1:47 | AI agent with AWS tools | agent-mcp |
| 1:57 | Connect Claude Code, Codex, Hermes, Muse | api-key, agent-mcp |
| 2:12 | Social planner calendar and composer | social |
| 2:31 | Failed run: fix, then retry | resume |
| 2:42 | Academy and teacher notes | — |

To regenerate the video after UI changes (everything runs locally; narration uses Piper TTS, nothing leaves the machine): `node e2e/video-shots.mjs /tmp/shots` then `python3 scripts/render-walkthrough.py /tmp/shots /tmp/work docs/training/forxflow-walkthrough.mp4`. Narration text lives in `scripts/render-walkthrough.py`.

---

## 1. Course at a glance

| Session | Length | Academy module | Learners leave able to… |
|---|---|---|---|
| 1. What automation is | 90 min | Module 1 — Foundations | Explain trigger / step / item; run and read a workflow; write an expression; branch with If |
| 2. Connecting real apps | 120 min | Module 2 — Connecting real apps | Create connections and secret variables; receive a webhook; run a schedule |
| 3. When things go wrong | 90 min | Module 3 — Reliability | Add retries and error branches; set an error workflow; resume a failed run |
| 4. AI and agents | 120 min | Module 4 — AI and agents | Use AI steps; create a scoped API key; connect Claude/Codex via MCP; call the AWS MCP Server |
| 5. Social media & teamwork + capstone | 150 min | Module 5 + capstone | Schedule posts in the planner; promote work to a shared workspace; present a capstone |

Total: about 9.5 contact hours. It splits well across one week of evenings or two Saturday intensives.

**Assessment:** Academy completion (60%), quiz (10%), capstone (30%). The rubric is in section 7.

---

## 2. Before the cohort starts (instructor checklist)

1. **Instance.** Use a dedicated *training* ForxFlow instance, never production. Path A in `docs/RUNBOOK.md` works on a small VM. Use HTTPS, so webhooks from Mattermost work.
2. **Cohort workspace.** Create a shared workspace named, for example, *DEL Cohort 4 — training*. Invite each learner as **editor** (Settings → Members → Add someone). They get an invite link valid for 7 days. You need **admin** in that workspace to see **Academy → Cohort progress**.
3. **Training connections** in the cohort workspace:
   - Mattermost: a `#forxflow-training` channel plus a **training bot** token. Add the bot to the channel.
   - AI: an **Ollama** connection (free, local) or an OpenAI/Anthropic key with a spending limit.
   - AWS MCP (module 4): an IAM role or user with **read-only** permissions. The labs only need the documentation tools. If you use keys, create them with a short expiry and delete them after the cohort.
4. **Safe defaults:** set `FORXFLOW_CODE_NODE=disabled` if learners are not yet trusted with code, and keep `FORXFLOW_EGRESS_ALLOW_PRIVATE=false`.
5. **Social planner:** connect only the training Mattermost or Telegram channel. **Never connect real company social accounts to a training instance.**
6. Print or share the Learner Workbook. Play the walkthrough video once yourself.

---

## 3. Teaching approach

- **Concrete before abstract.** Run the finished *Hello ForxFlow* workflow *before* explaining terms. Learners understand "item" after they have seen two items take different branches.
- **One analogy per concept**, used consistently. These are the ones built into the Academy:

| Concept | Analogy |
|---|---|
| Workflow | A recipe card |
| Trigger | "When guests arrive…" |
| Item | One plate going down the kitchen line |
| Expression | Fill-in-the-blank on a form letter |
| If / Switch | Traffic light / railway points |
| Connection | A labelled key on the office key-ring: borrowed, never copied |
| Variable (secret) | A password in a sealed envelope, referenced by its label |
| Webhook | A doorbell other apps press |
| Schedule | An alarm clock |
| Retry | Ringing back when the line is busy |
| Error workflow | A smoke alarm |
| Resume from failed step | Resuming a download instead of restarting it |
| API key | A staff badge with door permissions |
| MCP | A universal power socket and plug for AI agents |
| Social planner | A content calendar that posts for you |
| Personal vs shared workspace | Your workbench vs the shop floor |

- **Predict, then run.** Before each Run, ask *"How many items will reach this step?"* Prediction errors are where learning happens.
- **Normalise errors.** Break something on purpose in every session. The red failed step and its Data tab are the best teacher in the product.
- **Pair learners** for webhooks and MCP. One sends while the other watches Executions.

---

## 4. Session plans

### Session 1 — What automation is (90 min)
| Time | Activity |
|---|---|
| 0–10 | Play the walkthrough video (first 2 minutes). Ask what repetitive task learners would automate at work. |
| 10–20 | Live demo: open *Hello ForxFlow*, press Run, click each step's **Data** tab. Introduce trigger, step, item. |
| 20–35 | **Lab 1.1** Run your first workflow. Learners press *Check my work*. |
| 35–60 | **Lab 1.2** Expressions. Common error: wrong capitalisation (`$json.Name`). Show how the Data tab names the failing expression. |
| 60–85 | **Lab 1.3** Branching. Use the traffic-light drawing. Ask learners to predict branch counts. |
| 85–90 | Exit ticket: "In one sentence, what is an item?" |

**Demo script:** *"This green box is the trigger — it's how the recipe starts. Each box after it is one instruction. I'll press Run… see the small '1 item' badges? One record flowed through. This grey 'skipped' box didn't run. Why not? Because the score was 92, so the traffic light sent it down the 'true' road."*

### Session 2 — Connecting real apps (140 min)
| Time | Activity |
|---|---|
| 0–15 | Key-ring analogy. Show that secrets are masked forever, even for admins. |
| 15–35 | **Lab 2.1** Connection (training Mattermost bot). |
| 35–55 | **Lab 2.2** Connect any app with an OpenAPI file. Use the restaurant-menu analogy: the OpenAPI file lists the dishes (operations), what you can order (inputs) and how to pay (sign-in). Use a public read-only API such as the Swagger Petstore. |
| 55–65 | **Lab 2.3** Secret variable. |
| 65–110 | **Lab 2.4** Webhook in pairs. Then switch verification to *Shared secret header* and show the 401. Connect this to how Forgejo and GitHub webhooks are secured. |
| 110–130 | **Lab 2.5** Schedule (every minute), then **turn it off together**. |
| 130–140 | Recap with the Academy progress bars on the projector (Cohort progress tab). |

> **Teacher note — where custom apps come from.** Three routes, all free and self-hosted: (1) *Import an API* for anything with an OpenAPI/Swagger file; (2) *Activepieces* integrations, which an admin turns on (MIT-licensed, run in a locked-down sandbox); (3) *Apprise* for 100+ notification services through one connection. Learners only need route 1; mention 2 and 3 so they know what to ask for.

### Session 3 — When things go wrong (90 min)
Demo a failing HTTP step, then cover retries (4xx vs 5xx), the error branch and the error workflow (smoke alarm). **Lab 3.1–3.3.** Discussion: *"Why is sending an email twice worse than sending it late?"* (idempotency).

### Session 4 — AI and agents (120 min)
| Time | Activity |
|---|---|
| 0–15 | Privacy talk: what leaves the network with hosted models; why Ollama exists. |
| 15–40 | **Lab 4.1** AI Extract on an invoice email (temperature 0). |
| 40–50 | **Lab 4.2** API key. Relate scopes to AWS IAM least privilege. |
| 50–85 | **Lab 4.3** Claude Code (or another client) via MCP. Instructor demo if learners don't have a client. Show the audit log `via=mcp`. |
| 85–120 | **Lab 4.4** AWS MCP Server connection plus `aws___search_documentation`. Then install the *AWS cloud assistant* template and ask it a question. Show CloudTrail or IAM if time allows. |

AWS MCP notes for the instructor:
- Endpoint: `https://aws-mcp.us-east-1.api.aws/mcp` (also `eu-central-1`). Authentication: **AWS SigV4**. The SigV4 service name field defaults to `aws-mcp`; confirm it against AWS's current documentation.
- Tool names seen on the AWS MCP Server include `aws___search_documentation` (argument `search_phrase`) and `aws___run_script` (runs Python with AWS API access). **Keep `aws___run_script` out of learner agents** unless the role is strictly read-only.
- "Default AWS Region for operations" sends `AWS_REGION` in the MCP `_meta`, the same as `mcp-proxy-for-aws --metadata`.

### Session 5 — Social media, email campaigns, teamwork and capstone (180 min)
**Lab 5.1** Schedule a post to the training channel for 5 minutes ahead, then watch it flip to *Published*. Use **Write with AI**.

**Lab 5.2 — Run a safe test email campaign (30 min).** Analogy: a campaign is a polite series of letters to people who agreed to hear from you. ForxFlow is the postman who:
- keeps the "no more letters" list;
- never knocks on those doors again;
- notes which letter made someone walk into the shop.

Before class, create a training product with **Test mode** set to your own address, so nothing reaches real people. Walk through:
1. The four consent reasons. *Unknown* is never emailed.
2. Import three classmates.
3. The Lead follow-up starter. Fill in every `[Write: …]`; press Activate with one left to show that ForxFlow refuses.
4. **Send a test.**
5. Activate, then **Send now**.
6. Open the Results tab.

Discussion: why does Gmail care if 3 in 1,000 people press "Report spam"? Point to the do-not-email list and the automatic unsubscribe link.

**Lab 5.3** Copy a workflow to the cohort workspace; a teammate runs it as operator.

Capstone build time is 60 minutes, then 5-minute presentations.

---

## 5. Answer key (workbook quiz)
1. **5 times.** Most steps run once per item.
2. Variables are encrypted and write-only. A secret typed into a step would show up in exports, screenshots and version history.
3. The signature or secret doesn't match. Compare the provider's secret with the variable, and check for stray whitespace.
4. **Resume** reuses saved outputs of steps that succeeded, so earlier side effects aren't repeated, and it uses the original workflow version. **From start** re-runs everything with the same input.
5. Every minute: about 1,440 times a day. In chat that floods the channel and burns API quota.
6. Data never leaves your network (privacy and compliance), and there is no per-token cost.
7. Operators can **run** workflows and **retry** executions. Viewers can only look.
8. **No.** Creating requires the `workflows:write` scope, and a key never exceeds its scopes or its owner's role.

---

## 6. Common learner problems

| Symptom | Likely cause | Coach them to… |
|---|---|---|
| Can't find *Hello ForxFlow* | They're in the shared workspace | Use the workspace switcher (top-left) |
| Expression error | Typo or capitalisation; missing `$json.` | Read the error in the Data tab; it quotes the expression |
| "needs a … connection" | No connection selected on the step | Setup tab → Connection |
| Webhook 404 "not active" | Workflow not active | Toggle Active (top bar) |
| Webhook 401 | Secret mismatch | Re-copy the secret into the variable |
| Mattermost 403 | Bot not in the channel | Add the bot to the channel |
| Schedule didn't run | Workflow inactive or cron typo | Check Active; paste the cron into crontab.guru |
| `Blocked request to private address` | Calling an internal host | That's SSRF protection working; ask the admin to allow-list it |
| Lab won't tick | Built in the wrong place, or never ran it | Read the lab's "Done when" and run the workflow once successfully |

---

## 7. Capstone rubric (30 points)

| Criterion | 0 | 3 | 5 |
|---|---|---|---|
| Solves a real, clearly explained problem | Unclear | Plausible | Specific to a team or process |
| Trigger + branching + AI step work | Missing pieces | Works with help | Works independently |
| Reliability (retries, error workflow, secrets in variables) | None | Some | All three |
| Data inspection: can explain one execution step by step | Cannot | Partly | Clearly |
| Promotion to shared workspace; teammate ran it | No | Copied | Copied and run by an operator |
| Presentation (5 min, clear, honest about limitations) | Weak | OK | Strong |

**Badge:** learners with all 18 labs complete, a passed quiz (6/8+) and 20+ capstone points receive the *ForxFlow Automation Practitioner* certificate from DevOps Easy Learning Institute.

---

## 8. After the course
- Export the Cohort progress table (screenshot, or the `/api/v1/academy/cohort` endpoint) for records.
- Revoke training API keys and AWS keys; deactivate scheduled training workflows.
- Collect feedback: which lab took longest? Where did the analogies fail? Update this manual and the Academy text in `server/src/academy.js`, then run `node scripts/gen-workbook.mjs` to regenerate the workbook.
