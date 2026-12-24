# ForxFlow runbook

## Choose a deployment path

| Path | Use when | Files |
|---|---|---|
| **A. Docker Compose on any VM** | Fastest; Hetzner/DigitalOcean/Lightsail/on-prem; includes HTTPS | `deploy/docker-compose.yml`, `deploy/Caddyfile` |
| **B. Bare VM with systemd** | No Docker allowed | `deploy/install-vm.sh`, `deploy/systemd/forxflow.service` |
| **C. AWS (Terraform)** | Production on AWS: private EC2, ALB+ACM+WAF, KMS, Secrets Manager, ECR, alarms, Litestream→S3 | `deploy/terraform/` |

Sizing: 2 vCPU / 4 GB RAM handles hundreds of executions per second. Use 50 GB of data disk (gp3). Open only 80/443 inbound (or nothing, behind a VPN).

### A. Docker Compose
```bash
git clone <your-forgejo>/webforx/forxflow.git && cd forxflow
cp .env.example .env
docker run --rm $(docker build -q .) node server/src/cli.js generate-key   # paste into FORXFLOW_ENCRYPTION_KEYS
vi .env                       # FORXFLOW_PUBLIC_URL, FORXFLOW_DOMAIN, ACME_EMAIL, egress allow-list
# DNS: point FORXFLOW_DOMAIN (A record) at the VM before starting so Caddy can obtain the certificate
docker compose -f deploy/docker-compose.yml --env-file .env up -d --build
docker compose -f deploy/docker-compose.yml --env-file .env --profile backup up -d   # optional S3 backups
```
Open `https://<domain>` and create the admin account. **Do this immediately after the first start**: the first visitor becomes the admin.

### B. Bare VM
```bash
sudo DOMAIN=flow.webforxtech.com EMAIL=admin@webforxtech.com ./deploy/install-vm.sh
sudo cat /etc/forxflow/forxflow.env   # copy FORXFLOW_ENCRYPTION_KEYS to your password manager
```

### C. AWS with Terraform
Prerequisites: an existing VPC with a private subnet (NAT or VPC endpoints for ECR, SSM, Secrets Manager, Logs and S3), two public subnets, and a Route 53 hosted zone.
```bash
cd deploy/terraform
cp example.tfvars prod.tfvars && vi prod.tfvars
terraform init && terraform plan -var-file=prod.tfvars -out plan && terraform apply plan
# Push the first image (the instance waits and retries until it exists):
REPO=$(terraform output -raw ecr_repository_url)
aws ecr get-login-password | docker login --username AWS --password-stdin ${REPO%%/*}
docker build -t $REPO:1.0.0 ../.. && docker push $REPO:1.0.0
aws ssm start-session --target $(terraform output -raw instance_id)   # shell access without SSH
```
Then confirm the SNS alarm subscription email. Set the GitHub/Forgejo CI variables `AWS_DEPLOY_ROLE_ARN` (set `github_repo` in tfvars to create it), `AWS_REGION`, `ECR_REPOSITORY_URL` and `FORXFLOW_INSTANCE_ID`, and add required reviewers on the `production` environment.

> The Terraform was written for AWS provider v5/v6 and parse-checked, but **not applied** from the build sandbox. CI runs `terraform fmt -check`, `validate` and Checkov. Run `plan` in a non-production account first and review it.

## Day-2 operations

| Task | Command |
|---|---|
| Health | `curl -fsS https://<domain>/healthz` (liveness) · `/readyz` (DB + queue) |
| Logs | `docker compose logs -f forxflow` · `journalctl -u forxflow -f` · CloudWatch `/forxflow/prod/app` |
| Metrics | `curl -H "Authorization: Bearer $FORXFLOW_METRICS_TOKEN" http://127.0.0.1:5680/metrics` (Prometheus format: executions by status/mode, durations, queue depth, webhook rejects, HTTP codes) |
| Stats | `node server/src/cli.js stats` (in a container: `docker exec forxflow node server/src/cli.js stats`) |
| Reset a password | `docker exec forxflow node server/src/cli.js reset-password user@webforxtech.com` |
| Create an extra admin | `docker exec forxflow node server/src/cli.js create-admin ops@webforxtech.com "Ops Admin"` |

