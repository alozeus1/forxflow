import React from 'react';
import { Link } from 'react-router-dom';
import { useApp } from '../lib.jsx';

export default function Guide() {
  const { startTour } = useApp();
  return (
    <div className="page">
      <div className="page-head"><div><h1>Guide</h1><p>Everything you need to build reliable automations, from your first workflow to AI agents.</p></div><button className="btn" onClick={startTour}>Replay the tour</button></div>
      <div className="doc">
        <h2>The four ideas</h2>
        <ul>
          <li><b>Workflow</b> — a set of steps connected left to right. It belongs to a workspace.</li>
          <li><b>Trigger</b> — the first step; decides when the workflow runs: by hand or API (<i>Manual</i>), when an HTTP request arrives (<i>Webhook</i>, Forgejo, Mattermost, Taiga…), on a timetable (<i>Schedule</i>), or when an app has something new (new Google Sheets row, new Taiga issue, new Drive file, new email).</li>
          <li><b>Items</b> — the data passed between steps, a list of JSON objects. Most steps run once per item, so a step that receives 10 rows posts 10 messages.</li>
          <li><b>Connection</b> — a saved login or API key for an app, shared by the workspace and encrypted.</li>
        </ul>

        <h2>Build your first workflow</h2>
        <ol>
          <li>Go to <Link to="/app/templates">Templates</Link> and choose <i>Hello ForxFlow</i>, or create a blank workflow from <Link to="/app/workflows">Workflows</Link>.</li>
          <li>Click a step to open its settings on the right. The <b>Setup</b> tab holds what the step does, <b>Reliability</b> holds retries and error handling, and <b>Data</b> shows the items it produced on the last run.</li>
          <li>Press <b>Run</b>. Steps that ran get a badge with their item count and the path the data took lights up.</li>
          <li>Add a step: drag from the left panel, or select a step and click an action to attach it after. Prefer a list? Switch to <b>Steps</b> view at the top.</li>
          <li>When it works, connect your real accounts, then turn on <b>Active</b>. Webhooks, schedules and app events only fire while a workflow is active.</li>
        </ol>

        <h2>Using data from earlier steps</h2>
        <p>Any text field accepts expressions in double braces — they turn green when you type one.</p>
        <ul>
          <li><code>{'{{ $json.email }}'}</code> — a field on the current item.</li>
          <li><code>{'{{ $node["Create Taiga issue"].json.ref }}'}</code> — the first item from a named step.</li>
          <li><code>{'{{ $trigger.body.text }}'}</code> — what started the run (for webhooks: <code>body</code>, <code>headers</code>, <code>query</code>).</li>
          <li><code>{'{{ $vars.TAIGA_PROJECT }}'}</code> — a workspace variable. Put secrets here, never directly in steps.</li>
          <li>JavaScript works inside braces: <code>{"{{ $json.title.toUpperCase() }}"}</code>, <code>{'{{ $json.items.length > 0 }}'}</code>. Helpers: <code>$now</code>, <code>$today</code>, <code>$fn.formatDate()</code>, <code>$fn.slugify()</code>, <code>$fn.truncate()</code>, <code>$fn.get()</code>, <code>$fn.base64Encode()</code>.</li>
        </ul>

        <h2>Branching and loops</h2>
        <p><b>If</b> and <b>Switch</b> send each item down one branch. <b>Filter</b> drops items. <b>Merge</b> waits for two branches and combines them. There are no loop arrows: to process a list, use <b>Split out list</b> — every following step then runs once per element. Use <b>Aggregate</b> to gather them back into one item.</p>

        <h2>Making workflows reliable</h2>
        <ul>
          <li><b>Retries</b> (Reliability tab) retry network errors, timeouts, rate limits and 5xx responses with exponential backoff.</li>
          <li><b>If this step fails</b> → <i>Route to an "on error" branch</i> lets you handle failures inside the workflow, for example by posting to Mattermost.</li>
          <li><b>Error workflow</b> (Workflow settings) runs another workflow whenever this one fails. Install the <i>Workflow failure alerts</i> template and select it.</li>
          <li>On a failed run, <b>Retry from failed step</b> reuses the saved output of steps that already succeeded, so messages aren't sent twice.</li>
          <li><b>Version history</b> keeps every save. Restore any version in one click.</li>
          <li>Webhook triggers verify signatures (Forgejo, GitHub, GitLab, Taiga, Mattermost, HMAC) and ignore duplicate deliveries.</li>
        </ul>

        <h2>Workspaces and roles</h2>
        <p>Your <b>personal</b> workspace is private. <b>Shared</b> workspaces have members with roles: <i>viewer</i> (read), <i>operator</i> (run and retry), <i>editor</i> (build), <i>admin</i> (members) and <i>owner</i>. Move work between them with <i>Duplicate / copy to workspace</i>. Connections never leave their workspace.</p>

        <h2>AI steps and agents</h2>
        <p>Add an OpenAI, Anthropic or Ollama connection, then use the <b>AI</b> steps: <i>Ask AI</i>, <i>Extract structured data</i>, <i>Classify</i> (one branch per category) and <i>AI Agent</i>. An agent can call your other workflows as tools and keeps per-conversation memory, which is ideal for a Mattermost assistant. To let Claude, Codex, Hermes or Muse operate ForxFlow, see <Link to="/app/developer">Developer → Connect AI agents</Link>.</p>

        <h2>Connecting the Web Forx stack</h2>
        <ul>
          <li><b>Forgejo</b>: create a token (Settings → Applications), add a Forgejo connection, and use the <i>Repository event</i> trigger for pushes and PRs with a webhook secret.</li>
          <li><b>Mattermost</b>: create a bot account, add its token as a connection, and use <i>Outgoing webhook / slash command</i> triggers for chat commands.</li>
          <li><b>Taiga</b>: use a service account. Trigger on Taiga webhooks (HMAC-verified) or poll for new items.</li>
          <li><b>Google Sheets / Drive / Gmail</b>: one Google connection, using OAuth or a service account you share the sheet with.</li>
        </ul>
        <p className="small muted">The full step-by-step integration guide ships with the server in <code>docs/INTEGRATION_GUIDE.md</code>.</p>
      </div>
    </div>
  );
}
