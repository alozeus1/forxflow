// Social media publishing: X, LinkedIn, Facebook Pages, Instagram (business).
// NOTE: every platform requires you to register your own developer app and pass their review for posting
// permissions. API versions/endpoints change — verify against the linked docs when you set up each app.
import { F } from './registry.js';
import { providerUrl } from '../lib/oauth2.js';

export const x = {
  id: 'x', name: 'X (Twitter)', category: 'Social media', icon: 'twitter', color: '#000000', status: 'verify-on-setup',
  description: 'Publish posts with OAuth 2.0 user context.', docsUrl: 'https://docs.x.com/x-api/posts/creation-of-a-post',
  auth: {
    type: 'oauth2',
    fields: [F.str('clientId', 'OAuth 2.0 client ID', { required: true }), F.pw('clientSecret', 'Client secret', { help: 'Confidential client (Web App) type.' }), F.str('apiBase', 'API base URL', { default: 'https://api.x.com' })],
    oauth2: { authUrl: 'https://x.com/i/oauth2/authorize', tokenUrl: 'https://api.x.com/2/oauth2/token', scopes: ['tweet.read', 'tweet.write', 'users.read', 'offline.access'], tokenAuth: 'basic',
      note: 'developer.x.com → your App → User authentication settings → OAuth 2.0, type "Web App", callback <PUBLIC_URL>/oauth/callback. Posting requires a paid API tier.' },
    test: async (c, { http }) => { const r = await http.requestOk({ url: providerUrl(`${c.apiBase || 'https://api.x.com'}/2/users/me`), headers: { authorization: `Bearer ${c.accessToken}` } }, 'X'); return { account: `@${r.data?.username}` }; },
  },
  actions: [{ id: 'post', name: 'Publish post', mode: 'perItem', fields: [F.text('text', 'Text', { required: true, help: 'Max 280 characters on standard accounts' }), F.str('replyTo', 'Reply to post ID')],
    async run({ params: p, credential: c, http }) {
      const r = await http.requestOk({ url: providerUrl(`${c.apiBase || 'https://api.x.com'}/2/tweets`), method: 'POST', headers: { authorization: `Bearer ${c.accessToken}` }, json: { text: p.text, ...(p.replyTo ? { reply: { in_reply_to_tweet_id: p.replyTo } } : {}) } }, 'X post');
      return { id: r.data?.id, text: r.data?.text };
    } }],
};

// LinkedIn requires a "LinkedIn-Version: YYYYMM" header; versions are supported for roughly a year.
const defaultLiVersion = () => { const d = new Date(); d.setUTCMonth(d.getUTCMonth() - 2); return `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, '0')}`; };
export const linkedin = {
  id: 'linkedin', name: 'LinkedIn', category: 'Social media', icon: 'linkedin', color: '#0a66c2', status: 'verify-on-setup',
  description: 'Share posts as a member or an organization page.', docsUrl: 'https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/posts-api',
  auth: {
    type: 'oauth2',
    fields: [F.str('clientId', 'Client ID', { required: true }), F.pw('clientSecret', 'Client secret', { required: true }), F.str('scopes', 'Scopes', { default: 'openid profile w_member_social', help: 'Organization posting needs w_organization_social (Community Management API approval).' }),
      F.str('apiVersion', 'LinkedIn-Version header (YYYYMM)', { placeholder: defaultLiVersion(), help: 'Leave blank to use a recent version automatically.' })],
    oauth2: { authUrl: 'https://www.linkedin.com/oauth/v2/authorization', tokenUrl: 'https://www.linkedin.com/oauth/v2/accessToken', scopes: ['openid', 'profile', 'w_member_social'], pkce: false,
      note: 'linkedin.com/developers → Create app → Auth → add redirect URL <PUBLIC_URL>/oauth/callback → Products: "Share on LinkedIn" + "Sign In with LinkedIn using OpenID Connect".' },
    test: async (c, { http }) => { const r = await http.requestOk({ url: providerUrl('https://api.linkedin.com/v2/userinfo'), headers: { authorization: `Bearer ${c.accessToken}` } }, 'LinkedIn'); return { account: r.name || r.sub }; },
  },
  actions: [{ id: 'post', name: 'Share post', mode: 'perItem', fields: [F.text('text', 'Text', { required: true }), F.str('author', 'Author URN (blank = you)', { placeholder: 'urn:li:organization:123456' }), F.sel('visibility', 'Visibility', ['PUBLIC', 'CONNECTIONS'], { default: 'PUBLIC' })],
    async run({ params: p, credential: c, http }) {
      let author = p.author;
      if (!author) { const me = await http.requestOk({ url: providerUrl('https://api.linkedin.com/v2/userinfo'), headers: { authorization: `Bearer ${c.accessToken}` } }, 'LinkedIn userinfo'); author = `urn:li:person:${me.sub}`; }
      const r = await http.request({ url: providerUrl('https://api.linkedin.com/rest/posts'), method: 'POST', headers: { authorization: `Bearer ${c.accessToken}`, 'linkedin-version': c.apiVersion || defaultLiVersion(), 'x-restli-protocol-version': '2.0.0' },
        json: { author, commentary: p.text, visibility: p.visibility || 'PUBLIC', distribution: { feedDistribution: 'MAIN_FEED', targetEntities: [], thirdPartyDistributionChannels: [] }, lifecycleState: 'PUBLISHED', isReshareDisabledByAuthor: false } });
      if (!r.ok) throw Object.assign(new Error(`LinkedIn post failed: HTTP ${r.status} ${JSON.stringify(r.body).slice(0, 300)}`), { status: r.status });
      return { id: r.headers['x-restli-id'] || r.headers['x-linkedin-id'] || null, author };
    } }],
};

