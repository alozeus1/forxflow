// Generic OAuth 2.0 authorization-code flow with PKCE, token storage and refresh.
// Each tenant registers its OWN OAuth app with the provider (self-hosted: no shared ForxFlow client secret).
import crypto from 'node:crypto';
import { request } from './http.js';
import { config } from '../config.js';

export const callbackUrl = () => `${config.publicUrl}/oauth/callback`;

const override = (url) => {
  // Test hook: rewrite provider hosts to a local mock.
  for (const [from, to] of Object.entries(config.providerOverrides || {})) if (url.startsWith(from)) return to + url.slice(from.length);
  return url;
};

export function pkcePair() {
  const verifier = crypto.randomBytes(48).toString('base64url');
  const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
  return { verifier, challenge };
}

const tpl = (url, cred) => url.replace(/\{(\w+)\}/g, (_, k) => encodeURIComponent(cred[k] || 'common'));

export function buildAuthorizeUrl(oauth, cred, state, challenge) {
  const u = new URL(tpl(oauth.authUrl, cred));
  u.searchParams.set('response_type', 'code');
  u.searchParams.set('client_id', cred.clientId);
  u.searchParams.set('redirect_uri', callbackUrl());
  const scopes = cred.scopes ? String(cred.scopes).split(/[ ,]+/).filter(Boolean) : oauth.scopes;
  if (scopes?.length) u.searchParams.set('scope', scopes.join(oauth.scopeSeparator || ' '));
  u.searchParams.set('state', state);
  if (oauth.pkce !== false) { u.searchParams.set('code_challenge', challenge); u.searchParams.set('code_challenge_method', 'S256'); }
  for (const [k, v] of Object.entries(oauth.extraAuthParams || {})) u.searchParams.set(k, v);
  return u.toString();
}

async function tokenRequest(oauth, cred, form) {
  const headers = { accept: 'application/json' };
  const body = { ...form };
  if (oauth.tokenAuth === 'basic') headers.authorization = 'Basic ' + Buffer.from(`${encodeURIComponent(cred.clientId)}:${encodeURIComponent(cred.clientSecret || '')}`).toString('base64');
  else { body.client_id = cred.clientId; if (cred.clientSecret) body.client_secret = cred.clientSecret; }
  const r = await request({ url: override(tpl(oauth.tokenUrl, cred)), method: 'POST', form: body, headers });
  if (!r.ok || !r.body?.access_token) throw new Error(`OAuth token request failed: HTTP ${r.status} ${JSON.stringify(r.body).slice(0, 300)}`);
  return r.body;
}

const apply = (cred, t) => ({
  ...cred, accessToken: t.access_token, refreshToken: t.refresh_token || cred.refreshToken, tokenType: t.token_type,
  expiresAt: t.expires_in ? Date.now() + Number(t.expires_in) * 1000 : null, grantedScope: t.scope || cred.grantedScope,
});

export async function exchangeCode(oauth, cred, code, verifier) {
  const form = { grant_type: 'authorization_code', code, redirect_uri: callbackUrl() };
  if (oauth.pkce !== false) form.code_verifier = verifier;
  return apply(cred, await tokenRequest(oauth, cred, form));
}

export async function refreshOAuthIfNeeded(connector, _conn, cred) {
  const oauth = connector.auth?.oauth2;
  if (!oauth || !cred.refreshToken || !cred.expiresAt) return null;
  if (cred.expiresAt - 90_000 > Date.now()) return null;
  return apply(cred, await tokenRequest(oauth, cred, { grant_type: 'refresh_token', refresh_token: cred.refreshToken }));
}

export { override as providerUrl };
