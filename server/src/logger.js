// Structured JSON logger (one line per event) — ships cleanly to CloudWatch / Loki / ELK.
import { config } from './config.js';

const LEVELS = { debug: 10, info: 20, warn: 30, error: 40 };
const threshold = () => LEVELS[config.logLevel] ?? 20;
const REDACT = /(password|secret|token|authorization|api[_-]?key|private[_-]?key|cookie)/i;

function redact(obj, depth = 0) {
  if (obj === null || typeof obj !== 'object' || depth > 4) return obj;
  if (obj instanceof Error) return { message: obj.message, stack: obj.stack, code: obj.code };
  const out = Array.isArray(obj) ? [] : {};
  for (const [k, v] of Object.entries(obj)) out[k] = REDACT.test(k) ? '[REDACTED]' : redact(v, depth + 1);
  return out;
}

function write(level, msg, meta) {
  if (LEVELS[level] < threshold()) return;
  const line = { ts: new Date().toISOString(), level, msg, ...(meta ? redact(meta) : {}) };
  const s = JSON.stringify(line);
  if (level === 'error' || level === 'warn') process.stderr.write(s + '\n');
  else process.stdout.write(s + '\n');
}

export const log = {
  debug: (m, meta) => write('debug', m, meta),
  info: (m, meta) => write('info', m, meta),
  warn: (m, meta) => write('warn', m, meta),
  error: (m, meta) => write('error', m, meta),
};
