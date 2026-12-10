#!/usr/bin/env node
'use strict';
/**
 * Fails when a credential is committed: scans every file git tracks (plus staged new files)
 * for keys, tokens and filled-in secret settings. Run with `npm run check:secrets`; CI runs it
 * on every pull request. Values belong in .env (local) or GitHub Secrets (staging).
 */
const { execFileSync } = require('child_process');
const fs = require('fs');

const RULES = [
  ['Private key', /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  ['JSON Web Token (e.g. a Supabase service-role key)', /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/],
  ['Supabase secret key', /\bsb_secret_[A-Za-z0-9_-]{10,}/],
  ['Google API key', /\bAIza[0-9A-Za-z_-]{35}\b/],
  ['Resend API key', /\bre_[A-Za-z0-9]{8,}_[A-Za-z0-9]{10,}/],
  ['GitHub token', /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{40,})/],
  ['AWS access key', /\bAKIA[0-9A-Z]{16}\b/],
  ['Twilio API key', /\bSK[0-9a-f]{32}\b/],
  ['Slack token', /\bxox[baprs]-[A-Za-z0-9-]{10,}/],
  ['Database URL with a password', /\bpostgres(?:ql)?:\/\/[^:\s/]+:[^@\s]{6,}@/],
  // A secret setting written out with a value, e.g. JWT_SECRET=abc123 (placeholders like <...> are fine).
  ['Secret setting with a value', /^\s*(?:export\s+)?[A-Z0-9_]*(?:SECRET|PASSWORD|SERVICE_ROLE_KEY|API_KEY|AUTH_TOKEN|APP_PASSWORD)[A-Z0-9_]*\s*=\s*(?!\s*$)(?!\s*["']?\s*["']?\s*$)(?!\s*["']?(?:<|\$\{|\$\{\{|changeme|your[-_]))\S+/m],
];

// Lock files and test fixtures hold hashes and fake values, not secrets.
const SKIP = [/^package-lock\.json$/, /^bun\.lock$/, /(^|\/)node_modules\//, /\.(png|jpe?g|gif|webp|ico|pdf|svg|woff2?)$/i];
// Files that may mention setting names with values on purpose (tests use made-up values).
const SETTING_RULE_SKIP = [/^tests\//, /^scripts\/check-secrets\.js$/, /^\.github\/workflows\//];

function trackedFiles() {
  const out = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { encoding: 'utf8' });
  return out.split('\0').filter(Boolean);
}

const problems = [];
for (const file of trackedFiles()) {
  if (SKIP.some((re) => re.test(file)) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) continue;
  const text = fs.readFileSync(file, 'utf8');
  if (text.includes('\0')) continue; // binary
  const lines = text.split(/\r?\n/);
  for (const [name, re] of RULES) {
    if (name === 'Secret setting with a value' && SETTING_RULE_SKIP.some((s) => s.test(file))) continue;
    lines.forEach((line, i) => {
      if (re.test(line)) problems.push(`${file}:${i + 1}  ${name}`);
    });
  }
}

if (problems.length) {
  console.error('Possible credentials found in the repository. Move them to .env or GitHub Secrets:\n');
  for (const p of problems) console.error(`  ${p}`);
  process.exit(1);
}
console.log('No credentials found in tracked files.');
