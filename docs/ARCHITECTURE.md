# ForxFlow architecture

## Components

```mermaid
flowchart LR
  subgraph Clients
    UI[Web UI<br/>React + React Flow]
    API[Scripts / CI<br/>REST + API key]
    AG[AI agents<br/>Claude, Codex, Hermes, Muse]
    SRC[Forgejo / Mattermost / Taiga / GitHub<br/>webhooks]
  end
  subgraph ForxFlow["ForxFlow (single Node 22 process)"]
    HTTP[Express<br/>helmet, CSP, rate limits]
    AUTH[Auth + RBAC<br/>sessions, scoped API keys]
    HOOK[Webhook receiver<br/>signature verify, idempotency]
    MCP[MCP server<br/>Streamable HTTP]
    Q[Persistent queue<br/>worker pool]
    ENG[Executor<br/>DAG, retries, resume]
    EXP[Expression sandbox<br/>hardened vm per workspace]
    CODE[Code node<br/>child process + permission model]
    TRG[Triggers<br/>cron, polling]
    CON[Connectors<br/>30 apps]
    EGR[Egress guard<br/>SSRF check at connect]
  end
  DB[(SQLite WAL<br/>encrypted credentials)]
  S3[(S3 via Litestream)]
  EXT[SaaS + internal APIs]

  UI & API --> HTTP --> AUTH
  AG --> MCP --> AUTH
  SRC --> HOOK --> Q
  AUTH --> Q
  TRG --> Q --> ENG
  ENG --> EXP & CODE & CON
  CON --> EGR --> EXT
  ENG <--> DB
  AUTH <--> DB
  DB -. replicate .-> S3
```

## Execution model
- A workflow is `{ nodes, edges }`. Edges connect a node's **output handle** (`main`, `true`/`false`, `case_N`, `fallback`, `error`) to an **input handle** (`in0`, `in1`).
- Data flows as **items**: `[{ json, binary? }]`. Most actions run once per item (`perItem`); aggregate-style nodes run once for all items.
- The executor walks nodes in **topological order**. A node runs once every upstream node it can reach from the firing trigger has resolved. A node that receives zero items is **skipped**, and the skip propagates; this is how branches work. Cycles are rejected; iteration uses *Split out list*.
- Every node's status, attempts, timing and outputs are persisted to `executions.state` after it finishes. That enables:
  - **Resume from failed step**: successful nodes keep their saved outputs, so earlier side effects are not repeated.
  - **Durable Wait**: waits over 30 s park the execution (`status=waiting`, `resume_at`), and a 1 s ticker re-queues it.
  - **Crash safety**: executions running when the process died are marked failed with an explicit message so an operator can resume them. They are not blindly re-run.
- Workflow definitions are **snapshotted per execution**, so editing a workflow never changes a run in flight.

## Persistence
SQLite in WAL mode, with a single writer and many readers. Tables: users, sessions, workspaces, memberships, invites, api_keys, workflows, workflow_versions (last 100), connections (AES-256-GCM), executions (retention-pruned), webhooks, idempotency (24 h), poll_state, datastore_tables/rows, variables (encrypted), audit_log, oauth_states, settings.

## Scale envelope and roadmap
- One process sustained **~330 webhook-triggered executions/sec** (3-step workflow) on 2 vCPUs in testing. Concurrency is controlled by `FORXFLOW_WORKER_CONCURRENCY`; scale vertically first.
- **Not yet HA.** It's one instance with EC2 auto-recover and Litestream point-in-time restore (RPO ≈ 10 s, RTO minutes). The next architectural step for horizontal scale or HA is PostgreSQL plus a shared queue (e.g. Redis/BullMQ or SQS) with separate web and worker processes. The data-access layer is isolated to make that change contained.
- ECS Fargate is not recommended with SQLite (network file systems and SQLite locking don't mix). Use the EC2/VM path until the PostgreSQL backend exists.

## Adding a connector
Create (or extend) a file in `server/src/connectors/` exporting `{ id, name, category, icon, color, auth: { type, fields, test }, actions: [{ id, name, mode, fields, run(ctx) }], triggers: [...] }` and register it in `connectors/index.js`. The field schema drives the UI form, validation, MCP `describe_node_type` and the OpenAPI catalog automatically. `ctx` provides `params` (expressions already resolved), `item(s)`, `credential` (decrypted), `http.request/requestOk` (egress-guarded), `store`, `log`, `runSubworkflow`.
