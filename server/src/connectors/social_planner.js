// "Social planner" node: schedule or publish a post to several social channels from a workflow or agent.
import { F } from './registry.js';

export const social = {
  id: 'social', name: 'Social planner', category: 'Social media', icon: 'calendar-clock', color: '#db2777',
  description: 'Schedule posts to your connected social channels (LinkedIn, X, Facebook/Instagram, Mastodon, Telegram, Discord, Slack, Mattermost).',
  actions: [{
    id: 'schedulePost', name: 'Schedule post', mode: 'perItem', requiresAuth: false,
    fields: [
      F.text('content', 'Text', { required: true }),
      F.str('channels', 'Channel connection IDs (comma-separated)', { required: true, widget: 'socialChannels', help: 'Pick channels connected in the Social planner.' }),
      F.str('scheduleAt', 'Publish at (ISO 8601, blank = now)', { placeholder: '{{ $fn.addHours($now, 2) }}' }),
      F.str('mediaUrl', 'Public image / link URL (optional)'),
      F.bool('draft', 'Save as draft for human review instead of scheduling', { default: false }),
    ],
    async run({ params: p, workflow }) {
      const { createPost, validatePost, serializePost } = await import('../engine/social.js');
      const channels = String(p.channels || '').split(',').map((s) => s.trim()).filter(Boolean).map((connectionId) => ({ connectionId }));
      const at = p.scheduleAt ? Date.parse(p.scheduleAt) : null;
      if (p.scheduleAt && Number.isNaN(at)) throw Object.assign(new Error(`Invalid date "${p.scheduleAt}"`), { noRetry: true });
      const problems = validatePost({ content: p.content, mediaUrl: p.mediaUrl, channels }, workflow.workspaceId);
      if (problems.length) throw Object.assign(new Error(problems.join('; ')), { noRetry: true });
      const post = createPost({ workspaceId: workflow.workspaceId, content: p.content, mediaUrl: p.mediaUrl, channels, scheduledAt: at, draft: !!p.draft, source: 'workflow' });
      return serializePost(post);
    },
  }],
};
