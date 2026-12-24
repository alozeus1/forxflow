// Cryptographic helpers: credential encryption (AES-256-GCM with key IDs for rotation),
// password hashing (scrypt), token generation and HMAC verification.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { config, ensureDataDir } from './config.js';
import { log } from './logger.js';

let keyring = null; // { primaryId, keys: Map<id, Buffer> }

function parseKey(raw) {
  const s = raw.trim();
  const buf = /^[0-9a-f]{64}$/i.test(s) ? Buffer.from(s, 'hex') : Buffer.from(s, 'base64');
  if (buf.length !== 32) throw new Error('Encryption key must decode to exactly 32 bytes');
  return buf;
}

export function loadKeyring() {
  if (keyring) return keyring;
  let spec = config.encryptionKeys;
  if (!spec) {
    // Dev / first-run convenience: generate and persist a key with 0600 perms. Production should inject
    // FORXFLOW_ENCRYPTION_KEYS from Secrets Manager so the key never lives next to the database.
    ensureDataDir();
    const p = path.join(config.dataDir, '.encryption-key');
    if (!fs.existsSync(p)) {
      fs.writeFileSync(p, `k1:${crypto.randomBytes(32).toString('base64')}`, { mode: 0o600 });
      log.warn('No FORXFLOW_ENCRYPTION_KEYS set — generated a local key file. Move it to a secrets manager for production.', { path: p });
    }
    spec = fs.readFileSync(p, 'utf8');
  }
  const keys = new Map();
  let primaryId = null;
  for (const part of spec.split(',').map((x) => x.trim()).filter(Boolean)) {
    const idx = part.indexOf(':');
    const [id, k] = idx > 0 && idx < 20 ? [part.slice(0, idx), part.slice(idx + 1)] : ['k1', part];
    keys.set(id, parseKey(k));
    if (!primaryId) primaryId = id;
  }
  if (!primaryId) throw new Error('No encryption key configured');
  keyring = { primaryId, keys };
  return keyring;
}

export function resetKeyringForTests() { keyring = null; }

export function encrypt(plain) {
  const { primaryId, keys } = loadKeyring();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', keys.get(primaryId), iv);
  const ct = Buffer.concat([cipher.update(Buffer.from(plain, 'utf8')), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1:${primaryId}:${iv.toString('base64')}:${tag.toString('base64')}:${ct.toString('base64')}`;
}

export function decrypt(blob) {
  const [v, id, iv, tag, ct] = String(blob).split(':');
  if (v !== 'v1') throw new Error('Unknown ciphertext version');
  const key = loadKeyring().keys.get(id);
  if (!key) throw new Error(`Encryption key "${id}" not available — cannot decrypt`);
  const d = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64'));
  d.setAuthTag(Buffer.from(tag, 'base64'));
  return Buffer.concat([d.update(Buffer.from(ct, 'base64')), d.final()]).toString('utf8');
}

export const encryptJson = (o) => encrypt(JSON.stringify(o ?? {}));
export const decryptJson = (s) => (s ? JSON.parse(decrypt(s)) : {});
export const keyIdOf = (blob) => String(blob).split(':')[1];

// --- Passwords (scrypt, N=2^15) ---
const SCRYPT = { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
export function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(pw, salt, 64, SCRYPT);
  return `scrypt$${SCRYPT.N}$${salt.toString('base64')}$${hash.toString('base64')}`;
}
export function verifyPassword(pw, stored) {
  try {
    const [alg, n, salt, hash] = String(stored).split('$');
    if (alg !== 'scrypt') return false;
    const expected = Buffer.from(hash, 'base64');
    const got = crypto.scryptSync(pw, Buffer.from(salt, 'base64'), expected.length, { ...SCRYPT, N: Number(n) });
    return crypto.timingSafeEqual(expected, got);
  } catch { return false; }
}

export const randomToken = (bytes = 32) => crypto.randomBytes(bytes).toString('base64url');
export const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');
export const uid = (prefix = '') => prefix + crypto.randomBytes(9).toString('base64url').replace(/[-_]/g, 'x');

export function safeEqual(a, b) {
  const A = Buffer.from(String(a)); const B = Buffer.from(String(b));
  return A.length === B.length && crypto.timingSafeEqual(A, B);
}
export function hmacHex(secret, body, alg = 'sha256') {
  return crypto.createHmac(alg, secret).update(body).digest('hex');
}

// Password policy: >= 12 chars, at least 3 of 4 classes.
export function passwordProblems(pw) {
  if (typeof pw !== 'string' || pw.length < 12) return 'Password must be at least 12 characters';
  const classes = [/[a-z]/, /[A-Z]/, /[0-9]/, /[^A-Za-z0-9]/].filter((r) => r.test(pw)).length;
  if (classes < 3) return 'Password must mix at least 3 of: lowercase, uppercase, digits, symbols';
  return null;
}
