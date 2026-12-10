'use strict';
/**
 * Sends one-time codes (account verification, password reset) by email or SMS.
 *
 *   Email: RESEND_API_KEY + MAIL_FROM            (https://resend.com)
 *   SMS:   TWILIO_ACCOUNT_SID + TWILIO_AUTH_TOKEN + TWILIO_FROM_NUMBER   (https://twilio.com)
 *
 * With no provider set up, codes cannot reach the person. Outside production the code is
 * then returned as a "preview" so the app can be tried locally. In production that only
 * happens when ALLOW_CODE_PREVIEW=true (demos); otherwise sending fails with NOT_CONFIGURED.
 */

const DEFAULT_COUNTRY_CODE = String(process.env.SMS_DEFAULT_COUNTRY_CODE || '27').replace(/\D/g, '');

function emailReady() {
  return Boolean(process.env.RESEND_API_KEY && process.env.MAIL_FROM);
}
function smsReady() {
  return Boolean(process.env.TWILIO_ACCOUNT_SID && process.env.TWILIO_AUTH_TOKEN && process.env.TWILIO_FROM_NUMBER);
}
function previewAllowed() {
  return process.env.NODE_ENV !== 'production' || process.env.ALLOW_CODE_PREVIEW === 'true';
}

/**
 * Which channels can be offered. Email: a provider, or preview mode.
 * SMS is switched off until Twilio is set up (email is used for verification for now).
 */
function channels() {
  return { email: emailReady() || previewAllowed(), sms: smsReady() };
}

/** "082 123 4567" → "+27821234567". Returns null when it cannot be an international number. */
function toE164(phone) {
  const raw = String(phone || '').trim();
  let digits = raw.replace(/\D/g, '');
  if (!digits) return null;
  if (raw.startsWith('+')) return digits.length >= 9 && digits.length <= 15 ? `+${digits}` : null;
  if (digits.startsWith('00')) digits = digits.slice(2);
  else if (digits.startsWith('0')) digits = DEFAULT_COUNTRY_CODE + digits.slice(1);
  return digits.length >= 9 && digits.length <= 15 ? `+${digits}` : null;
}

function maskEmail(email) {
  const [name, domain] = String(email || '').split('@');
  if (!domain) return '***';
  return `${name.slice(0, 1)}${'*'.repeat(Math.max(2, Math.min(name.length - 1, 6)))}@${domain}`;
}
function maskPhone(phone) {
  const digits = String(phone || '').replace(/\D/g, '');
  return digits.length >= 4 ? `••• ••• ${digits.slice(-4)}` : '•••';
}

const PURPOSE_TEXT = {
  verify: { subject: 'Verify your JJKhozatech account', line: 'Your JJKhozatech verification code is' },
  reset: { subject: 'Reset your JJKhozatech password', line: 'Your JJKhozatech password reset code is' },
};

function notConfigured(channel) {
  const err = new Error(`${channel === 'sms' ? 'SMS' : 'Email'} sending is not set up on this server.`);
  err.code = 'NOT_CONFIGURED';
  return err;
}

async function sendEmail(to, purpose, code) {
  const text = PURPOSE_TEXT[purpose] || PURPOSE_TEXT.verify;
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      from: process.env.MAIL_FROM,
      to: [to],
      subject: text.subject,
      text: `${text.line} ${code}.\n\nIt expires in 10 minutes. If you did not ask for this, you can ignore this email.`,
    }),
  });
  if (!res.ok) throw new Error(`Email provider answered ${res.status}.`);
}

async function sendSms(to, purpose, code) {
  const text = PURPOSE_TEXT[purpose] || PURPOSE_TEXT.verify;
  const sid = process.env.TWILIO_ACCOUNT_SID;
  const auth = Buffer.from(`${sid}:${process.env.TWILIO_AUTH_TOKEN}`).toString('base64');
  const res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(sid)}/Messages.json`, {
    method: 'POST',
    headers: { Authorization: `Basic ${auth}`, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ To: to, From: process.env.TWILIO_FROM_NUMBER, Body: `${text.line} ${code}. It expires in 10 minutes.` }),
  });
  if (!res.ok) throw new Error(`SMS provider answered ${res.status}.`);
}

/**
 * Sends a code to a user. Returns { channel, sentTo, previewCode } where previewCode is only set
 * when no provider is configured and preview mode is allowed.
 */
async function sendCode({ channel, user, code, purpose = 'verify' }) {
  if (channel === 'sms') {
    const to = toE164(user.phoneNumber);
    if (!to) {
      const err = new Error('The phone number on this account cannot receive SMS.');
      err.code = 'BAD_PHONE';
      throw err;
    }
    if (smsReady()) {
      await sendSms(to, purpose, code);
      return { channel, sentTo: maskPhone(user.phoneNumber), previewCode: null };
    }
    if (!previewAllowed()) throw notConfigured('sms');
    console.log(`[code preview] ${purpose} code for ${maskPhone(user.phoneNumber)}: ${code}`);
    return { channel, sentTo: maskPhone(user.phoneNumber), previewCode: code };
  }
  if (emailReady()) {
    await sendEmail(user.email, purpose, code);
    return { channel: 'email', sentTo: maskEmail(user.email), previewCode: null };
  }
  if (!previewAllowed()) throw notConfigured('email');
  console.log(`[code preview] ${purpose} code for ${maskEmail(user.email)}: ${code}`);
  return { channel: 'email', sentTo: maskEmail(user.email), previewCode: code };
}

module.exports = { sendCode, channels, toE164, maskEmail, maskPhone, emailReady, smsReady };
