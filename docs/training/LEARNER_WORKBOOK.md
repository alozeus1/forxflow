# ForxFlow Learner Workbook

**DevOps Easy Learning Institute × Web Forx Technology Limited**

This workbook mirrors the **Academy** inside ForxFlow (left menu → *Academy*). Every lab there has a **Check my work** button that looks at what you actually built, so you always know whether you got it right.

> **You do not need an IT background.** Follow the steps in order, read the "Think of it like this" box first, and ask your instructor when you're stuck — getting stuck is part of learning.

## Before you start
- A ForxFlow account (your instructor sends an invite link — open it, choose a password of 12+ characters).
- A laptop with Google Chrome or Firefox. A terminal (Mac Terminal, Windows PowerShell) for one lab — your instructor can help.
- Your **personal workspace** is your private practice area. Nothing you do there affects anyone else.

## Words you'll hear (glossary)
| Word | Meaning in plain English |
|---|---|
| Workflow | A recipe the computer follows: "when this happens, do these steps" |
| Trigger | The "when this happens" part — a button press, a message, a time of day, a new spreadsheet row |
| Step / node | One instruction in the recipe, e.g. "post a message to Mattermost" |
| Item | One piece of data moving through the recipe — one row, one email, one ticket |
| Expression | A fill-in-the-blank, written `{{ ... }}`, e.g. `{{ $json.name }}` |
| Connection | A saved, encrypted login that steps use to talk to an app |
| Webhook | A web address other apps "ring like a doorbell" to start your workflow |
| API key | A badge that lets a script or AI agent use ForxFlow on your behalf |
| MCP | A standard "plug" that lets AI agents use tools — ForxFlow is both a socket and a plug |
| Execution / run | One time a workflow ran, with all its data saved for inspection |


---

## Module 1: Foundations: what an automation is

Triggers, steps, items and expressions — using nothing but the built-in tools.

### Lab 1.1 — Run your first workflow  _(about 10 min)_

**Goal:** Open the "Hello ForxFlow" workflow and run it.

> **Think of it like this:** A workflow is like a recipe card: the trigger is "when guests arrive", each step is one instruction. Running it once shows you the dish at every stage.

**Steps**

1. Open Workflows and click "Hello ForxFlow (start here)" (it is in your personal workspace).
2. Press Run, keep the sample input, and press Run now.
3. Click each step and open its Data tab. Notice how "Clean up data" changed the email to lowercase.
4. Find the step marked "skipped" and explain to yourself why it did not run.

**Stuck?** If you cannot find the workflow, switch to your personal workspace with the switcher at the top-left.

**Done when:** the Academy shows a green tick after you press *Check my work*.

- [ ] I completed this lab
- My notes: ______________________________________________

### Lab 1.2 — Transform data with an expression  _(about 20 min)_

**Goal:** Build a new workflow with a Manual trigger and an "Edit fields" step that uses an expression, then run it successfully.

> **Think of it like this:** Expressions are fill-in-the-blanks: "Dear {{ name }}" becomes "Dear Ada" for every person in your list.

**Steps**

1. Workflows → New workflow. A Manual trigger is already there.
2. Click the trigger and set Sample input to {"name": "Ada Lovelace", "city": "lagos"}.
3. Select the trigger, then click "Edit fields" in the left panel to add it after.
4. Add a field "greeting" with value: Hello {{ $json.name }} from {{ $json.city.toUpperCase() }}
5. Save, Run, and check the Data tab shows "Hello Ada Lovelace from LAGOS".

**Stuck?** Expressions turn green when typed correctly. A red error in the Data tab names the exact expression that failed.

**Done when:** the Academy shows a green tick after you press *Check my work*.

- [ ] I completed this lab
- My notes: ______________________________________________

### Lab 1.3 — Make a decision with If / Switch  _(about 20 min)_

**Goal:** Build a workflow that sends items down different branches with an If or Switch step, and run it.

> **Think of it like this:** An If step is a traffic light: green items go one way, red items go another.

**Steps**

1. Create a workflow with Manual trigger input [{"score": 92}, {"score": 40}] (an array runs two items).
2. Add an If step: Value {{ $json.score }}, Operator >=, Compare to 50.
3. Connect an Edit fields step to the "true" port (result = pass) and another to the "false" port (result = retry).
4. Run and confirm one item went each way.

**Stuck?** Drag from the small circle labelled "true" on the If step to the next step to connect it.

**Done when:** the Academy shows a green tick after you press *Check my work*.

- [ ] I completed this lab
- My notes: ______________________________________________

---

## Module 2: Connecting real apps

Connections, secrets, webhooks and schedules — the plumbing between tools.

