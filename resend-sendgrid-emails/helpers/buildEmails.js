// Payload's form builder plugin doesn't export its email helpers, and its package.json
// "exports" map blocks importing them by package name, so they're imported by file path.
// The plugin version in package.json must ALWAYS match live TruSpeed (see readme).
import { replaceDoubleCurlys } from "../../node_modules/@payloadcms/plugin-form-builder/dist/utilities/replaceDoubleCurlys.js";
import { serializeSlate } from "../../node_modules/@payloadcms/plugin-form-builder/dist/utilities/slate/serializeSlate.js";
import { serializeLexical } from "../../node_modules/@payloadcms/plugin-form-builder/dist/utilities/lexical/serializeLexical.js";

/**
 * Builds every email configured on the submission's form (form.emails[]).
 * Mirrors the plugin's own hook: dist/collections/FormSubmissions/hooks/sendEmail.js
 *
 * @returns {Promise<Array<{ index: number, to: string, cc: string, bcc: string, from: string, replyTo: string, subject: string, html: string }>>}
 */
export async function buildEmails({ submission, customMessageHtml, defaultToAddress }) {
  const form = submission?.form;
  if (!form || typeof form !== "object") {
    throw new Error("Submission's form was not populated (depth=1)");
  }
  if (!("emails" in form)) {
    throw new Error(`Form ${form.id} came back without an "emails" field`);
  }

  const emails = form.emails ?? [];

  // The plugin adds the submission ID so templates can use {{formSubmissionID}}.
  const submissionData = [
    ...(submission.submissionData ?? []),
    { field: "formSubmissionID", value: String(submission.id) },
  ];

  return Promise.all(
    emails.map(async (email, index) => {
      const { bcc, cc, emailFrom, emailTo, message, replyTo, subject } = email;

      // Plugin falls back to defaultToEmail (unset in TruSpeed) then the adapter's default from address.
      const to = replaceDoubleCurlys(emailTo || defaultToAddress, submissionData);
      const isLexical = message && !Array.isArray(message) && "root" in message;
      const body = isLexical
        ? await serializeLexical(message, submissionData)
        : serializeSlate(message, submissionData);

      return {
        index,
        to,
        cc: cc ? replaceDoubleCurlys(cc, submissionData) : "",
        bcc: bcc ? replaceDoubleCurlys(bcc, submissionData) : "",
        from: replaceDoubleCurlys(emailFrom, submissionData),
        replyTo: replaceDoubleCurlys(replyTo || emailFrom, submissionData),
        subject: replaceDoubleCurlys(subject, submissionData),
        html: `<div>${customMessageHtml}${body}</div>`,
      };
    }),
  );
}
