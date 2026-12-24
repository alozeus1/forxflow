# Campaigns — marketing and follow-up for WFT Connect, ApexPredict and EduSuc

Campaigns is the marketing part of ForxFlow. It covers:
- **Contacts** with a recorded reason you may email them.
- **Email sequences:** follow-ups that send by themselves.
- **Sign-up tracking:** credits the email that brought each person in.
- **A results page for each product.**

It runs on your own server and sends through your own Amazon SES, SMTP or Resend account. There are no per-contact or per-email fees from ForxFlow.

> This guide is practical guidance, not legal advice. For EU/UK or Nigerian (NDPA) personal data, check your approach with someone qualified.

---

## 1. How it fits together

```mermaid
flowchart LR
  F[Website sign-up form] -->|POST /f/:product| C[(Contacts + consent)]
  A[Your app: signup / activated / paid] -->|signed POST /e/:product| C
  I[CSV import / workflows / agents] --> C
  C --> S[Sequences]
  S -->|daily limit, warm-up, sending hours| E[SES / SMTP / Resend]
  E --> P[Recipient]
  P -->|click / open| T[Tracking]
  P -->|one-click unsubscribe| U[Unsubscribe]
  E -->|bounce / complaint| B[SNS or Resend webhook]
  T & U & B --> C
  A -->|conversion credited to the clicked email| R[Results dashboard]
```

| Term | Meaning |
|---|---|
| **Product** | A brand with its own sender, website, list and results. Create one each for WFT Connect, ApexPredict and EduSuc. |
| **Contact** | A person. One contact can be on several products' lists, each with its own consent and stage. |
| **Stage** | Lead → Subscriber → Trial → Active → Churned. Your apps move people along by sending events. |
| **Consent basis** | Why you may email someone: *opted in*, *customer*, *B2B legitimate interest* or *unknown*. People marked *unknown* are never emailed. |
| **Sequence** | A series of emails with waits between them. It starts for everyone in an audience, on an app event (e.g. `signup`), or when you add people by hand. |
| **Do-not-email list** | Addresses that never get marketing email from any product: unsubscribed from everything, hard bounces, spam reports, erased contacts. |

Use a dedicated **team workspace** (e.g. "Marketing") for Campaigns. Contact data then stays separate from engineering workflows, and you can give marketing helpers the *editor* role there only.

---

## 2. One-time setup per product

Do this for each brand: `wftconnect.com`, `apexpredict.com`, `edusuc.dev.webforxtech.com`.

### 2.1 Use a sending subdomain
Send marketing from a subdomain such as `mail.apexpredict.com` (for example `tips@mail.apexpredict.com`). That way a reputation problem with marketing email can't hurt password-reset and receipt email from the main domain.

### 2.2 Set up Amazon SES (recommended)
1. In SES (same Region for all brands, e.g. `us-east-1`), go to **Identities → Create identity → Domain**: `mail.apexpredict.com`. Turn on **Easy DKIM** and publish the three DKIM CNAME records it shows.
2. Set a **custom MAIL FROM domain** (e.g. `bounce.mail.apexpredict.com`) and publish its MX and SPF records, so SPF aligns with your domain.
3. Publish a **DMARC** record for the domain. Start with monitoring only: `_dmarc.apexpredict.com  TXT  "v=DMARC1; p=none; rua=mailto:dmarc@webforxtech.com"`. Move to `p=quarantine` once reports look clean.
4. **Request production access.** New SES accounts start in a sandbox, where you can send a maximum of 200 messages per 24-hour period, only to verified addresses. In the request, describe the opt-in sources, the unsubscribe handling and the bounce/complaint processing below.
5. Give the ForxFlow server's IAM role **least-privilege** sending rights for these identities only:
   ```json
   { "Version": "2012-10-17", "Statement": [{ "Effect": "Allow",
     "Action": ["ses:SendEmail", "ses:SendRawEmail"],
     "Resource": ["arn:aws:ses:us-east-1:<ACCOUNT>:identity/mail.apexpredict.com",
                  "arn:aws:ses:us-east-1:<ACCOUNT>:identity/mail.wftconnect.com",
                  "arn:aws:ses:us-east-1:<ACCOUNT>:configuration-set/forxflow-*"] }] }
   ```
   ForxFlow sends raw MIME through the SES v2 API. Confirm the exact action names against the SES IAM documentation for your account.
6. In ForxFlow, go to **Connections → Add connection → AWS**, choose **IAM role of this server**, and set the Region. No access keys are needed.

