import { register } from './registry.js';
import core from './core.js';
import { http, datastore, rss, slack, discord, telegram, mastodon } from './basic.js';
import { mattermost, taigaConnector, forgejo, github, gitlab, jira } from './devtools.js';
import { google, googleSheets, googleDrive, gmail, googleCalendar } from './google.js';
import { x, linkedin, facebook } from './social.js';
import { smtp, resend, microsoft } from './messaging.js';
import { openai, anthropic, ollama, ai } from './ai.js';
import { aws } from './aws.js';
import { mcp } from './mcpclient.js';
import { social } from './social_planner.js';
import { apprise } from './apprise.js';
import { campaigns, wireCampaignTriggers } from './campaigns.js';

let done = false;
export function registerAll() {
  if (done) return; done = true;
  for (const c of [core, http, datastore, ai, mattermost, taigaConnector, forgejo, github, gitlab, jira, google, googleSheets, googleDrive, gmail, googleCalendar,
    smtp, resend, microsoft, slack, discord, telegram, x, linkedin, facebook, mastodon, openai, anthropic, ollama, mcp, aws, rss, social, apprise, campaigns]) register(c);
  wireCampaignTriggers();
}
export * from './registry.js';
