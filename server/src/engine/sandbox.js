// Code node runtime.
// Each run is a short-lived child Node process started with:
//   --max-old-space-size  → hard heap cap enforced by V8 (a memory bomb kills only the child)
//   --permission          → Node permission model: no fs, no child_process, no workers, no addons
//   env = {}              → no secrets from the parent environment
// Inside the child the code runs in a vm context with no require/process, and a wall-clock SIGKILL timeout
// bounds async code. For hostile multi-tenant code also run ForxFlow per tenant (separate container/VM) or set
// FORXFLOW_CODE_NODE=disabled.
import { spawn } from 'node:child_process';
import { config } from '../config.js';

const RUNNER = `
const vm = require('node:vm');
let raw = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (c) => { raw += c; });
process.stdin.on('end', async () => {
  const send = (o) => { process.stdout.write(JSON.stringify(o)); process.exit(0); };
  try {
    const job = JSON.parse(raw);
    const ctx = vm.createContext(Object.create(null), { codeGeneration: { strings: false, wasm: false } });
    ctx.__raw = JSON.stringify(job.input);
    const boot = "'use strict';\\n" +
      "const __d = JSON.parse(globalThis.__raw);\\n" +
      "const items = __d.items; const $input = { all: () => items, first: () => items[0], json: (items[0] || {}).json };\\n" +
      "const $json = (items[0] || {}).json; const $vars = __d.vars; const $workflow = __d.workflow; const $execution = __d.execution;\\n" +
      "const __logs = [];\\n" +
      "const console = { log: (...a) => { if (__logs.length < 200) __logs.push(a.map(x => typeof x === 'string' ? x : JSON.stringify(x)).join(' ').slice(0, 2000)); } };\\n" +
      "console.info = console.warn = console.error = console.debug = console.log;\\n" +
      "globalThis.__run = async function () { const __result = await (async () => {\\n" + job.code + "\\n})();\\n" +
      "return JSON.stringify({ result: __result === undefined ? null : __result, logs: __logs }); };";
    new vm.Script(boot, { filename: 'code-node.js' }).runInContext(ctx, { timeout: job.timeoutMs });
    const out = await vm.runInContext('__run()', ctx, { timeout: job.timeoutMs });
    send({ ok: true, payload: out });
  } catch (e) { send({ ok: false, error: String((e && e.message) || e) }); }
});
`;

export async function runCode({ code, items, vars = {}, workflow = {}, execution = {} }) {
  if (config.codeNode === 'disabled') throw new Error('The Code node is disabled on this instance (FORXFLOW_CODE_NODE=disabled)');
  const timeoutMs = config.codeNodeTimeoutMs;
  return await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--max-old-space-size=128', '--permission', '-e', RUNNER], {
      env: {}, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true,
    });
    let out = ''; let err = ''; let done = false;
    const finish = (fn) => { if (!done) { done = true; clearTimeout(timer); fn(); } };
    const timer = setTimeout(() => { child.kill('SIGKILL'); finish(() => reject(new Error(`Code node timed out after ${timeoutMs}ms`))); }, timeoutMs + 1000);
    child.stdout.on('data', (c) => { out += c; if (out.length > 20 * 1024 * 1024) { child.kill('SIGKILL'); finish(() => reject(new Error('Code node output exceeded 20MB'))); } });
    child.stderr.on('data', (c) => { err += c; });
    child.on('error', (e) => finish(() => reject(e)));
    child.on('close', (codeNum, sig) => finish(() => {
      if (!out) {
        const oom = /heap limit|out of memory/i.test(err);
        if (codeNum === 0 && !oom) return reject(new Error('Code node finished without returning — an awaited promise never resolved (timers are not available in the sandbox)'));
        return reject(new Error(oom ? 'Code node exceeded its 128MB memory limit' : `Code node exited unexpectedly (${sig || codeNum}) ${err.split('\n').find((l) => /Error/.test(l)) || ''}`.trim()));
      }
      try {
        const m = JSON.parse(out);
        if (!m.ok) return reject(new Error(`Code node error: ${m.error}`));
        resolve(JSON.parse(m.payload));
      } catch (e) { reject(new Error(`Code node returned invalid output: ${e.message}`)); }
    }));
    child.stdin.end(JSON.stringify({ code, timeoutMs, input: { items, vars, workflow, execution } }));
  });
}
