// Address formatting mirrors TruSpeed's SendGrid adapter (src/email/sendgridAdapter.ts).

function toAddressArray(value) {
  if (!value) return [];
  if (Array.isArray(value)) return value;
  return String(value)
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);
}

// SendGrid accepts an array of recipients for to/cc/bcc.
function toList(value) {
  const list = toAddressArray(value);
  return list.length ? list : undefined;
}

// SendGrid only accepts a single address for from/replyTo.
function toSingle(value) {
  return toAddressArray(value)[0];
}

/**
 * Converts a built email into the payload @sendgrid/mail expects.
 * With toOverride set, all mail goes to that address and cc/bcc are dropped.
 */
export function toSendGridData({ email, toOverride, defaultFrom }) {
  return {
    to: toList(toOverride ?? email.to),
    cc: toOverride ? undefined : toList(email.cc),
    bcc: toOverride ? undefined : toList(email.bcc),
    from: toSingle(email.from) ?? defaultFrom,
    replyTo: toSingle(email.replyTo),
    subject: email.subject,
    html: email.html,
  };
}
