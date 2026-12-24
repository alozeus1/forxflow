// Google auth: service-account JWT (RS256) → access token, or OAuth tokens from the generic flow.
import crypto from 'node:crypto';
import { request } from './http.js';
import { providerUrl } from './oauth2.js';

const cache = new Map(); // key -> { token, exp }

export async function serviceAccountToken(saJson, scopes, subject) {
  const sa = typeof saJson === 'string' ? JSON.parse(saJson) : saJson;
  if (!sa?.client_email || !sa?.private_key) throw new Error('Invalid service account JSON (needs client_email and private_key)');
  const key = `${sa.client_email}|${scopes.join(' ')}|${subject || ''}`;
  const c = cache.get(key);
  if (c && c.exp - 60000 > Date.now()) return c.token;
  const iat = Math.floor(Date.now() / 1000);
  const tokenUri = sa.token_uri || 'https://oauth2.googleapis.com/token';
  const claims = { iss: sa.client_email, scope: scopes.join(' '), aud: tokenUri, iat, exp: iat + 3600, ...(subject ? { sub: subject } : {}) };
  const enc = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const unsigned = `${enc({ alg: 'RS256', typ: 'JWT' })}.${enc(claims)}`;
  const sig = crypto.createSign('RSA-SHA256').update(unsigned).sign(sa.private_key).toString('base64url');
  const r = await request({ url: providerUrl(tokenUri), method: 'POST', form: { grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${unsigned}.${sig}` } });
  if (!r.ok) throw new Error(`Google service account token failed: HTTP ${r.status} ${JSON.stringify(r.body).slice(0, 300)}`);
  cache.set(key, { token: r.body.access_token, exp: Date.now() + (r.body.expires_in || 3600) * 1000 });
  return r.body.access_token;
}

export async function googleToken(cred, scopes) {
  if (cred.authMethod === 'serviceAccount' || (cred.serviceAccountJson && !cred.accessToken)) return serviceAccountToken(cred.serviceAccountJson, scopes, cred.impersonate || undefined);
  if (!cred.accessToken) throw new Error('Google connection is not authorized yet — click "Connect with Google" on the connection');
  return cred.accessToken;
}

export const gurl = (u) => providerUrl(u);
