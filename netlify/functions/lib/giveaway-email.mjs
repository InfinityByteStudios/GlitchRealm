import gameMail from './game-manage-email.js';
import { SITE, LEGAL, giveawayUrl } from '../../../js/giveaway-model.mjs';

export const FROM = 'GlitchRealm Giveaways <giveaways@glitchrealm.ca>';
const LOGO = `${SITE}/assets/favicon-192.png`;

export function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (char) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[char]);
}

const LINK_STYLE = 'color:#075959;text-decoration:underline';
const BODY_COPY = 'margin:0;color:#384457;font-size:16px;line-height:25px;overflow-wrap:anywhere';
const SMALL_COPY = 'color:#4e5f71;font-size:14px;line-height:22px';

function template(heading, preview, content) {
  return `<!doctype html>
  <html lang="en">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>${escapeHtml(heading)} | GlitchRealm Giveaways</title>
    <style>
      @media only screen and (max-width: 480px) {
        .gr-gutter { padding-left: 24px !important; padding-right: 24px !important; }
        .gr-heading { font-size: 32px !important; line-height: 37px !important; }
      }
    </style>
  </head>
  <body bgcolor="#ffffff" style="margin:0;padding:0;background-color:#ffffff">
    <div style="display:none;max-height:0;max-width:0;overflow:hidden;opacity:0;mso-hide:all">${escapeHtml(preview)}</div>
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" bgcolor="#ffffff" style="background-color:#ffffff">
      <tr><td align="center">
        <!--[if mso]><table role="presentation" width="600" align="center" cellspacing="0" cellpadding="0" border="0"><tr><td><![endif]-->
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0"
          style="max-width:600px;background-color:#ffffff;color:#142136;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Arial,sans-serif">
          <tr><td class="gr-gutter" style="padding:35px 40px 0">
            <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="border-bottom:1px solid #dce5ea">
              <tr>
                <td width="44" valign="middle" style="padding:0 0 24px">
                  <img src="${LOGO}" width="32" height="32" alt="" style="display:block;width:32px;height:32px;border:0">
                </td>
                <td valign="middle" style="padding:0 0 24px;font-size:16px;line-height:22px;font-weight:700">
                  <a href="${SITE}/giveaways" style="color:#142136;text-decoration:none">GlitchRealm Giveaways</a>
                </td>
              </tr>
            </table>
          </td></tr>
          <tr><td class="gr-gutter" style="padding:36px 40px 32px">
            <h1 class="gr-heading" style="margin:0 0 14px;color:#142136;font-size:38px;line-height:43px;letter-spacing:-0.7px;font-weight:700">${escapeHtml(heading)}</h1>
            ${content}
          </td></tr>
          <tr><td class="gr-gutter" style="padding:0 40px 36px">
            <p style="margin:0;border-top:1px solid #dce5ea;padding:18px 0 0;font-size:13px;line-height:24px">
              <a style="${LINK_STYLE};display:inline-block;margin-right:16px" href="${SITE}">GlitchRealm</a>
              <a style="${LINK_STYLE};display:inline-block;margin-right:16px" href="${LEGAL}">Legal Center</a>
              <a style="${LINK_STYLE};display:inline-block" href="${LEGAL}privacy-policy">Privacy Policy</a>
            </p>
          </td></tr>
        </table>
        <!--[if mso]></td></tr></table><![endif]-->
      </td></tr>
    </table>
  </body>
  </html>`;
}

const legalText = `\n\nGlitchRealm: ${SITE}\nLegal Center: ${LEGAL}\nPrivacy Policy: ${LEGAL}privacy-policy`;
const send = (message, sendEmail) => sendEmail({
  ...message, from: FROM, signal: AbortSignal.timeout(6000),
});