You can use **Resend** (API key) or any **SMTP** relay instead; the rest of this guide is the same.

### 2.3 Create the product in ForxFlow
**Campaigns → Add product**, then fill in **Sender & rules**:

| Setting | Recommended |
|---|---|
| Send with | The AWS (SES) connection |
| From | `ApexPredict <tips@mail.apexpredict.com>`. Use a real reply-to that someone reads. |
| Postal address | Required. CAN-SPAM requires a physical postal address in marketing email; it's shown in every footer. |
| Daily limit | Your realistic target, e.g. 2,000 |
| Warm-up | On for new domains. Default: start at 30 a day and grow 30% per day up to the limit. |
| Sending hours | 08:00–18:00, Mon–Fri in the audience's time zone (`Africa/Lagos` for Nigeria) |
| Double opt-in | On for website forms |
| Watch this mailbox for replies | The Google connection of the mailbox behind your reply-to address (§2.6) |
| Mattermost alerts | Pick a Mattermost connection and a `team/channel`, save, then press **Send a test alert** |
| Test mode | Set to your own address on **staging**, so nothing reaches real people. Clear it in production. |

### 2.4 Bounces and spam reports (do not skip)
These keep your domains off blocklists. In **Connect your app → step 3**:
- **SES:** create a *configuration set* (e.g. `forxflow-apexpredict`) with an event destination to an **SNS topic** for *Bounce* and *Complaint* events. Subscribe the product's **SES webhook URL** to that topic over HTTPS; ForxFlow verifies the SNS signature and confirms the subscription automatically. Then enter the configuration set name in **Sender & rules**.
- **Resend:** add the product's **Resend webhook URL** with `email.bounced` and `email.complained`, and paste the signing secret.

Results:
- **Permanent bounce or spam report:** the address goes on the do-not-email list straight away.
- **Temporary bounce:** recorded, but the address can still be emailed.

### 2.5 Connect each app (sign-up and activation events)
Each product has an **events URL** and an **event secret**, which is shown once. Store the secret in **AWS Secrets Manager** and load it into the app as `FORXFLOW_EVENT_SECRET`. Then call ForxFlow from the app's sign-up, onboarding and billing code:

```js
// Node.js (server side only — never in the browser)
const body = JSON.stringify({ type: 'signup', email: user.email, first_name: user.firstName, attributes: { plan: 'free' } });
const ts = Math.floor(Date.now() / 1000);
const sig = crypto.createHmac('sha256', process.env.FORXFLOW_EVENT_SECRET).update(`${ts}.${body}`).digest('hex');
await fetch(EVENTS_URL, { method: 'POST', body, headers: { 'content-type': 'application/json',
  'x-forxflow-timestamp': String(ts), 'x-forxflow-signature': `sha256=${sig}` } });
```

| `type` | Stage becomes | What happens |
|---|---|---|
| `signup` | Trial | Credits the last email they clicked (within 30 days); stops lead follow-ups; starts "Welcome" sequences |
| `activated` | Active | Counts as a conversion; stops onboarding nudges set to stop at *Active* |
| `subscribed` (paid) | Active | Counts as a conversion |
| `churned` | Churned | Makes them eligible for win-back sequences |
| anything else | — | Recorded on their timeline; can start a sequence or a workflow |

Requests older than 5 minutes or with a wrong signature are rejected with HTTP 401.

### 2.6 Website sign-up form
**Connect your app → step 2** gives a ready-to-paste HTML form. It:
- posts only from the product's own website (allowed origins);
- needs the consent box ticked;
- has a hidden spam trap and per-IP rate limits;
- with double opt-in, sends a confirmation email, and the person counts as subscribed only after they click.

### 2.6 Stop follow-ups when someone replies
ForxFlow checks the mailbox that receives your replies every 2 minutes. When a contact answers, their follow-ups stop.

1. In Google Cloud Console, create an OAuth client (Web) with the redirect address shown on the connection, and turn on the Gmail API. For a Google Workspace account, set the audience to **Internal**. An *External* app left in *Testing* is signed out every 7 days.
2. **Connections → Add connection → Google account.** For a connection used only for this, set *Scopes* to `openid email https://www.googleapis.com/auth/gmail.readonly`, so it can read mail and nothing else. Press **Connect with Google** and sign in **as the mailbox behind your reply-to address** (or a member who receives its mail).
3. **Sender & rules → Watch this mailbox for replies**, pick the connection, save, then press **Check now**.

