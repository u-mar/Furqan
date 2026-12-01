import { APP_NAME } from '@/lib/app-brand'

/**
 * The "your password was changed" email (app/api/auth/password/change), sent so that someone whose
 * account was changed without them hears of it at once. Built like the reset email
 * (lib/reset-password-email.ts): tables and inline styles, which every mail app understands.
 */

const PAGE = '#eef1ef'
const CARD = '#ffffff'
const RULE = '#e3e8e5'
const INK = '#1b201e'
const TEXT = '#3b4440'
const MUTED = '#6b736f'
const FONT = "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif"

export function passwordChangedEmail(opts: {
  name: string
  /** When it was changed, written out for the reader (UTC). */
  when: string
  /** Where the logo is served from: the site itself. */
  origin: string
}): { subject: string; text: string; html: string } {
  const first = opts.name.split(' ')[0] || ''
  const subject = `Your ${APP_NAME} password was changed`
  const greeting = first ? `Assalamu alaikum ${first},` : 'Assalamu alaikum,'
  const lead = `The password for your ${APP_NAME} account was changed on ${opts.when}.`
  const yours = 'If this was you, there is nothing more to do.'
  const notYours = `If it wasn't you, open ${APP_NAME}, tap "Forgot password?" on the sign-in screen to choose a new one at once, and reply to this email so we can help.`

  const text = [greeting, '', lead, '', yours, '', notYours, '', `${APP_NAME} · qurannaba.com`].join('\n')

  const e = escapeHtml
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light">
<meta name="supported-color-schemes" content="light">
<title>${e(subject)}</title>
</head>
<body style="margin:0;padding:0;background:${PAGE};-webkit-text-size-adjust:100%">
<div style="display:none;max-height:0;overflow:hidden;opacity:0">${e(lead)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:${PAGE}">
<tr><td align="center" style="padding:40px 16px">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" align="center" style="max-width:480px;margin:0 auto">
    <tr><td align="center" style="padding-bottom:20px">
      <img src="${e(opts.origin)}/icons/icon-192" width="52" height="52" alt="${e(APP_NAME)}" style="display:block;border:0;border-radius:14px">
    </td></tr>
    <tr><td style="background:${CARD};border:1px solid ${RULE};border-radius:20px;padding:36px 32px;font-family:${FONT}">
      <h1 style="margin:0 0 18px;font-family:Georgia,'Times New Roman',serif;font-size:24px;line-height:1.25;font-weight:600;color:${INK}">Your password was changed</h1>
      <p style="margin:0 0 10px;font-size:15px;line-height:1.6;color:${TEXT}">${e(greeting)}</p>
      <p style="margin:0 0 16px;font-size:15px;line-height:1.6;color:${TEXT}">${e(lead)}</p>
      <p style="margin:0 0 16px;font-size:15px;line-height:1.6;color:${TEXT}">${e(yours)}</p>
      <div style="height:1px;background:${RULE};margin:0 0 16px;line-height:1px;font-size:1px">&nbsp;</div>
      <p style="margin:0;font-size:13.5px;line-height:1.6;color:${MUTED}">${e(notYours)}</p>
    </td></tr>
    <tr><td style="padding:22px 12px 0;font-family:${FONT};font-size:12.5px;line-height:1.55;color:${MUTED};text-align:center">
      <a href="https://qurannaba.com" target="_blank" style="color:${MUTED};text-decoration:none">${e(APP_NAME)} · qurannaba.com</a>
    </td></tr>
  </table>
</td></tr>
</table>
</body>
</html>`
  return { subject, text, html }
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string)
}