export function sendGiveawayCode({ to, slug, title, code, challengeId }, sendEmail = gameMail.sendEmail) {
  const url = giveawayUrl(slug);
  return send({
    to, subject: 'Your GlitchRealm giveaway verification code',
    idempotencyKey: `giveaway-code/${challengeId}`,
    html: template('Verify your email', 'Use this one-time code to finish entering the giveaway.', `
      <p style="${BODY_COPY}">Enter this code on the
        <a style="${LINK_STYLE}" href="${url}">giveaway page</a> to finish entering <strong style="color:#142136">${escapeHtml(title)}</strong>.</p>
      <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="margin:24px 0">
        <tr><td bgcolor="#f1f8f8" style="padding:18px 22px;background-color:#f1f8f8;border:1px solid #d6e8e8;border-radius:10px">
          <p style="margin:0;color:#075959;font-size:14px;line-height:20px;font-weight:700">Verification code</p>
          <p dir="ltr" style="margin:5px 0 3px;color:#142136;font-size:36px;line-height:44px;letter-spacing:0.16em;font-weight:700;font-variant-numeric:tabular-nums">${escapeHtml(code)}</p>
          <p style="margin:0;${SMALL_COPY}">This code expires in 10 minutes.</p>
        </td></tr>
      </table>
      <p style="margin:0;${SMALL_COPY}">If you didn’t request this code, you can ignore this email.</p>`),
    text: `To enter ${title}, enter ${code} at ${url}. It expires in 10 minutes.\nIf you didn't request this, ignore this email.${legalText}`,
  }, sendEmail);
}

export function sendGiveawayConfirmation({ to, slug, title, prize, provider, closesAt }, id, sendEmail = gameMail.sendEmail) {
  const url = giveawayUrl(slug);
  const closing = new Intl.DateTimeFormat('en', {
    year: 'numeric', month: 'long', day: 'numeric',
    hour: 'numeric', minute: '2-digit', timeZone: 'UTC', timeZoneName: 'short',
  }).format(closesAt.toMillis());
  const next = 'After entries close, check the giveaway page for draw updates and any approved winner announcement. See the official rules there for details.';
  return send({
    to, subject: 'Your GlitchRealm giveaway entry is confirmed',
    idempotencyKey: `giveaway-entry/${id}`,
    html: template('Your entry is confirmed', 'Your verified giveaway entry has been recorded.', `
      <p style="${BODY_COPY}">Your verified entry for <strong style="color:#142136">${escapeHtml(title)}</strong> has been recorded.</p>
      <table width="100%" cellspacing="0" cellpadding="0" border="0" aria-label="Giveaway details" style="margin:24px 0;border-bottom:1px solid #dce5ea;table-layout:fixed">
        ${[['Prize', prize], ['Provided by', provider], ['Closes', closing]].map(([label, value]) => `
        <tr>
          <th scope="row" align="left" valign="top" width="106"
            style="padding:11px 10px 11px 0;border-top:1px solid #dce5ea;${SMALL_COPY};font-weight:400">${label}</th>
          <td valign="top" style="padding:11px 0;border-top:1px solid #dce5ea;color:#142136;font-size:15px;line-height:22px;font-weight:600;overflow-wrap:anywhere">${escapeHtml(value)}</td>
        </tr>`).join('')}
      </table>
      <p style="${BODY_COPY}">${next}</p>
      <table role="presentation" cellspacing="0" cellpadding="0" border="0" style="margin-top:24px">
        <tr><td bgcolor="#075959" style="background-color:#075959;border-radius:8px;mso-padding-alt:12px 18px">
          <a href="${url}" style="display:inline-block;border:1px solid #075959;border-radius:8px;background-color:#075959;color:#ffffff;padding:12px 18px;font-size:15px;line-height:20px;font-weight:700;text-decoration:none">View giveaway</a>
        </td></tr>
      </table>`),
    text: `Your verified entry for ${title} has been recorded.\nPrize: ${prize}\nProvided by: ${provider}\nCloses: ${closing}\n\n${next}\n${url}${legalText}`,
  }, sendEmail);
}