### Upgrade
1. `docker exec forxflow node server/src/cli.js backup /data/pre-upgrade.db`
2. Pull or build the new image, then `docker compose up -d` (path A), re-run `install-vm.sh` (path B), or merge to `main` (path C: CI scans, pushes and deploys via SSM with automatic rollback if `/readyz` fails).
3. Migrations run automatically at start and are forward-only. To roll back the code, use the previous image **and** restore the pre-upgrade backup if the schema version changed.

Shutdown is graceful: SIGTERM stops triggers, then waits up to 25 s for running executions.

### Backup and restore
- **Continuous:** Litestream replicates WAL changes to S3 every 10 s and keeps 30 days.
- **Point-in-time snapshot:** `cli.js backup <file>` is a consistent online SQLite backup, safe while running.
- **Restore** (ForxFlow stopped):
  ```bash
  docker compose stop forxflow
  docker run --rm -v forxflow_forxflow-data:/data litestream/litestream:0.3.13 restore -o /data/forxflow.db s3://BUCKET/forxflow
  docker compose start forxflow
  ```
  You also need the **same encryption key**, or connections won't decrypt. Test a restore every quarter.

### Rotate the encryption key
1. `cli.js generate-key` gives `k2:...`
2. Set `FORXFLOW_ENCRYPTION_KEYS=k2:NEW,k1:OLD` (new key first) and restart.
3. `cli.js rotate-keys` re-encrypts everything with k2.
4. Remove `k1` and restart. In AWS, update the Secrets Manager value in steps 2 and 4.

### Retention
`FORXFLOW_EXECUTION_RETENTION_DAYS` (default 30) prunes finished executions hourly. Version history keeps the last 100 versions per workflow.

## Incidents

| Alert / symptom | Diagnose | Act |
|---|---|---|
| Target unhealthy / `/readyz` 503 | Logs for `db` errors; disk full (`df -h /var/lib/forxflow`) | Free disk / grow EBS; restart; restore from Litestream if corrupt |
| Spike in failed executions | *Executions → Failed*, group by workflow; error message on the failed step | Fix the connection or upstream API; then **Retry from failed step** in bulk via API (`POST /executions/:id/retry`) |
| "Cannot send" banner or Mattermost alert | The reason in the banner; *Connections → Test* on the sending connection | Fix the service, login or From address. ForxFlow retries within 5 minutes, or press Save on *Sender & rules* to retry sooner |
| "Replies are not being checked" banner | The reason in the banner; *Connections → Test* on the Google connection. "No longer accepts the sign-in" means the Google sign-in ended | Press *Connect with Google* again, then **Check now** on *Sender & rules*. Replies that arrived meanwhile are found then |
| Queue growing (`forxflow_queue_queued`) | Long-running steps or a hot webhook | Raise `FORXFLOW_WORKER_CONCURRENCY`, add a webhook rate limit, or deactivate the noisy workflow |
| Suspected leaked API key | Developer → API keys → last used / use count; audit log `via=api_key` | Revoke the key, review the audit log, rotate affected app tokens |
| Suspected leaked encryption key or DB | — | Rotate the encryption key **and every third-party token** stored in connections; review the audit log |
| Webhook 401s after a provider change | Audit `webhook rejected` log lines | Re-sync the shared secret on both sides |

## Monitoring wiring
- **Prometheus:** scrape `/metrics` with the bearer token from inside the network. Suggested alerts: `increase(forxflow_executions_total{status="error"}[15m]) > 10`, `forxflow_queue_queued > 100`, `rate(forxflow_webhook_rejected_total[5m]) > 1`.
- **Mattermost:** the *Workflow failure alerts* template, set as the error workflow on production workflows.