### Lab 2.1 — Connect an app securely  _(about 15 min)_

**Goal:** Add a connection (Mattermost bot, Taiga service account, Google, or an AI provider) and get a green "Working" status.

> **Think of it like this:** A connection is a labelled key on the office key-ring: workflows borrow it, nobody gets to copy it.

**Steps**

1. Open Connections → Add connection and choose the app your instructor gives you.
2. Paste the token or sign in. Name it clearly, e.g. "Mattermost bot (training)".
3. Press Save and test and wait for "Connected as …".

**Stuck?** Mattermost bots must be added to the channel before they can post there.

**Done when:** the Academy shows a green tick after you press *Check my work*.

- [ ] I completed this lab
- My notes: ______________________________________________

### Lab 2.2 — Connect any app with an OpenAPI file  _(about 20 min)_

**Goal:** Import an API from its OpenAPI (Swagger) document, connect it, and run one of its actions in a workflow.

> **Think of it like this:** An OpenAPI file is the menu a restaurant hands you: it lists every dish (operation), what you can ask for (inputs) and how to pay (sign-in). ForxFlow reads the menu so you can order without learning the kitchen.

**Steps**

1. Open Connections → Custom apps → Import an API.
2. Choose "From a URL" and paste the training API document your instructor gives you (for example https://petstore3.swagger.io/api/v3/openapi.json). Press Preview.
3. Check the base URL and sign-in method, untick operations you do not need, then press Import.
4. Press Connect next to the new app, fill in the key if it needs one, then Save and test.
5. Build a workflow: Manual trigger → one of the new app's "GET" actions (find it by the app name in the step library). Run it and look at the Data tab.

**Stuck?** If the preview says "private address", the API is on an internal network — ask an admin to add it to FORXFLOW_EGRESS_ALLOW_HOSTS.

**Done when:** the Academy shows a green tick after you press *Check my work*.

- [ ] I completed this lab
- My notes: ______________________________________________

### Lab 2.3 — Run a safe test email campaign  _(about 30 min)_

**Goal:** Create a product, import three test contacts with a consent reason, build a two-email sequence, send it in test mode and read the results.

> **Think of it like this:** A campaign is a polite series of letters to people who agreed to hear from you. ForxFlow is the postman who keeps a list of who said "no more letters", never knocks on their door again, and notes which letter made someone walk into the shop.

**Steps**

1. Open Campaigns → Add product. Name it "Training brand" and give it any https:// website.
2. In Sender & rules choose the training email connection, fill From, Postal address and set Test mode to your own email. Save.
3. Contacts → Import CSV: paste three classmates' emails with an "email,first_name" header, choose "They opted in" and write where the list came from.
4. Sequences → New sequence → Lead follow-up. Personalise email 1 with {{ first_name | there }} and replace every [Write: …] in all three emails. Save, then press "Send a test" — check your inbox.
5. Press Activate. An admin presses Send now (or wait for sending hours). Then open the product's Results tab.

**Stuck?** If Activate says the product is not ready, the message lists exactly what is missing (sender, From address or postal address).

**Done when:** the Academy shows a green tick after you press *Check my work*.

- [ ] I completed this lab
- My notes: ______________________________________________

### Lab 2.4 — Store a secret in a variable  _(about 10 min)_

**Goal:** Create a workspace variable marked Secret, e.g. FORGEJO_WEBHOOK_SECRET.

> **Think of it like this:** Never write a password on the whiteboard. Variables let workflows use a secret by name — {{ $vars.FORGEJO_WEBHOOK_SECRET }} — without showing it.

**Steps**

1. Open Variables & data.
2. Name: TRAINING_SECRET, Value: any long random text, tick Secret, Save variable.
3. Notice the value now shows as "hidden".

**Stuck?** Names are UPPER_CASE with underscores.

**Done when:** the Academy shows a green tick after you press *Check my work*.

- [ ] I completed this lab
- My notes: ______________________________________________

### Lab 2.5 — Receive a webhook  _(about 25 min)_

**Goal:** Build a Webhook-triggered workflow, activate it, and trigger it with a real HTTP request.

> **Think of it like this:** A webhook is a doorbell: another app presses it when something happens, and your workflow answers the door.

**Steps**

1. New workflow → delete the Manual trigger → add Webhook from the Core group.
2. Set "Respond" to "When the workflow finishes". Add an Edit fields step that sets reply = Got {{ $json.body.message }}.
3. Save, then turn Active on. Copy the Production URL from the trigger panel.
4. In a terminal: curl -X POST <URL> -H "Content-Type: application/json" -d '{"message":"hi"}'
5. You should get {"reply": "Got hi"} back, and a Webhook run under Executions.

**Stuck?** On Windows without curl, use Postman, or ask your instructor to send the request for you.

**Done when:** the Academy shows a green tick after you press *Check my work*.

- [ ] I completed this lab
- My notes: ______________________________________________

### Lab 2.6 — Run something on a schedule  _(about 15 min)_

**Goal:** Activate a workflow with a Schedule trigger.

> **Think of it like this:** A schedule is an alarm clock for your automation — "every weekday at 9am, post the stand-up reminder".

**Steps**

1. Install the template "Friday timesheet reminder" (Templates).
2. Change the Mattermost channel to your training channel and pick a connection.
3. Change the cron to run every minute for the class (* * * * *), turn Active on, and watch Executions.
4. Set it back to 0 15 * * 5 afterwards!

**Stuck?** Cron reads "minute hour day month weekday". crontab.guru explains any expression.

**Done when:** the Academy shows a green tick after you press *Check my work*.

- [ ] I completed this lab
- My notes: ______________________________________________

---

## Module 3: Reliability: when things go wrong

Retries, error branches, error workflows and safe re-runs.

### Lab 3.1 — Add retries and an error branch  _(about 20 min)_

**Goal:** On any workflow, give a step Retries > 0, or route its failures to an "on error" branch.

> **Think of it like this:** Networks hiccup. A retry is ringing back when the line is busy; an error branch is the plan B.

**Steps**

1. Open a workflow with an HTTP Request or app step.
2. Reliability tab → Retries 3.
3. Optionally set "If this step fails" to "Route to an on error branch" and connect a step to the red "on error" port.
4. Save.

**Stuck?** Bad requests (4xx) are not retried — retrying a wrong password never helps.

**Done when:** the Academy shows a green tick after you press *Check my work*.

- [ ] I completed this lab
- My notes: ______________________________________________

### Lab 3.2 — Get alerted when a workflow fails  _(about 15 min)_

**Goal:** Set an Error workflow on one of your workflows.

> **Think of it like this:** A smoke alarm: you do not watch the kitchen all day — it tells you when something burns.

**Steps**

1. Install the template "Workflow failure alerts" and pick your Mattermost connection.
2. Open another workflow → ⋯ → Workflow settings → Error workflow → choose the alerts workflow → Apply → Save.

**Stuck?** The error workflow needs an "Error trigger" as its first step — the template has it.

**Done when:** the Academy shows a green tick after you press *Check my work*.

- [ ] I completed this lab
- My notes: ______________________________________________

### Lab 3.3 — Retry a failed run from the failed step  _(about 15 min)_

**Goal:** Open a failed execution and use "Retry from failed step" (or "Run again from start").

> **Think of it like this:** Like resuming a download instead of starting again — steps that already succeeded (messages already sent) are not repeated.

**Steps**

1. Break an expression on purpose (e.g. {{ $json.missing.field }}) and Run — it fails.
2. Fix the expression and Save.
3. Executions → open the failed run → Retry from failed step.

**Stuck?** Resume uses the workflow version from the original run. Use "Run again from start" to pick up your fix.

**Done when:** the Academy shows a green tick after you press *Check my work*.

- [ ] I completed this lab
- My notes: ______________________________________________

---

## Module 4: AI and agents

AI steps, API keys, and letting Claude, Codex or the AWS MCP Server work with ForxFlow.

### Lab 4.1 — Use an AI step  _(about 20 min)_

**Goal:** Run a workflow containing an AI step (Ask AI, Extract, Classify or Agent).

> **Think of it like this:** An AI step is a smart intern inside your pipeline: it reads messy text and returns tidy answers.

**Steps**

1. Make sure your workspace has an OpenAI, Anthropic or Ollama connection.
2. Create a Manual workflow with input {"text": "Hi, my invoice INV-204 for $1,200 is wrong. — Musa"}.
3. Add AI → Extract structured data with fields invoiceNumber, amount (number), customerName.
4. Run and check the Data tab.

**Stuck?** Use a low temperature (0) for extraction so results are consistent.

**Done when:** the Academy shows a green tick after you press *Check my work*.

- [ ] I completed this lab
- My notes: ______________________________________________

### Lab 4.2 — Create an API key  _(about 10 min)_

**Goal:** Create an API key under Developer & API.

> **Think of it like this:** An API key is a staff badge for scripts and agents — scoped to one workspace and limited to the doors you allow.

**Steps**

1. Developer & API → Create API key → Purpose "AI agent (MCP)" → 90 days.
2. Copy the key once and store it in your password manager.

**Stuck?** Lost it? Revoke and create another — keys are never shown twice.

**Done when:** the Academy shows a green tick after you press *Check my work*.

- [ ] I completed this lab
- My notes: ______________________________________________

### Lab 4.3 — Let an AI agent use ForxFlow (MCP)  _(about 30 min)_

**Goal:** Connect Claude Code (or another MCP client) to ForxFlow and have it run or create a workflow.

> **Think of it like this:** MCP is a universal power socket: any AI agent with the right plug can use ForxFlow's tools.

**Steps**

1. Follow Developer & API → Connect AI agents (MCP) for your client.
2. Ask the agent: "List my ForxFlow workflows", then "Run Hello ForxFlow with name Grace".
3. Check Executions — the run shows "AI agent (MCP)".

**Stuck?** No agent installed? Your instructor can demo, or run the curl example on the REST tab.

**Done when:** the Academy shows a green tick after you press *Check my work*.

- [ ] I completed this lab
- My notes: ______________________________________________

### Lab 4.4 — Connect an external MCP server (AWS MCP)  _(about 30 min)_

**Goal:** Add an "MCP server" connection (e.g. the AWS MCP Server) that tests green, and call one of its tools.

> **Think of it like this:** Now ForxFlow plugs into other agents' sockets — e.g. the AWS MCP Server can search AWS documentation or run AWS API calls for you.

**Steps**

1. Connections → Add connection → MCP server.
2. URL https://aws-mcp.us-east-1.api.aws/mcp, Authentication: AWS SigV4, credentials: IAM role (on EC2) or training access keys from your instructor.
3. Save and test — you should see the number of tools.
4. Workflow: Manual → MCP server → Call tool, e.g. a documentation search tool with {"search_phrase": "S3 bucket versioning"} (use List tools first to see exact names).

**Stuck?** Training keys must be read-only. Never use admin keys in class.

**Done when:** the Academy shows a green tick after you press *Check my work*.

- [ ] I completed this lab
- My notes: ______________________________________________

---

## Module 5: Social media and teamwork

Plan posts on the calendar and ship your work to the team workspace.

### Lab 5.1 — Schedule a social post  _(about 20 min)_

**Goal:** Use the Social planner to schedule (or draft) a post for a connected channel.

> **Think of it like this:** The planner is a content calendar that posts for you — write on Monday, publish on Thursday at 10am.

**Steps**

1. Social planner → Add channel (your instructor provides a Mattermost or Telegram training channel).
2. Click a day on the calendar, write the post, pick the channel, choose a time, press Schedule.
3. Open the post again to see its status change to Published at the chosen time.

**Stuck?** Watch the character counter — X allows 280 characters, LinkedIn 3,000.

**Done when:** the Academy shows a green tick after you press *Check my work*.

- [ ] I completed this lab
- My notes: ______________________________________________

### Lab 5.2 — Ship a workflow to the shared workspace  _(about 15 min)_

**Goal:** Copy one of your personal workflows into a shared workspace.

> **Think of it like this:** Your personal workspace is your workbench; the shared workspace is the shop floor where the team relies on it.

**Steps**

1. Open your best workflow → ⋯ → Duplicate / copy to workspace → choose the team workspace.
2. In the copy, pick the team's connections (they are not copied for safety).
3. Ask a teammate (operator role) to run it.

**Stuck?** Need editor rights in the team workspace — ask your instructor.

**Done when:** the Academy shows a green tick after you press *Check my work*.

- [ ] I completed this lab
- My notes: ______________________________________________

---

## Check your understanding (answers in the Instructor Manual)
1. A workflow received 5 rows from Google Sheets. How many times will a "Post message" step run by default?
2. Why do we store secrets in **Variables** instead of typing them into steps?
3. Your webhook returns **401**. What is the most likely cause?
4. What is the difference between **Retry from failed step** and **Run again from start**?
5. Your Schedule trigger is set to `* * * * *`. How often will it run, and why is that risky in a team chat channel?
6. Name one reason to use a local **Ollama** model instead of a hosted AI model.
7. What does the **operator** role allow that **viewer** doesn't?
8. An AI agent has an API key with only `workflows:read` and `mcp`. Can it create a workflow? Why?

## Capstone project
Build, in your personal workspace, a workflow that:
1. starts from a **Webhook** (or a Mattermost slash command),
2. uses an **AI** step to classify or summarise the incoming text,
3. branches with **Switch** (or the Classify step's branches),
4. posts to a training **Mattermost** channel *or* saves a **Social planner** draft,
5. has **retries** on external steps and an **Error workflow**,
6. is then **copied to the cohort's shared workspace** and run by a teammate with the operator role.

Present it to the class in 5 minutes: the problem, the workflow, one execution's data, and what you'd improve.