To try it: with test mode off, send a two-step sequence to a personal address, reply from it, then press **Check now**. A reply sent from the watched mailbox itself does not count.

What counts as a reply:
- The writer must be a contact who was sent a campaign email. Pressing Reply or writing a new email within 90 days both count. `ada@x.io` answering for `ada+test@x.io` counts when they press Reply.
- A reply to one product leaves the other products' sequences running. If it can't be tied to one email, it counts for every product that watches this mailbox and emailed them.
- Out-of-office messages, delivery failures, read receipts and other automatic mail do not count. Neither does mail from an address that isn't a contact, or anything in spam.
- Sequences with **they reply** switched off keep going.
- Got an answer by phone or somewhere else? Open the contact and press **Replied**.

When you first choose a mailbox, the last 7 days are checked too. If the mailbox can't be read, Home and the product show **Replies are not being checked**, one Mattermost alert goes out after about 5 minutes, and nothing is lost: replies that arrived meanwhile are found once it works again. Follow-ups keep going out until then.

Privacy: ForxFlow asks Gmail only for headers (who wrote, subject, and technical fields), never the text, and stores only Gmail's message ID. Google's read permission itself covers the whole mailbox, so prefer a shared address such as `hello@` over someone's personal mailbox.

---

## 3. Contacts and consent

- **Import CSV:** choose the product, the consent basis and where the list came from (this is your consent record). Required column: `email`. Recognised: `first_name, last_name, company, title, phone, country, tags` (separate tags with `|`), `stage`. Any other column becomes an attribute you can use in emails (`{{ attributes.plan }}`).
- **B2B outreach (legitimate interest):** only work addresses of people whose job makes the product relevant. Keep volumes modest, personalise, and honour opt-outs instantly. Rules for cold B2B email differ: the US (CAN-SPAM) allows it with an opt-out, while the EU and UK are stricter about individuals. Don't use bought or scraped lists; mark them *unknown* and they won't be emailed.
- **Erase a person** (right to erasure) deletes their contact, events and sequence progress, and anonymises sent-email records. Their address stays on the do-not-email list so they are never emailed again.
- **Export** (CSV) is limited to signed-in workspace admins, never API keys, and every export is recorded in the audit log.

---

## 4. Sequences

**Campaigns → Sequences → New sequence**. Pick a starter:

| Starter | Starts when | Stops when |
|---|---|---|
| Lead follow-up (3 emails over a week) | Anyone in the audience (stage Lead/Subscriber) | They sign up, activate, pay or reply |
| Welcome new users | App event `signup` | They become Active |
| Win back churned users | Stage Churned | They come back or reply |
| One-off announcement | Everyone in the audience | — |

Starters mark the parts you must write as `[Write: …]`. A sequence can't be activated, and an active one can't be saved, while any are left.

Writing tips (they also protect deliverability):
- One idea, one link, one clear next step. Short subjects, no ALL CAPS, no "FREE!!!".
- Personalise with `{{ first_name | there }}` (the part after `|` is used when the field is empty) and `{{ company }}`. Add a button with `[[button: Start free | https://apexpredict.com/start]]`.
- The unsubscribe link, one-click unsubscribe headers and postal address are added automatically and can't be removed.
- **Send a test to yourself** before activating. Tests are marked `[TEST]` and never count in results.
- Links to the product's own site get UTM tags (`utm_source=forxflow&utm_medium=email&utm_campaign=<sequence>&utm_content=<email>`), so web analytics shows campaign traffic.

### When email cannot be sent
If the mail service is down, refuses the login or rejects your From address:
- **People wait; nobody is dropped.** ForxFlow retries after 1 and 2 minutes, then every 5 minutes.
- Home, Campaigns, the product and the sequence show **Cannot send** with the reason.
- After the second failed try, one alert goes to the product's Mattermost channel, and another when sending works again. A service that keeps failing and recovering alerts at most once an hour.
- Workflows can react too: the *Campaign event* trigger accepts `cannot_send` and `sending_restored`.

A problem with one address is different: it is tried up to three times, then only that person is stopped.

**Limit:** if the connection drops after the mail server accepted a message but before it confirmed, ForxFlow cannot know, and that one email may be sent again.

**Pausing** stops everyone at their current email until you resume. **Archiving** stops everyone for good. You can edit an active sequence's wording at any time; pause it before removing emails.

---

## 5. Reading the results

