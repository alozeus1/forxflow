// Quick throughput check: N webhook deliveries at concurrency C, each running a 3-step workflow.
import { startServer, client, setupAdmin, N, E, sleep } from './helpers.js';
const TOTAL = Number(process.env.TOTAL || 1000), CONC = Number(process.env.CONC || 50);
const srv = await startServer({ FORXFLOW_WEBHOOK_RATE_PER_MIN: '100000' });
const c = client(srv.base); const { team } = await setupAdmin(c);
const wf = (await c.post('/api/v1/workflows', { workspaceId: team.id, name: 'load', definition: { nodes: [N('h', 'core.webhook', {}), N('s', 'core.set', { fields: [{ name: 'n2', value: '{{ $json.body.n * 2 }}' }] }), N('f', 'core.filter', { conditions: [{ left: '{{ $json.n2 }}', op: 'gte', right: '0' }] }), N('d', 'datastore.increment', { table: 'load', key: 'hits' })], edges: [E('h', 's'), E('s', 'f'), E('f', 'd')] } })).data.workflow;
await c.post(`/api/v1/workflows/${wf.id}/activate`, { active: true });
const url = (await c.get(`/api/v1/workflows/${wf.id}`)).data.webhooks[0].production;
const lat = []; let i = 0, errors = 0; const t0 = Date.now();
await Promise.all(Array.from({ length: CONC }, async () => { while (i < TOTAL) { const n = i++; const s = Date.now(); const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ n }) }); if (r.status !== 202) errors++; await r.text(); lat.push(Date.now() - s); } }));
const accepted = Date.now() - t0;
for (;;) { const rows = (await c.get(`/api/v1/datastore/load/rows?workspaceId=${team.id}`)).data.rows; if (rows[0]?.count >= TOTAL - errors) break; if (Date.now() - t0 > 120000) break; await sleep(200); }
const done = Date.now() - t0; lat.sort((a, b) => a - b);
const ex = (await c.get(`/api/v1/executions?workspaceId=${team.id}&status=error&limit=5`)).data.executions.length;
console.log(JSON.stringify({ requests: TOTAL, concurrency: CONC, errors, ingestRps: Math.round(TOTAL / (accepted / 1000)), p50ms: lat[Math.floor(lat.length * 0.5)], p95ms: lat[Math.floor(lat.length * 0.95)], p99ms: lat[Math.floor(lat.length * 0.99)], allExecutedSec: (done / 1000).toFixed(1), executionsPerSec: Math.round(TOTAL / (done / 1000)), failedExecutions: ex, counterCorrect: (await c.get(`/api/v1/datastore/load/rows?workspaceId=${team.id}`)).data.rows[0]?.count === TOTAL }));
await srv.stop();
