/**
 * Fetches a form submission from TruSpeed with its form populated (depth=1),
 * so form.emails[] comes back with it. Read-only (GET).
 */
export async function fetchSubmission({ baseUrl, plToken, tenantSlug, submissionId }) {
  const endpoint = `${baseUrl}/${tenantSlug}/api/form-submissions/${encodeURIComponent(submissionId)}?depth=1`;

  const res = await fetch(endpoint, {
    headers: {
      Authorization: `users API-Key ${plToken}`,
    },
  });

  if (!res.ok) {
    throw new Error(`${res.status} ${res.statusText} for ${endpoint}: ${await res.text()}`);
  }

  const submission = await res.json();

  // Guard against a wrong ID/slug pairing in the input file.
  const actualSlug =
    typeof submission?.tenant === "object" ? submission.tenant?.slug : submission?.tenant;
  if (actualSlug !== tenantSlug) {
    throw new Error(`Tenant mismatch: expected "${tenantSlug}", got "${actualSlug}"`);
  }

  return submission;
}