Each product shows, for the last 30 days:
- delivered emails, open %, click %, replies, unsubscribes;
- **sign-ups credited to email**;
- a daily chart and per-sequence and per-email funnels.

Treat **open rates as a rough signal**: some mail apps load images automatically. Clicks and sign-ups are the numbers to manage by.

**Deliverability health:** Google's sender guidelines say delivery mitigations are unavailable when user-reported spam rates exceed 0.3%, and the common target is to keep your user-reported spam rate below 0.1%. Never let it reach 0.3%. ForxFlow shows **Watch deliverability** at 0.1% spam reports or 2% bounces, and **Deliverability at risk** at 0.3% or 5%. If you see either, pause sequences, clean the list and check the source of recent contacts.

What Gmail expects (ForxFlow handles the email side; the DNS side is §2.2):
- **SPF, DKIM and DMARC:** a DMARC record with a minimum policy of none (p=none).
- **One-click unsubscribe:** for marketing messages, include both `List-Unsubscribe-Post: List-Unsubscribe=One-Click` and a `List-Unsubscribe` URL header. Google requires one-click unsubscribe for marketing and subscribed messages from anyone sending more than 5,000 messages a day. ForxFlow adds both headers to every campaign email and processes the unsubscribe immediately.

---

## 6. Automate around it

- **Workflow steps** (Campaigns app in the step library): *Add or update contact*, *Record product event*, *Set stage*, *Add to sequence*, *Unsubscribe contact*, *Mark as replied*, *Get contact*.
- **Trigger:** *Campaign event*. Examples:
  - Post to Mattermost when someone signs up for ApexPredict.
  - Create a Taiga task when a WFT Connect lead replies.
  - Alert #ops when a spam report arrives.
- **Replies:** detected automatically when a mailbox is watched (§2.6). If replies go somewhere else (a help desk, a non-Google mailbox), send them to a workflow and use **Mark as replied**.
- **Do something with a reply:** the *Campaign event* trigger with *reply* starts a workflow for every answer.
- **Agents (MCP):** `campaign_overview`, `campaign_contact_upsert` (consent basis required), `campaign_record_event`, and `campaign_draft_sequence`, which only saves **drafts**; a person reviews and presses Activate. Give each agent its own API key with only `mcp` and `campaigns:read`, adding `campaigns:write` only if needed.

---

## 7. Launch plan for the three products (suggested)

| Week | WFT Connect (associations, B2B) | ApexPredict (consumers) | EduSuc (schools) |
|---|---|---|---|
| 0 | DNS + SES identity, sign-up events wired, test mode on staging | same | same |
| 1 | Import association leads you researched (B2B basis, ≤ 30/day warm-up); 3-email intro sequence | Website form with double opt-in + Welcome sequence on `signup` | Import school contacts from events (opt-in basis); 3-email intro with demo link |
| 2–3 | Watch replies; mark as replied; tune subjects | Weekly tips broadcast to subscribers; win-back for churned | Onboarding sequence on `signup`, stopping at `activated` |
| 4 | Review sign-ups from email per sequence; drop what doesn't convert | Same | Same |

Review the results weekly: keep the sequences with the best **sign-ups per 100 sent**, and rewrite or retire the rest.

---

## 8. Testing on staging before production

1. Set **Test mode** on every product to your own address.
2. Import 5–10 colleagues' addresses with basis *opted in*. Activate a sequence, then press **Send now** (admins, API `POST /api/v1/campaigns/send-now`). Every email arrives at your test address with `[TEST → real@address]` in the subject.
3. Check the email in Gmail and Outlook: rendering, links (UTM tags), the unsubscribe link and Gmail's **Unsubscribe** button.
4. Send a signed `signup` event from staging builds of each app and check the stage and credit on the contact's timeline.
5. Run SES's mailbox simulator addresses (`bounce@simulator.amazonses.com`, `complaint@simulator.amazonses.com`) with test mode **off** for one product, and confirm they land on the do-not-email list.
6. Clear test mode only in production, once DNS and SES production access are in place.

---

## Sources
- Google, Email sender guidelines: https://support.google.com/a/answer/81126
- Google, Email sender guidelines FAQ: https://support.google.com/a/answer/14229414
- Amazon SES, Request production access (sandbox limits): https://docs.aws.amazon.com/ses/latest/dg/request-production-access.html
- Amazon SES, sending quotas: https://docs.aws.amazon.com/ses/latest/dg/manage-sending-quotas.html
- RFC 8058, one-click unsubscribe: https://www.rfc-editor.org/rfc/rfc8058
