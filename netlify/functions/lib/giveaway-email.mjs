import gameMail from './game-manage-email.js';
import { openGiveawayPrize } from './giveaway-prizes.mjs';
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

export function sendGiveawayClaimCode({ to, code, challengeId }, sendEmail = gameMail.sendEmail) {
  const instructions = 'Enter this one-time code on the GlitchRealm claim page you already opened. It verifies access to your winner email before any private prize details or claim actions are available.';
  const expiry = 'Valid for up to 10 minutes. For unclaimed prizes, the existing claim deadline still applies.';
  const privacy = 'Do not share this code. If you did not request it, ignore this email; no prize has been claimed by this request.';
  return send({
    to, subject: 'Your GlitchRealm prize access code', idempotencyKey: `giveaway-claim-code/${challengeId}`,
    html: template('Verify prize access', 'Use this one-time code to access your giveaway prize.', `
      <p style="${BODY_COPY}">${instructions}</p>
      <div style="margin:24px 0;padding:18px 22px;background:#f1f8f8;border:1px solid #d6e8e8;border-radius:10px">
        <p style="margin:0;color:#075959;font-size:14px;font-weight:700">Prize access code</p>
        <p dir="ltr" style="margin:8px 0;color:#142136;font-size:36px;letter-spacing:.16em;font-weight:700">${escapeHtml(code)}</p>
        <p style="margin:0;${SMALL_COPY}">${expiry}</p>
      </div><p style="${SMALL_COPY}">${privacy}</p>`),
    text: `${instructions}\n\nPrize access code: ${code}\n${expiry}\n\n${privacy}${legalText}`,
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

export function renderGiveawayInvitation(job, { preview = false } = {}) {
  const heading = job.invitation?.heading || 'Your prize is waiting';
  const message = job.invitation?.message || `You were selected for ${job.title}.`;
  const deadline = `Claim ${job.prize} before ${new Date(job.expiresAt.toMillis()).toISOString()}.`;
  const privacy = 'Keep this invitation private. A one-time code sent to your verified entry email is also required to access or claim your prize.';
  const url = preview ? null : `${SITE}/claim-prize#${job.token}`;
  const link = url
    ? `<a style="${LINK_STYLE}" href="${url}">Claim your prize</a>`
    : `<span style="${LINK_STYLE}">Claim your prize</span>`;
  const html = template(heading, heading, `
      <p style="${BODY_COPY};white-space:pre-wrap">${escapeHtml(message)}</p>
      <p style="${BODY_COPY};margin-top:12px">${escapeHtml(deadline)} ${privacy}</p>
      <p style="margin:24px 0 0">${link}</p>`);
  return {
    from: FROM,
    subject: job.invitation?.subject || 'Claim your GlitchRealm giveaway prize',
    html: preview ? html.replace(/\shref="[^"]*"/g, '') : html,
    text: `${message}\n\n${deadline} ${privacy}\n\n${url || '[Private claim link added when sent]'}${legalText}`,
  };
}

export function sendGiveawayPrizeMail(job, id, sendEmail = gameMail.sendEmail,
  vaultKey = process.env.GLITCHREALM_GIVEAWAY_VAULT_KEY) {
  const deliveryJob = job.kind === 'prize' && job.reward
    ? { ...job, secret: openGiveawayPrize(job.reward, vaultKey) } : job;
  const delivery = job.kind === 'invitation' ? renderGiveawayInvitation(job) : renderPrizeDelivery(deliveryJob);
  return send({ ...delivery, to: job.to, idempotencyKey: `giveaway-${job.kind}/${id}` }, sendEmail);
}

function renderPrizeDelivery(job) {
  const heading = 'Your GlitchRealm prize';
  const url = giveawayUrl(job.slug);
  const copy = `Your claim for ${job.title} is complete. Your prize: ${job.prize}.`;
  const secret = job.secret;
  return {
    subject: 'Your GlitchRealm giveaway prize delivery',
    html: template(heading, heading, `
      <p style="${BODY_COPY}">${escapeHtml(copy)}</p>
      ${secret ? `<div style="margin:24px 0;padding:20px;border:1px solid #d6e8e8;background:#f1f8f8;white-space:pre-wrap;${BODY_COPY}">${escapeHtml(secret)}</div>` : ''}
      <p style="margin:24px 0 0"><a style="${LINK_STYLE}" href="${url}">View giveaway</a></p>`),
    text: `${copy}${secret ? `\n\n${secret}` : ''}\n\n${url}${legalText}`,
  };
}
