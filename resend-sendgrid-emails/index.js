import sgMail from "@sendgrid/mail";
import * as dotenv from "dotenv";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { fetchSubmission } from "./helpers/fetchSubmission.js";
import { buildEmails } from "./helpers/buildEmails.js";
import { toSendGridData } from "./helpers/toSendGridData.js";
import { createResultsStore } from "./helpers/results.js";
dotenv.config({ path: path.resolve(process.cwd(), ".env.local") });

// Configuration
// List of submissions to resend, relative to this folder. Format: [{ "id": "<submissionId>", "tenantSlug": "<slug>" }]
const INPUT_FILE = "submissions.json";

// Send every email to this address instead of the real recipients; drops cc/bcc and skips results.json. null = real recipients.
const TO_OVERRIDE = null;

// Only process this one submission ID from INPUT_FILE. null = process every submission in the file.
const ONLY = null;

// HTML inserted above the original message body. "" = email is identical to the original.
const CUSTOM_MESSAGE_HTML =
  "<strong>Note: This is a resent form submission.</strong> An outage with our email provider on November 23 delayed this email notification. Your TruSpeed site & integrations kept running as normal, so if your forms connect to a CRM, this lead arrived there on time. Please check your CRM before following up.";

// Fallback sender when a form email has no "from" set. Matches TruSpeed's email adapter in payload.config.ts.
const DEFAULT_FROM_NAME = "Truvolv";
// Fallback sender address; also the fallback "to" when a form email has no recipient (same as the plugin).
const DEFAULT_FROM_ADDRESS = "no-reply@truspeed.io";

// Pause between SendGrid calls so a flaky API doesn't get hammered.
const DELAY_BETWEEN_SENDS_MS = 500;

// Production TruSpeed base URL.
const BASE_URL = "https://truspeed.io";

// Folder holding this script, its input file and results.
const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
// Per-email log of sent/failed status and SendGrid message IDs. Already-sent emails are skipped on rerun.
const RESULTS_PATH = path.join(SCRIPT_DIR, "results.json");
// Full path to INPUT_FILE (derived, no need to edit).
const INPUT_PATH = path.join(SCRIPT_DIR, INPUT_FILE);

// Validate env variables are set
const missingEnvVars = ["PROD_PL_TOKEN", "SENDGRID_API_KEY"].filter((name) => !process.env[name]);
if (missingEnvVars.length) {
  console.error(`Error: ${missingEnvVars.join(", ")} must be set in .env.local`);
  process.exit(1);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function main() {
  sgMail.setApiKey(process.env.SENDGRID_API_KEY);
  const results = createResultsStore(RESULTS_PATH);

  let submissions = JSON.parse(fs.readFileSync(INPUT_PATH, "utf8"));
  if (ONLY) submissions = submissions.filter((item) => item.id === ONLY);

  console.log(
    `${submissions.length} submission(s)` + (TO_OVERRIDE ? ` → all mail to ${TO_OVERRIDE}` : ""),
  );

  const counts = { sent: 0, skipped: 0, failed: 0 };

  for (const { id, tenantSlug } of submissions) {
    let emails;
    try {
      const submission = await fetchSubmission({
        baseUrl: BASE_URL,
        plToken: process.env.PROD_PL_TOKEN,
        tenantSlug,
        submissionId: id,
      });
      emails = await buildEmails({
        submission,
        customMessageHtml: CUSTOM_MESSAGE_HTML,
        defaultToAddress: DEFAULT_FROM_ADDRESS,
      });
      // Clear any earlier fetch failure for this submission. Test (override) runs never touch results.json.
      if (!TO_OVERRIDE) results.remove(`${id}:fetch`);
      if (!emails.length) console.warn(`\t${id}: form has no emails configured`);
    } catch (err) {
      console.error(`❌ ${id}: ${err.message}`);
      if (!TO_OVERRIDE) {
        results.record(`${id}:fetch`, { status: "failed", submissionId: id, tenantSlug, error: err.message });
      }
      counts.failed++;
      continue;
    }

    for (const email of emails) {
      const key = `${id}:${email.index}`;
      const data = toSendGridData({
        email,
        toOverride: TO_OVERRIDE,
        defaultFrom: `${DEFAULT_FROM_NAME} <${DEFAULT_FROM_ADDRESS}>`,
      });
      const label = `${id} [email ${email.index}] → ${data.to?.join(", ")}`;

      // Everything sent to SendGrid except the message body: to, cc, bcc, from, replyTo, subject.
      // Empty fields are stored as null so every entry has the same keys.
      const { html: _html, ...emailConfig } = data;
      const resultBase = {
        submissionId: id,
        tenantSlug,
        emailIndex: email.index,
        ...Object.fromEntries(Object.entries(emailConfig).map(([k, v]) => [k, v ?? null])),
      };

      // Only skip real sends that already succeeded; override (test) sends never count.
      if (!TO_OVERRIDE && results.get(key)?.status === "sent") {
        console.log(`\tskip ${label} (already sent ${results.get(key).at})`);
        counts.skipped++;
        continue;
      }

      // Only the SendGrid call is in this try, so a failure saving results.json is never
      // mistaken for a failed send.
      let response;
      try {
        [response] = await sgMail.send(data);
      } catch (err) {
        const detail = err?.response?.body?.errors?.[0]?.message ?? err.message;
        console.error(`❌ ${label}: ${detail}`);
        if (!TO_OVERRIDE) {
          results.record(key, { status: "failed", ...resultBase, error: detail });
        }
        counts.failed++;
        await sleep(DELAY_BETWEEN_SENDS_MS);
        continue;
      }

      const messageId = response?.headers?.["x-message-id"];
      console.log(`✅ ${label} (${response?.statusCode}, ${messageId})`);
      counts.sent++;

      if (!TO_OVERRIDE) {
        try {
          results.record(key, { status: "sent", ...resultBase, statusCode: response?.statusCode, messageId });
        } catch (err) {
          // SendGrid accepted this email but it isn't recorded, so a rerun would send it again.
          // Stop now so nothing else goes out before it's reconciled.
          console.error(
            `\n🛑 ${label} was SENT (SendGrid message ID ${messageId}) but could not be saved to results.json: ${err.message}`,
          );
          console.error(
            `Stopping. Before rerunning, add "${key}" to results.json with "status": "sent", or remove submission ${id} from ${INPUT_FILE}, or this email will be sent again.`,
          );
          console.log("\nStopped early.", counts);
          process.exit(1);
        }
      }

      await sleep(DELAY_BETWEEN_SENDS_MS);
    }
  }

  console.log("\nDone!", counts);
}

main().catch((error) => {
  console.error("Error resending emails:", error);
  process.exit(1);
});
