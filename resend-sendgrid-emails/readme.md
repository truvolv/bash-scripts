# Resend SendGrid Emails


## Purpose
Re-sends form submission emails that failed to go out, for example during the November 23 SendGrid outage. For each submission in a list, it sends every email configured on that submission's form (`form.emails[]`), built the same way TruSpeed builds them.

- **Read-only against TruSpeed.** Submissions are fetched from production with `GET` only. Nothing is created or updated, so form submission hooks (lead logging, integrations, CRM sync) don't run again.
- **Same email as the original.** It uses Payload's form builder plugin helpers (`replaceDoubleCurlys`, `serializeSlate`, `serializeLexical`) and follows the plugin's own `sendEmail` hook step for step.
- **Real send results.** Emails go straight through `@sendgrid/mail` and every send is awaited, so failures are caught and recorded. TruSpeed's adapter only logs them.
- **Safe to rerun.** Each email's outcome is written to `results.json`, and emails already marked `sent` are skipped on the next run.

> ⚠️ **Dependency versions must ALWAYS match live TruSpeed.**
> `@payloadcms/plugin-form-builder`, `payload` and `@sendgrid/mail` in this repo's `package.json` are pinned to exact versions so emails are built exactly as live TruSpeed builds them. Before every use, check them against `truspeed-v2`'s `package.json` on `main`, and if they differ, update them here and run `npm i`. A version mismatch can change how emails are built. A plugin upgrade can also move the helper files this script imports by path, which breaks the script.

> ⚠️ **The script should ALWAYS be tested against demo submissions** that go to internal emails first before running on production submissions to members. This was written for one specific incident and was tested for that one specific incident. It is **not** maintained or guaranteed to work on the next one.

## Setup/Use
### Initial
Run `npm i`

At the root directory of this repo in your .env.local file, add the variables:

`PROD_PL_TOKEN` - your production TruSpeed API key. Enable your API key and make sure to **save** your change in TruSpeed, then bring the key into your env file. It needs to belong to a **super admin** so it can read submissions across every organization.

`SENDGRID_API_KEY` - a SendGrid API key that's allowed to send mail.

Production's base URL is fixed to `https://truspeed.io`.

### Repeated Use
1. Check that the dependency versions match live TruSpeed (see the warning above).
2. Create `resend-sendgrid-emails/submissions.json` with the submissions to resend. `submissions.example.json` shows the format:
   ```json
   [
     { "id": "SUBMISSION_ID", "tenantSlug": "tenant-slug" }
   ]
   ```
   `tenantSlug` is used in the request URL and also checked against the submission's organization. If they don't match, that submission is skipped and recorded as failed.
3. Set the constants at the top of `resend-sendgrid-emails/index.js` as needed (see Configuration below).
4. **Test first with your own submission.** Put a demo organization submission in `resend-sendgrid-emails/test.json` and set `INPUT_FILE = "test.json"`. If that form doesn't already email you, also set `TO_OVERRIDE` to your address. Run the script and check the email in your inbox.
5. Set `INPUT_FILE` back to `"submissions.json"` and `TO_OVERRIDE` back to `null`. If your test wrote anything to `results.json`, delete those entries or the whole file.
6. In the root directory of `bash-scripts/`, run `node resend-sendgrid-emails/`
7. Each email is logged to the console as it goes, and a total is printed at the end. If anything failed, fix the cause and run it again. Emails already sent are skipped.

`submissions.json`, `test.json` and `results.json` contain client email addresses and are gitignored. Don't commit them.

## Configuration
These are constants at the top of `index.js`.

| Constant | What it does |
| --- | --- |
| `INPUT_FILE` | Input list, relative to this folder. Defaults to `"submissions.json"`. |
| `TO_OVERRIDE` | Sends every email to this address instead of the real recipients. `cc` and `bcc` are dropped, and nothing is written to `results.json`. `null` sends to the real recipients. |
| `ONLY` | Processes only this submission ID from `INPUT_FILE`. `null` processes every submission. |
| `CUSTOM_MESSAGE_HTML` | HTML inserted above the original message body. Set it to `""` to send the email exactly as originally configured. |
| `DEFAULT_FROM_NAME` / `DEFAULT_FROM_ADDRESS` | Fallback sender when a form email has no `from`, matching TruSpeed's email adapter. The address is also the fallback `to`, the same as the plugin. |
| `DELAY_BETWEEN_SENDS_MS` | Pause between SendGrid calls. Defaults to `500`. |

## results.json
There's one entry per email, keyed `<submissionId>:<emailIndex>`, where `emailIndex` is the email's position in the form's `emails[]`. Each entry holds everything sent to SendGrid except the message body. Fields that were empty are stored as `null`.

```json
"6745...:0": {
  "status": "sent",
  "submissionId": "6745...",
  "tenantSlug": "acme",
  "emailIndex": 0,
  "to": ["client@example.com"],
  "cc": null,
  "bcc": ["audit@example.com"],
  "from": "Acme <hello@acme.com>",
  "replyTo": "Acme <hello@acme.com>",
  "subject": "Thanks for reaching out",
  "statusCode": 202,
  "messageId": "abc123...",
  "at": "2026-11-24T18:28:53.970Z"
}
```

- Failed sends have `"status": "failed"` and an `error` field in place of `statusCode` and `messageId`.
- A submission that couldn't be fetched or didn't pass the organization check gets a single `<submissionId>:fetch` entry. It's removed automatically once a later run fetches that submission successfully.
- `messageId` is SendGrid's `x-message-id`. Use it to cross-check each email in SendGrid's Activity feed.
- `results.json` is written to `results.json.tmp` first and then renamed into place, so an interrupted run can't leave it empty or half-written.
- If SendGrid accepts an email but saving it to `results.json` fails, the script prints a 🛑 message with the email's key and message ID, then stops so nothing else is sent. Before rerunning, add that key to `results.json` with `"status": "sent"` or remove the submission from the input file. Otherwise that email will be sent again.

## Notes
- **Current form settings are used.** Emails are built from each form's email settings as they are now, not as they were when the submission came in.
- **Subjects are HTML-escaped.** Submitted values are HTML-escaped wherever they're filled in, subjects included, so a name like `Jo <b>` shows as `Jo &lt;b&gt;` in the subject line. TruSpeed does the same.
- **`beforeEmail` isn't called.** TruSpeed's `beforeEmail` hook only records telemetry and doesn't change the emails.
- **Why the helpers are imported by file path.** The plugin doesn't export its email helpers, and its `package.json` `exports` map blocks importing them by package name. `helpers/buildEmails.js` imports them directly from `node_modules/@payloadcms/plugin-form-builder/dist/utilities/`.
