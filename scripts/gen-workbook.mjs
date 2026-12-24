// Regenerates docs/training/LEARNER_WORKBOOK.md from the Academy lab definitions (single source of truth).
import fs from 'node:fs';
import { MODULES } from '../server/src/academy.js';

let md = `# ForxFlow Learner Workbook

**DevOps Easy Learning Institute × Web Forx Technology Limited**

This workbook mirrors the **Academy** inside ForxFlow (left menu → *Academy*). Every lab there has a **Check my work** button that looks at what you actually built, so you always know whether you got it right.

> **You do not need an IT background.** Follow the steps in order, read the "Think of it like this" box first, and ask your instructor when you're stuck — getting stuck is part of learning.

## Before you start
- A ForxFlow account (your instructor sends an invite link — open it, choose a password of 12+ characters).
- A laptop with Google Chrome or Firefox. A terminal (Mac Terminal, Windows PowerShell) for one lab — your instructor can help.
- Your **personal workspace** is your private practice area. Nothing you do there affects anyone else.

## Words you'll hear (glossary)
| Word | Meaning in plain English |
|---|---|
| Workflow | A recipe the computer follows: "when this happens, do these steps" |
| Trigger | The "when this happens" part — a button press, a message, a time of day, a new spreadsheet row |
| Step / node | One instruction in the recipe, e.g. "post a message to Mattermost" |
| Item | One piece of data moving through the recipe — one row, one email, one ticket |
| Expression | A fill-in-the-blank, written \`{{ ... }}\`, e.g. \`{{ $json.name }}\` |
| Connection | A saved, encrypted login that steps use to talk to an app |
| Webhook | A web address other apps "ring like a doorbell" to start your workflow |
| API key | A badge that lets a script or AI agent use ForxFlow on your behalf |
| MCP | A standard "plug" that lets AI agents use tools — ForxFlow is both a socket and a plug |
| Execution / run | One time a workflow ran, with all its data saved for inspection |

`;
MODULES.forEach((m, mi) => {
  md += `\n---\n\n## Module ${mi + 1}: ${m.title}\n\n${m.summary}\n`;
  m.labs.forEach((l, li) => {
    md += `\n### Lab ${mi + 1}.${li + 1} — ${l.title}  _(about ${l.minutes} min)_\n\n**Goal:** ${l.goal}\n\n> **Think of it like this:** ${l.why}\n\n**Steps**\n\n${l.steps.map((s, i) => `${i + 1}. ${s}`).join('\n')}\n\n**Stuck?** ${l.hint}\n\n**Done when:** the Academy shows a green tick after you press *Check my work*.\n\n- [ ] I completed this lab\n- My notes: ______________________________________________\n`;
  });
});
md += `
---

## Check your understanding (answers in the Instructor Manual)
1. A workflow received 5 rows from Google Sheets. How many times will a "Post message" step run by default?
2. Why do we store secrets in **Variables** instead of typing them into steps?
3. Your webhook returns **401**. What is the most likely cause?
4. What is the difference between **Retry from failed step** and **Run again from start**?
5. Your Schedule trigger is set to \`* * * * *\`. How often will it run, and why is that risky in a team chat channel?
6. Name one reason to use a local **Ollama** model instead of a hosted AI model.
7. What does the **operator** role allow that **viewer** doesn't?
8. An AI agent has an API key with only \`workflows:read\` and \`mcp\`. Can it create a workflow? Why?

## Capstone project
Build, in your personal workspace, a workflow that:
1. starts from a **Webhook** (or a Mattermost slash command),
2. uses an **AI** step to classify or summarise the incoming text,
3. branches with **Switch** (or the Classify step's branches),
4. posts to a training **Mattermost** channel *or* saves a **Social planner** draft,
5. has **retries** on external steps and an **Error workflow**,
6. is then **copied to the cohort's shared workspace** and run by a teammate with the operator role.

Present it to the class in 5 minutes: the problem, the workflow, one execution's data, and what you'd improve.
`;
fs.writeFileSync(new URL('../docs/training/LEARNER_WORKBOOK.md', import.meta.url), md);
console.log('workbook written', md.length, 'chars');