const graph = (c, path) => providerUrl(`https://graph.facebook.com/${c.graphVersion ? `${c.graphVersion}/` : ''}${path}`);
export const facebook = {
  id: 'facebook', name: 'Facebook Pages & Instagram', category: 'Social media', icon: 'facebook', color: '#1877f2', status: 'verify-on-setup',
  description: 'Publish to a Facebook Page and an Instagram business account via the Graph API.', docsUrl: 'https://developers.facebook.com/docs/pages-api/posts',
  auth: {
    type: 'custom',
    fields: [F.str('pageId', 'Page ID', { required: true }), F.pw('pageAccessToken', 'Page access token (long-lived)', { required: true, help: 'Needs pages_manage_posts (+ instagram_content_publish for Instagram).' }),
      F.str('igUserId', 'Instagram business account ID (optional)'), F.str('graphVersion', 'Graph API version (optional)', { placeholder: 'e.g. v23.0 — blank uses your app\'s default version' })],
    test: async (c, { http }) => { const r = await http.requestOk({ url: graph(c, c.pageId), query: { fields: 'name', access_token: c.pageAccessToken } }, 'Facebook'); return { account: r.name }; },
  },
  actions: [
    { id: 'pagePost', name: 'Post to Page', mode: 'perItem', fields: [F.text('message', 'Message', { required: true }), F.str('link', 'Link (optional)')],
      run: async ({ params: p, credential: c, http }) => http.requestOk({ url: graph(c, `${c.pageId}/feed`), method: 'POST', form: { message: p.message, ...(p.link ? { link: p.link } : {}), access_token: c.pageAccessToken } }, 'Facebook post') },
    { id: 'instagramPost', name: 'Publish Instagram image post', mode: 'perItem', fields: [F.str('imageUrl', 'Public image URL (JPEG)', { required: true }), F.text('caption', 'Caption')],
      async run({ params: p, credential: c, http }) {
        if (!c.igUserId) throw Object.assign(new Error('Set the Instagram business account ID on the connection'), { noRetry: true });
        const container = await http.requestOk({ url: graph(c, `${c.igUserId}/media`), method: 'POST', form: { image_url: p.imageUrl, caption: p.caption || '', access_token: c.pageAccessToken } }, 'Instagram container');
        const pub = await http.requestOk({ url: graph(c, `${c.igUserId}/media_publish`), method: 'POST', form: { creation_id: container.id, access_token: c.pageAccessToken } }, 'Instagram publish');
        return { id: pub.id };
      } },
  ],
};
