'use strict';
/**
 * Sends one-time codes (account verification, password reset) by email or SMS.
 *
 *   Email, one of:
 *     - Resend:  RESEND_API_KEY + MAIL_FROM                         (https://resend.com, needs your own domain)
 *     - Gmail:   GMAIL_USER + GMAIL_APP_PASSWORD                    (a Gmail address with a Google app password)
 *     - SMTP:    SMTP_HOST + SMTP_USER + SMTP_PASS (+ SMTP_PORT, MAIL_FROM)   (any other mail server)
 *   SMS:   TWILIO_ACCOUNT_SID + TWILIO_AUTH_TOKEN + TWILIO_FROM_NUMBER   (https://twilio.com)
 *
 * With no provider set up, codes cannot reach the person. Outside production the code is
 * then returned as a "preview" so the app can be tried locally. In production that only
 * happens when ALLOW_CODE_PREVIEW=true (demos); otherwise sending fails with NOT_CONFIGURED.
 */

const DEFAULT_COUNTRY_CODE = String(process.env.SMS_DEFAULT_COUNTRY_CODE || '27').replace(/\D/g, '');

function resendReady() {
  return Boolean(process.env.RESEND_API_KEY && process.env.MAIL_FROM);
}

/** Gmail (GMAIL_USER + GMAIL_APP_PASSWORD) or any SMTP server (SMTP_HOST + SMTP_USER + SMTP_PASS). */
function smtpSettings() {
  const env = process.env;
  if (env.GMAIL_USER && env.GMAIL_APP_PASSWORD) {
    return {
      host: 'smtp.gmail.com', port: 465, secure: true,
      user: env.GMAIL_USER.trim(),
      // Google shows app passwords in groups of four ("abcd efgh ijkl mnop"); spaces are not part of it.
      pass: env.GMAIL_APP_PASSWORD.replace(/\s+/g, ''),
      // Gmail always sends from the signed-in address, so only the display name can change.
      from: `${(env.MAIL_FROM_NAME || 'JJKhozatech').replace(/[<>"]/g, '')} <${env.GMAIL_USER.trim()}>`,
    };
  }
  if (env.SMTP_HOST && env.SMTP_USER && env.SMTP_PASS) {
    const port = Number(env.SMTP_PORT) || 587;
    return { host: env.SMTP_HOST, port, secure: port === 465, user: env.SMTP_USER, pass: env.SMTP_PASS, from: env.MAIL_FROM || env.SMTP_USER };
  }
  return null;
}

function emailReady() {
  return resendReady() || Boolean(smtpSettings()) || Boolean(testTransport);
}

let transport = null;
let transportKey = '';
let testTransport = null;
function mailTransport(settings) {
  if (testTransport) return testTransport;
  const key = `${settings.host}:${settings.port}:${settings.user}`;
  if (!transport || transportKey !== key) {
    const nodemailer = require('nodemailer');
    transport = nodemailer.createTransport({
      host: settings.host, port: settings.port, secure: settings.secure,
      auth: { user: settings.user, pass: settings.pass },
      connectionTimeout: 10000, greetingTimeout: 10000, socketTimeout: 15000,
    });
    transportKey = key;
  }
  return transport;
}
/** Tests only: replace the mail server with an object that has sendMail(message). Pass null to undo. */
function useTestTransport(fake) {
  testTransport = fake;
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

function emailBody(purpose, code) {
  const text = PURPOSE_TEXT[purpose] || PURPOSE_TEXT.verify;
  return {
    subject: text.subject,
    text: `${text.line} ${code}.\n\nIt expires in 10 minutes. If you did not ask for this, you can ignore this email.`,
    html: `<div style="font-family:Arial,sans-serif;font-size:15px;color:#1f2f29;line-height:1.5">`
      + `<p>${text.line}</p>`
      + `<p style="font-size:28px;font-weight:bold;letter-spacing:6px;margin:12px 0;color:#183a2f">${code}</p>`
      + '<p>It expires in 10 minutes. If you did not ask for this, you can ignore this email.</p>'
      + '<p style="color:#6b7a73;font-size:13px">JJKhozatech Cloud Kitchen</p></div>',
  };
}

async function sendEmail(to, purpose, code) {
  const body = emailBody(purpose, code);
  const smtp = resendReady() ? null : smtpSettings();
  if (smtp || testTransport) {
    await mailTransport(smtp || {}).sendMail({ from: smtp ? smtp.from : 'JJKhozatech <test@localhost>', to, subject: body.subject, text: body.text, html: body.html });
    return;
  }
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      from: process.env.MAIL_FROM,
      to: [to],
      subject: body.subject,
      text: body.text,
      html: body.html,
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

module.exports = { sendCode, channels, toE164, maskEmail, maskPhone, emailReady, smsReady, useTestTransport };
