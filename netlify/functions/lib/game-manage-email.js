// Sends transactional email through Resend for the "Manage This Game" flow
// (verification codes and update-request decisions). The GlitchRealm site
// has no other transactional email sender; Resend was connected specifically
// for this feature.

const FROM = 'GlitchRealm <no-reply@glitchrealm.ca>';

async function sendEmail({ to, subject, html, text, from = FROM, idempotencyKey, signal }) {
  const apiKey = process.env.RESEND_API_KEY;
  if (!apiKey) throw new Error('RESEND_API_KEY is not configured');
  const resp = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
      ...(idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {}),
    },
    body: JSON.stringify({ from, to: [to], subject, html, text }),
    signal,
  });
  if (!resp.ok) {
    const body = await resp.text().catch(() => '');
    throw new Error(`Resend send failed (${resp.status}): ${body.slice(0, 300)}`);
  }
  return resp.json();
}

function escapeHtml(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function wrapEmail(title, bodyHtml) {
  return `<!doctype html><html><body style="margin:0;padding:0;background:#0b0b0f;font-family:Arial,Helvetica,sans-serif;">
    <div style="max-width:520px;margin:0 auto;padding:32px 24px;color:#eef4f6;">
      <div style="font-weight:800;letter-spacing:.08em;color:#19e6e6;font-size:13px;text-transform:uppercase;margin-bottom:18px;">GlitchRealm</div>
      <h1 style="font-size:20px;margin:0 0 16px;color:#fff;">${escapeHtml(title)}</h1>
      ${bodyHtml}
      <p style="margin-top:32px;font-size:12px;color:#8891a0;">This is an automated message about a game listed on GlitchRealm. If you did not expect it, you can ignore it.</p>
    </div>
  </body></html>`;
}

async function sendVerificationCodeEmail({ to, gameTitle, code }) {
  const html = wrapEmail('Verify you manage this game', `
    <p style="font-size:15px;line-height:1.6;color:#cdd6dd;">Someone requested access to manage <strong style="color:#fff;">${escapeHtml(gameTitle)}</strong> on GlitchRealm using this email address.</p>
    <p style="font-size:15px;line-height:1.6;color:#cdd6dd;">Enter this code to continue. It expires in 10 minutes.</p>
    <div style="font-size:32px;font-weight:800;letter-spacing:.3em;color:#19e6e6;margin:20px 0;text-align:center;">${escapeHtml(code)}</div>
    <p style="font-size:13px;color:#8891a0;">If you didn't request this, you can safely ignore this email.</p>
  `);
  const text = `Someone requested access to manage "${gameTitle}" on GlitchRealm using this email address.\n\nVerification code: ${code}\n\nIt expires in 10 minutes. If you didn't request this, ignore this email.`;
  return sendEmail({ to, subject: `${code} is your GlitchRealm verification code`, html, text });
}

const DECISION_COPY = {
  approved: { label: 'approved', lead: 'Your proposed changes have been approved and are now live.' },
  rejected: { label: 'rejected', lead: 'Your proposed changes were not approved.' },
  revisions_requested: { label: 'sent back for revisions', lead: 'The admin team would like some changes before approving your update.' },
};

async function sendDecisionEmail({ to, gameTitle, decision, note }) {
  const copy = DECISION_COPY[decision] || { label: decision, lead: 'Your update request status has changed.' };
  const noteHtml = note
    ? `<div style="margin-top:18px;padding:14px 16px;background:rgba(255,255,255,.04);border-left:3px solid #ff2a8a;font-size:14px;color:#cdd6dd;">${escapeHtml(note)}</div>`
    : '';
  const html = wrapEmail(`Your update to "${gameTitle}" was ${copy.label}`, `
    <p style="font-size:15px;line-height:1.6;color:#cdd6dd;">${escapeHtml(copy.lead)}</p>
    ${noteHtml}
  `);
  const text = `Your update request for "${gameTitle}" was ${copy.label}.\n${copy.lead}${note ? `\n\nNote from the admin team:\n${note}` : ''}`;
  return sendEmail({ to, subject: `Update on "${gameTitle}": ${copy.label}`, html, text });
}

module.exports = { sendEmail, sendVerificationCodeEmail, sendDecisionEmail };
