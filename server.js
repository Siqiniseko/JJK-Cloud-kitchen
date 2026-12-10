const fs = require('fs');
const path = require('path');
const multer = require('multer');

if (typeof process.loadEnvFile === 'function' && fs.existsSync(path.join(__dirname, '.env'))) {
  try {
    process.loadEnvFile(path.join(__dirname, '.env'));
  } catch {
    // Ignore malformed optional .env file; environment variables still apply
  }
}

const express = require('express');
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const repo = require('./src/db/repository');
const { SYSTEM_ROLES, MANAGEMENT_ROLES } = require('./src/domain/roles');
const { createManagementRouter } = require('./src/routes/management');
const { createAppRouter } = require('./src/routes/app');
const { createOrderingService } = require('./src/services/ordering');
const { seedDemo } = require('./src/db/seed');

const app = express();
const PORT = Number(process.env.PORT) || 3000;
const HOST = '0.0.0.0';

app.set('trust proxy', 1);
app.disable('x-powered-by');
app.use(express.json({ limit: '16kb' }));

const partnerDocumentUpload = multer({
  storage: multer.memoryStorage(),

  limits: {
    fileSize: 10 * 1024 * 1024,
    files: 7,
    fields: 20,
  },

  fileFilter: (req, file, callback) => {
    const allowedTypes = {
      ownerId: ['application/pdf', 'image/jpeg', 'image/png'],
      cipcCertificate: ['application/pdf', 'image/jpeg', 'image/png'],
      businessAddress: ['application/pdf', 'image/jpeg', 'image/png'],
      bankProof: ['application/pdf', 'image/jpeg', 'image/png'],
      coaCertificate: ['application/pdf', 'image/jpeg', 'image/png'],
      menu: ['application/pdf'],
      kitchenBanner: ['image/jpeg', 'image/png'],
    };

    const allowed = allowedTypes[file.fieldname];

    if (!allowed || !allowed.includes(file.mimetype)) {
      const err = new Error(`Invalid file type for ${file.fieldname}.`);
      err.code = 'BAD_DOCUMENT_TYPE';
      err.field = file.fieldname;
      return callback(err);
    }

    callback(null, true);
  },
}).fields([
  { name: 'ownerId', maxCount: 1 },
  { name: 'cipcCertificate', maxCount: 1 },
  { name: 'businessAddress', maxCount: 1 },
  { name: 'bankProof', maxCount: 1 },
  { name: 'coaCertificate', maxCount: 1 },
  { name: 'menu', maxCount: 1 },
  { name: 'kitchenBanner', maxCount: 1 },
]);

// Names and accepted formats as the applicant sees them on the sign-up form.
const PARTNER_DOCUMENT_RULES = {
  ownerId: 'Owner ID must be a PDF, JPG or PNG file.',
  cipcCertificate: 'CIPC certificate must be a PDF, JPG or PNG file.',
  businessAddress: 'Proof of business address must be a PDF, JPG or PNG file.',
  bankProof: 'Bank confirmation must be a PDF, JPG or PNG file.',
  coaCertificate: 'Certificate of acceptability must be a PDF, JPG or PNG file.',
  menu: 'Menu must be a PDF file.',
  kitchenBanner: 'Kitchen banner must be a JPG or PNG image.',
};

function handlePartnerDocumentUpload(req, res, next) {
  partnerDocumentUpload(req, res, (error) => {
    if (error) {
      const field = error.field || error.fieldName;
      const message = error.code === 'LIMIT_FILE_SIZE'
        ? 'Each document must be 10 MB or smaller.'
        : error.code === 'BAD_DOCUMENT_TYPE' && PARTNER_DOCUMENT_RULES[field]
          ? PARTNER_DOCUMENT_RULES[field]
          : 'One of the documents could not be uploaded. Check the files and try again.';
      return res.status(400).json({
        error: message,
        fieldErrors: field && PARTNER_DOCUMENT_RULES[field] ? { [field]: message } : undefined,
      });
    }

    next();
  });
}


// JWT signing key from environment or ephemeral in-memory secret
const JWT_SECRET =
  process.env.JWT_SECRET && process.env.JWT_SECRET.trim().length >= 32
    ? process.env.JWT_SECRET.trim()
    : crypto.randomBytes(32).toString('hex');
const JWT_DEFAULT_SECONDS = 60 * 60 * 24; // 24 hours
const JWT_REMEMBER_SECONDS = 60 * 60 * 24 * 7; // 7 days
const SESSION_COOKIE_NAME = 'jjk_session';
const RESET_CODE_TTL_MS = 10 * 60 * 1000; // 10 minutes
const RESET_MAX_ATTEMPTS = 5;
// Account verification: a 6-digit code by email or SMS before a self-registered account can sign in.
const VERIFY_CODE_TTL_MS = 10 * 60 * 1000;
const VERIFY_MAX_ATTEMPTS = 5;
const VERIFY_RESEND_COOLDOWN_MS = 60 * 1000;
const VERIFY_MAX_SENDS_PER_HOUR = 5;
const notify = require('./src/services/notify');

// Every role has its own page (HTML + CSS + JS).
const ROLE_DASHBOARD_ROUTES = Object.freeze({
  CENTRAL_OPERATIONS_MANAGER: '/Operations.html',
  ADMIN: '/admin.html',
  KITCHEN_MANAGER: '/Kitchen.html',
  KITCHEN_STAFF: '/Staff.html',
  CUSTOMER: '/Customer.html',
  FULFILMENT_OPERATOR: '/Driver.html',
  VIEWER_AUDITOR: '/Auditor.html',
});

const revokedTokens = new Map(); // jti -> expiryMs
const rateBuckets = new Map(); // ip -> { count, resetAt }

const EMAIL_PATTERN =
  /^(?:[A-Za-z0-9_'+\-]+\.)*[A-Za-z0-9_'+\-]*[A-Za-z0-9_+-]@(?:[A-Za-z0-9][A-Za-z0-9\-]*\.)+[A-Za-z]{2,}$/;
const PHONE_CHARS_PATTERN = /^[+]?[\d\s\-()]{7,25}$/;

const BLOCKED_FILES = new Set([
  '/server.js',
  '/package.json',
  '/package-lock.json',
  '/metadata.json',
  '/firebase-applet-config.json',
  '/firebase-blueprint.json',
  '/firestore.rules',
  '/firestore.rules.test.ts',
  '/security_spec.md',
  '/eslint.config.mjs',
  '/.env.example',
  '/Dockerfile',
  '/docker-compose.yml',
  '/.dockerignore',
]);

function hashResetCode(email, code) {
  return crypto
    .createHmac('sha256', JWT_SECRET)
    .update(`${email}:${code}`)
    .digest('hex');
}

function passwordError(password) {
  if (password.length < 8) return 'Use at least 8 characters.';
  if (password.length > 128) return 'Password must be 128 characters or fewer.';
  if (!/[A-Za-z]/.test(password) || !/\d/.test(password)) return 'Include at least one letter and one number.';
  return null;
}

function isValidPhoneNumber(phone) {
  if (!PHONE_CHARS_PATTERN.test(phone)) return false;
  const digitsOnly = phone.replace(/\D/g, '');
  return digitsOnly.length >= 9 && digitsOnly.length <= 15;
}

function checkRateLimit(req, res, next) {
  const now = Date.now();
  const key = req.ip || 'unknown';
  const entry = rateBuckets.get(key);
  if (!entry || now > entry.resetAt) {
    rateBuckets.set(key, { count: 1, resetAt: now + 60_000 });
    return next();
  }
  entry.count += 1;
  if (entry.count > 40) {
    return res.status(429).json({
      error: 'Too many authentication attempts. Please wait a minute and try again.',
    });
  }
  return next();
}

function parseCookies(cookieHeader) {
  const result = {};
  if (!cookieHeader || typeof cookieHeader !== 'string') return result;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) {
      try {
        result[key] = decodeURIComponent(val);
      } catch {
        result[key] = val;
      }
    }
  }
  return result;
}

function verifyCsrfForMutation(req, res, next) {
  const requestedWith = req.get('x-requested-with');
  if (requestedWith && requestedWith.trim().length > 0) {
    return next();
  }
  const origin = req.get('origin');
  const expectedHost = req.get('x-forwarded-host') || req.get('host');
  if (origin && expectedHost) {
    try {
      const originHost = new URL(origin).host;
      if (originHost === expectedHost) {
        return next();
      }
    } catch {
      // Invalid Origin header
    }
    return res.status(403).json({ error: 'Cross-site request blocked.' });
  }
  const authHeader = req.get('authorization') || '';
  if (authHeader.startsWith('Bearer ') || !req.get('cookie')) {
    return next();
  }
  return res.status(403).json({ error: 'Missing required request verification header.' });
}

// Over HTTPS the cookie is Secure + SameSite=None + Partitioned so the app also works when embedded.
// Over plain HTTP (local dev, Docker on a LAN address) browsers drop Secure cookies, so fall back to Lax.
function cookieAttributes(req) {
  return req.secure
    ? 'HttpOnly; Secure; SameSite=None; Partitioned; Path=/'
    : 'HttpOnly; SameSite=Lax; Path=/';
}

function setSessionCookie(req, res, token, maxAgeSeconds) {
  res.setHeader(
    'Set-Cookie',
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}; ${cookieAttributes(req)}; Max-Age=${maxAgeSeconds}`
  );
}

function clearSessionCookie(req, res) {
  res.setHeader('Set-Cookie', `${SESSION_COOKIE_NAME}=; ${cookieAttributes(req)}; Max-Age=0`);
}

function pruneRevokedTokens() {
  const now = Date.now();
  for (const [jti, expMs] of revokedTokens.entries()) {
    if (expMs <= now) revokedTokens.delete(jti);
  }
}

function issueToken(user, expiresInSeconds) {
  const jti = crypto.randomUUID();
  return jwt.sign(
    {
      sub: user.id,
      email: user.email,
      role: user.role,
      ver: user.tokenVersion,
      jti,
    },
    JWT_SECRET,
    {
      algorithm: 'HS256',
      expiresIn: expiresInSeconds,
      issuer: 'jjkhozatech-cloud-kitchen',
    }
  );
}

function extractToken(req) {
  const authHeader = req.get('authorization');
  if (authHeader && authHeader.startsWith('Bearer ')) {
    const bearer = authHeader.slice(7).trim();
    if (bearer) return bearer;
  }
  const cookies = parseCookies(req.get('cookie'));
  return cookies[SESSION_COOKIE_NAME] || null;
}

async function authenticateRequest(req) {
  const token = extractToken(req);
  if (!token) return null;
  try {
    const decoded = jwt.verify(token, JWT_SECRET, {
      algorithms: ['HS256'],
      issuer: 'jjkhozatech-cloud-kitchen',
    });
    if (!decoded || typeof decoded !== 'object' || !decoded.sub || !decoded.jti) {
      return null;
    }
    if (revokedTokens.has(decoded.jti)) {
      return null;
    }
    const user = await repo.findUserById(decoded.sub);
    if (!user || !user.active || decoded.ver !== user.tokenVersion) {
      return null;
    }
    return { user, decoded };
  } catch {
    return null;
  }
}

async function requireAuth(req, res, next) {
  try {
    const session = await authenticateRequest(req);
    if (!session) {
      return res.status(401).json({ error: 'Authentication required.' });
    }
    req.authSession = session;
    return next();
  } catch (err) {
    console.error('Auth verification error:', err instanceof Error ? err.message : 'Unknown error');
    return res.status(500).json({ error: 'Unable to verify your session right now.' });
  }
}

function requireRole(...allowedRoles) {
  return async (req, res, next) => {
    try {
      const session = await authenticateRequest(req);
      if (!session) {
        return res.status(401).json({ error: 'Authentication required.' });
      }
      if (!allowedRoles.includes(session.user.role)) {
        return res.status(403).json({
          error: 'Access denied. You do not have permission to access this resource.',
        });
      }
      req.authSession = session;
      return next();
    } catch (err) {
      console.error('Role check error:', err instanceof Error ? err.message : 'Unknown error');
      return res.status(500).json({ error: 'Unable to verify permissions right now.' });
    }
  };
}

function isVerified(user) {
  return Boolean(user && (user.emailVerified || user.phoneVerified));
}

/**
 * Creates and sends a fresh verification code. Respects a resend cooldown and an hourly limit.
 * Returns { channel, sentTo, previewCode, resendInSeconds } or throws an error with .status.
 */
async function sendVerificationCode(user, requestedChannel) {
  // SMS only once an SMS provider is set up; until then every code goes by email.
  const channel = requestedChannel === 'sms' && notify.smsReady() ? 'sms' : 'email';
  const now = Date.now();
  const existing = await repo.getVerificationCode(user.id);
  if (existing) {
    const wait = new Date(existing.last_sent_at).getTime() + VERIFY_RESEND_COOLDOWN_MS - now;
    if (wait > 0) {
      const err = new Error(`Please wait ${Math.ceil(wait / 1000)} seconds before asking for another code.`);
      err.status = 429;
      err.retryAfter = Math.ceil(wait / 1000);
      throw err;
    }
  }
  const windowStart = existing && now - new Date(existing.window_started_at).getTime() < 60 * 60 * 1000
    ? new Date(existing.window_started_at).getTime() : now;
  const sends = windowStart === now ? 1 : (Number(existing.sends) || 0) + 1;
  if (sends > VERIFY_MAX_SENDS_PER_HOUR) {
    const err = new Error('Too many codes were sent. Please try again in an hour.');
    err.status = 429;
    throw err;
  }
  const code = String(crypto.randomInt(100000, 1000000));
  let sent;
  try {
    sent = await notify.sendCode({ channel, user, code, purpose: 'verify' });
  } catch (sendErr) {
    const err = new Error(sendErr.code === 'BAD_PHONE'
      ? 'The phone number on this account cannot receive SMS. Use email instead.'
      : sendErr.code === 'NOT_CONFIGURED'
        ? `Sending codes by ${channel === 'sms' ? 'SMS' : 'email'} is not available right now. Try the other option or contact support.`
        : 'We could not send your code right now. Please try again in a minute.');
    err.status = sendErr.code === 'BAD_PHONE' ? 400 : 503;
    if (!sendErr.code) console.error('Verification send error:', sendErr instanceof Error ? sendErr.message : 'Unknown error');
    throw err;
  }
  await repo.saveVerificationCode(user.id, {
    channel,
    code_hash: hashResetCode(`verify:${user.id}`, code),
    expires_at: new Date(now + VERIFY_CODE_TTL_MS).toISOString(),
    attempts: 0,
    sends,
    window_started_at: new Date(windowStart).toISOString(),
    last_sent_at: new Date(now).toISOString(),
  });
  await repo.recordAudit(user.id, 'VERIFICATION_CODE_SENT', user.id, `Verification code sent by ${channel} to ${sent.sentTo}`);
  return { ...sent, resendInSeconds: VERIFY_RESEND_COOLDOWN_MS / 1000 };
}

function verificationPayload(user, sent, sendError) {
  return {
    required: true,
    email: user.email,
    channels: notify.channels(),
    channel: sent ? sent.channel : null,
    sentTo: sent ? sent.sentTo : null,
    resendInSeconds: sent ? sent.resendInSeconds : 0,
    ...(sent && sent.previewCode ? { previewCode: sent.previewCode } : {}),
    ...(sendError ? { sendError } : {}),
  };
}

function toUserDto(user) {
  return {
    id: user.id,
    fullName: user.fullName,
    email: user.email,
    phoneNumber: user.phoneNumber,
    emailVerified: Boolean(user.emailVerified),
    phoneVerified: Boolean(user.phoneVerified),
    role: user.role,
    accountType: user.partnerApplication ? 'kitchen_partner' : user.accountType || 'customer',
    partnerApplication: user.partnerApplication || null,
    // Kitchen partner applicants are still CUSTOMER accounts, but follow their application on Kitchen.html.
    dashboardRoute: user.partnerApplication && user.role === 'CUSTOMER'
      ? '/Kitchen.html'
      : ROLE_DASHBOARD_ROUTES[user.role] || '/app',
    active: user.active,
    createdAt: user.createdAt,
  };
}

// Health check endpoint
app.get('/api/health', async (_req, res) => {
  const database = await repo.checkConnection();
  res.json({
    status: 'UP',
    service: 'JJKhozatech Cloud Kitchen Auth API',
    database,
    roles: Object.values(SYSTEM_ROLES),
    timestamp: new Date().toISOString(),
  });
});

// POST /api/auth/register — Public customer self-registration & kitchen partner application (BCrypt + Supabase PostgreSQL)
app.post('/api/auth/register', checkRateLimit, verifyCsrfForMutation, handlePartnerDocumentUpload, async (req, res) => {
  try {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const accountType = body.accountType === 'kitchen_partner' ? 'kitchen_partner' : 'customer';
    const isPartnerApplication = accountType === 'kitchen_partner';
    const fullName = typeof body.fullName === 'string' ? body.fullName.trim() : '';
    const emailRaw = typeof body.email === 'string' ? body.email.trim() : '';
    const email = emailRaw.toLowerCase();
    const phoneNumber = typeof body.phoneNumber === 'string' ? body.phoneNumber.trim() : '';
    const kitchenName = typeof body.kitchenName === 'string' ? body.kitchenName.trim() : '';
    const serviceArea = typeof body.serviceArea === 'string' ? body.serviceArea.trim() : '';
    const password = typeof body.password === 'string' ? body.password : '';
    const confirmPassword = typeof body.confirmPassword === 'string' ? body.confirmPassword : '';
    const termsAccepted = body.termsAccepted === true || body.termsAccepted === 'true';
    const verifyBy = body.verifyBy === 'sms' ? 'sms' : 'email';

    const fieldErrors = {};
    if (fullName.length < 2) {
      fieldErrors.fullName = 'Enter your full name.';
    } else if (fullName.length > 80) {
      fieldErrors.fullName = 'Name is too long.';
    }

    if (!EMAIL_PATTERN.test(email) || email.length > 254) {
      fieldErrors.email = 'Enter a valid email address.';
    }

    if (!phoneNumber) {
      fieldErrors.phoneNumber = 'Enter your phone number.';
    } else if (!isValidPhoneNumber(phoneNumber)) {
      fieldErrors.phoneNumber = 'Enter a valid phone number (9 to 15 digits).';
    }

    if (isPartnerApplication) {
      const requiredDocuments = [
        'ownerId',
        'cipcCertificate',
        'businessAddress',
        'bankProof',
        'coaCertificate',
        'menu',
        'kitchenBanner'
      ];

      for (const documentName of requiredDocuments) {
        if (!req.files || !req.files[documentName] || req.files[documentName].length === 0) {
          fieldErrors[documentName] = `Please upload the required document: ${documentName}.`;
        }
      }

      if (kitchenName.length < 2) {
        fieldErrors.kitchenName = 'Enter your kitchen or business name.';
      } else if (kitchenName.length > 120) {
        fieldErrors.kitchenName = 'Kitchen name is too long.';
      }

      if (serviceArea.length < 2) {
        fieldErrors.serviceArea = 'Enter your neighbourhood or service area.';
      } else if (serviceArea.length > 120) {
        fieldErrors.serviceArea = 'Service area is too long.';
      }
    }

    const pwError = passwordError(password);
    if (pwError) fieldErrors.password = pwError;

    if (confirmPassword.length < 1) {
      fieldErrors.confirmPassword = 'Please confirm your password.';
    } else if (confirmPassword !== password) {
      fieldErrors.confirmPassword = 'Those passwords do not match.';
    }

    if (!termsAccepted) {
      fieldErrors.terms = 'Please accept the terms to continue.';
    }

    if (Object.keys(fieldErrors).length > 0) {
      return res.status(400).json({
        error: 'Please check the highlighted fields and try again.',
        fieldErrors,
      });
    }

    const existing = await repo.findUserByEmail(email);
    if (existing) {
      return res.status(409).json({
        error: 'An account with this email address already exists. Try logging in instead.',
        fieldErrors: {
          email: 'This email address is already registered.',
        },
      });
    }

    const passwordHash = await bcrypt.hash(password, 12);
    const user = await repo.createCustomerUser({
      fullName,
      email,
      phoneNumber,
      passwordHash,
      accountType,
      kitchenName: isPartnerApplication ? kitchenName : undefined,
      serviceArea: isPartnerApplication ? serviceArea : undefined,
      verified: false,
    });
    const startVerification = async () => {
      try {
        return verificationPayload(user, await sendVerificationCode(user, verifyBy));
      } catch (sendErr) {
        return verificationPayload(user, null, sendErr.message);
      }
    };

    if (isPartnerApplication) {
      const partnerId = user.partnerApplication?.id;

      if (!partnerId) {
        throw new Error('Kitchen partner application was not created successfully.');
     }

      try {
        await repo.saveKitchenPartnerDocuments(partnerId, req.files || {});
      } catch (docErr) {
        // Roll back the half-created account so the applicant can try again with the same email.
        await repo.deleteUserCascade(user.id);
        console.error('Partner document upload error:', docErr instanceof Error ? docErr.message : 'Unknown error');
        return res.status(502).json({
          error: 'We could not store your documents right now. Nothing was saved — please try again.',
        });
      }

      await repo.recordAudit(
        user.id,
        'KITCHEN_PARTNER_APPLIED',
        user.id,
        `Kitchen partner application submitted for ${kitchenName} (${serviceArea}) — status: APPLIED`
     );

     return res.status(201).json({
       message: `Application submitted for ${kitchenName}! Verify your account with the code we sent, then follow your application here.`,
       user: toUserDto(user),
       verification: await startVerification(),
    });
  }

    await repo.recordAudit(user.id, 'CUSTOMER_REGISTER', user.id, 'Customer account registered via email');

    return res.status(201).json({
      message: 'Account created! Enter the 6-digit code we sent to verify it.',
      user: toUserDto(user),
      verification: await startVerification(),
    });
  } catch (err) {
    if (err && err.code === 'DUPLICATE_EMAIL') {
      return res.status(409).json({
        error: 'An account with this email address already exists. Try logging in instead.',
        fieldErrors: {
          email: 'This email address is already registered.',
        },
      });
    }
    console.error('Register error:', err instanceof Error ? err.message : 'Unknown error');
    return res.status(500).json({
      error: 'Unable to create your account right now. Please try again.',
    });
  }
});

// POST /api/auth/login — Customer login (BCrypt verification + JWT + Remember me)
app.post('/api/auth/login', checkRateLimit, verifyCsrfForMutation, async (req, res) => {
  try {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
    const password = typeof body.password === 'string' ? body.password : '';
    const rememberMe = body.rememberMe === true;

    const fieldErrors = {};
    if (!EMAIL_PATTERN.test(email) || email.length > 254) {
      fieldErrors.email = 'Enter a valid email address.';
    }
    if (password.length < 1 || password.length > 128) {
      fieldErrors.password = 'Enter your password.';
    }

    if (Object.keys(fieldErrors).length > 0) {
      return res.status(400).json({
        error: 'Please check your email and password.',
        fieldErrors,
      });
    }

    const user = await repo.findUserByEmail(email);
    const validPassword = user ? await bcrypt.compare(password, user.passwordHash) : false;

    if (!user || !validPassword) {
      await repo.recordAudit('anonymous', 'LOGIN_FAILED', email, 'Invalid credentials');
      return res.status(401).json({
        error: 'Invalid email address or password.',
      });
    }

    if (!user.active) {
      await repo.recordAudit(user.id, 'LOGIN_BLOCKED', user.id, 'Account inactive or suspended');
      return res.status(403).json({
        error: 'This account is currently inactive or suspended. Please contact support.',
      });
    }

    if (!isVerified(user)) {
      await repo.recordAudit(user.id, 'LOGIN_UNVERIFIED', user.id, 'Sign-in held until the account is verified');
      let sent = null;
      let sendError = null;
      let waitSeconds = 0;
      try {
        sent = await sendVerificationCode(user, 'email');
      } catch (sendErr) {
        // A code sent less than a minute ago is still valid: just ask for it.
        if (sendErr.status === 429 && sendErr.retryAfter) waitSeconds = sendErr.retryAfter;
        else sendError = sendErr.message;
      }
      return res.status(403).json({
        error: sent
          ? 'Please verify your account first. We sent a 6-digit code.'
          : 'Please verify your account first. Enter the code we sent you, or ask for a new one.',
        verificationRequired: true,
        verification: { ...verificationPayload(user, sent, sendError), ...(waitSeconds ? { resendInSeconds: waitSeconds } : {}) },
      });
    }

    const ttlSeconds = rememberMe ? JWT_REMEMBER_SECONDS : JWT_DEFAULT_SECONDS;
    await repo.recordAudit(user.id, 'LOGIN_SUCCESS', user.id, 'User signed in via email');
    const token = issueToken(user, ttlSeconds);
    setSessionCookie(req, res, token, ttlSeconds);

    return res.status(200).json({
      message: 'Signed in successfully.',
      tokenType: 'Bearer',
      expiresIn: ttlSeconds,
      accessToken: token,
      user: toUserDto(user),
    });
  } catch (err) {
    console.error('Login error:', err instanceof Error ? err.message : 'Unknown error');
    return res.status(500).json({
      error: 'Unable to sign in right now. Please try again.',
    });
  }
});

// POST /api/auth/forgot-password — Generate a short-lived 6-digit recovery code
app.post('/api/auth/forgot-password', checkRateLimit, verifyCsrfForMutation, async (req, res) => {
  try {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';

    if (!EMAIL_PATTERN.test(email) || email.length > 254) {
      return res.status(400).json({
        error: 'Enter a valid email address to reset your password.',
        fieldErrors: { resetEmail: 'Enter a valid email address.' },
      });
    }

    const user = await repo.findUserByEmail(email);
    if (!user) {
      return res.status(404).json({
        error: 'No email/password account was found for that address. Create an account first or sign in with Google/Apple.',
        fieldErrors: { resetEmail: 'No registered email account found for this address.' },
      });
    }

    const code = String(crypto.randomInt(100000, 1000000));
    const channel = notify.emailReady() || !notify.smsReady() ? 'email' : 'sms';
    let sent;
    try {
      sent = await notify.sendCode({ channel, user, code, purpose: 'reset' });
    } catch (sendErr) {
      if (!sendErr.code) console.error('Reset code send error:', sendErr instanceof Error ? sendErr.message : 'Unknown error');
      return res.status(503).json({ error: 'We could not send a recovery code right now. Please try again later or contact support.' });
    }
    await repo.saveResetCode(email, hashResetCode(email, code), Date.now() + RESET_CODE_TTL_MS);
    await repo.recordAudit(user.id, 'PASSWORD_RESET_REQUESTED', user.id, `Recovery code sent by ${sent.channel} to ${sent.sentTo}`);

    return res.status(200).json({
      message: sent.previewCode
        ? `Test mode (no email service set up): your recovery code is ${sent.previewCode}. It is valid for 10 minutes.`
        : `We sent a 6-digit recovery code to ${sent.sentTo}. It is valid for 10 minutes.`,
      ...(sent.previewCode ? { previewCode: sent.previewCode } : {}),
    });
  } catch (err) {
    console.error('Forgot password error:', err instanceof Error ? err.message : 'Unknown error');
    return res.status(500).json({
      error: 'Unable to process password recovery right now. Please try again.',
    });
  }
});

// POST /api/auth/reset-password — Verify 6-digit code, update BCrypt hash, and invalidate old tokens
app.post('/api/auth/reset-password', checkRateLimit, verifyCsrfForMutation, async (req, res) => {
  try {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
    const code = typeof body.code === 'string' ? body.code.trim() : '';
    const newPassword = typeof body.newPassword === 'string' ? body.newPassword : '';
    const confirmPassword = typeof body.confirmPassword === 'string' ? body.confirmPassword : '';

    const fieldErrors = {};
    if (!EMAIL_PATTERN.test(email) || email.length > 254) {
      fieldErrors.resetEmail = 'Enter a valid email address.';
    }
    if (!/^\d{6}$/.test(code)) {
      fieldErrors.resetCode = 'Enter the 6-digit recovery code.';
    }
    if (newPassword.length < 8) {
      fieldErrors.resetNewPassword = 'Use at least 8 characters.';
    } else if (newPassword.length > 128) {
      fieldErrors.resetNewPassword = 'Password must be 128 characters or fewer.';
    } else if (!/[A-Za-z]/.test(newPassword) || !/\d/.test(newPassword)) {
      fieldErrors.resetNewPassword = 'Include at least one letter and one number.';
    }
    if (confirmPassword.length < 1) {
      fieldErrors.resetConfirmPassword = 'Please confirm your new password.';
    } else if (confirmPassword !== newPassword) {
      fieldErrors.resetConfirmPassword = 'Those passwords do not match.';
    }

    if (Object.keys(fieldErrors).length > 0) {
      return res.status(400).json({
        error: 'Please check the highlighted fields.',
        fieldErrors,
      });
    }

    const user = await repo.findUserByEmail(email);
    const pending = await repo.getResetCode(email);
    if (!user || !pending) {
      return res.status(400).json({
        error: 'No active reset request found. Please request a new code.',
      });
    }

    if (Date.now() > pending.expiresAt) {
      await repo.deleteResetCode(email);
      return res.status(400).json({
        error: 'This recovery code has expired. Please request a new one.',
      });
    }

    if (pending.attempts >= RESET_MAX_ATTEMPTS) {
      await repo.deleteResetCode(email);
      return res.status(429).json({
        error: 'Too many invalid code attempts. Please request a new recovery code.',
      });
    }

    const expectedBuf = Buffer.from(pending.codeHash, 'hex');
    const providedBuf = Buffer.from(hashResetCode(email, code), 'hex');
    const matches =
      expectedBuf.length === providedBuf.length && crypto.timingSafeEqual(expectedBuf, providedBuf);

    if (!matches) {
      await repo.incrementResetAttempts(email, pending.attempts);
      return res.status(400).json({
        error: 'That recovery code is incorrect. Please try again.',
        fieldErrors: { resetCode: 'Invalid recovery code.' },
      });
    }

    const newHash = await bcrypt.hash(newPassword, 12);
    await repo.updateUserPasswordAndBumpVersion(user.id, newHash, user.tokenVersion + 1);
    await repo.deleteResetCode(email);
    clearSessionCookie(req, res);
    await repo.recordAudit(user.id, 'PASSWORD_RESET_COMPLETED', user.id, 'Password updated and prior sessions invalidated');

    return res.status(200).json({
      message: 'Your password has been updated. You can now log in with your new password.',
    });
  } catch (err) {
    console.error('Reset password error:', err instanceof Error ? err.message : 'Unknown error');
    return res.status(500).json({
      error: 'Unable to reset your password right now. Please try again.',
    });
  }
});

// POST /api/auth/verification/send — a new verification code by email or SMS
app.post('/api/auth/verification/send', checkRateLimit, verifyCsrfForMutation, async (req, res) => {
  try {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
    const channel = body.channel === 'sms' ? 'sms' : 'email';
    if (!EMAIL_PATTERN.test(email) || email.length > 254) {
      return res.status(400).json({ error: 'Enter a valid email address.' });
    }
    const user = await repo.findUserByEmail(email);
    // Same answer whether or not the account exists or is already verified.
    if (!user || !user.active || isVerified(user)) {
      return res.status(200).json({ message: 'If this account still needs verifying, a new code is on its way.', verification: { required: false } });
    }
    const sent = await sendVerificationCode(user, channel);
    return res.status(200).json({
      message: sent.previewCode
        ? `Test mode (no ${channel === 'sms' ? 'SMS' : 'email'} service set up): your code is ${sent.previewCode}.`
        : `We sent a new code to ${sent.sentTo}.`,
      verification: verificationPayload(user, sent),
    });
  } catch (err) {
    if (err && err.status) {
      if (err.retryAfter) res.set('Retry-After', String(err.retryAfter));
      return res.status(err.status).json({ error: err.message, retryAfter: err.retryAfter || undefined });
    }
    console.error('Verification send error:', err instanceof Error ? err.message : 'Unknown error');
    return res.status(500).json({ error: 'Unable to send a code right now. Please try again.' });
  }
});

// POST /api/auth/verification/confirm — check the code, mark the account verified and sign in
app.post('/api/auth/verification/confirm', checkRateLimit, verifyCsrfForMutation, async (req, res) => {
  try {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
    const code = typeof body.code === 'string' ? body.code.trim() : '';
    if (!EMAIL_PATTERN.test(email) || !/^\d{6}$/.test(code)) {
      return res.status(400).json({ error: 'Enter the 6-digit code.', fieldErrors: { verifyCode: 'Enter the 6-digit code.' } });
    }
    const user = await repo.findUserByEmail(email);
    const pending = user ? await repo.getVerificationCode(user.id) : null;
    if (!user || !user.active || !pending) {
      return res.status(400).json({ error: 'There is no active code for this account. Ask for a new one.' });
    }
    if (Date.now() > new Date(pending.expires_at).getTime()) {
      return res.status(400).json({ error: 'This code has expired. Ask for a new one.', fieldErrors: { verifyCode: 'Code expired.' } });
    }
    const attempts = Number(pending.attempts) || 0;
    if (attempts >= VERIFY_MAX_ATTEMPTS) {
      return res.status(429).json({ error: 'Too many wrong codes. Ask for a new one.' });
    }
    const expectedBuf = Buffer.from(pending.code_hash, 'hex');
    const providedBuf = Buffer.from(hashResetCode(`verify:${user.id}`, code), 'hex');
    if (expectedBuf.length !== providedBuf.length || !crypto.timingSafeEqual(expectedBuf, providedBuf)) {
      await repo.bumpVerificationAttempts(user.id, attempts + 1);
      const left = VERIFY_MAX_ATTEMPTS - attempts - 1;
      return res.status(400).json({
        error: left > 0 ? `That code is not right. ${left} ${left === 1 ? 'try' : 'tries'} left.` : 'Too many wrong codes. Ask for a new one.',
        fieldErrors: { verifyCode: 'Wrong code.' },
      });
    }

    await repo.markUserVerified(user.id, pending.channel);
    await repo.deleteVerificationCode(user.id);
    await repo.recordAudit(user.id, 'ACCOUNT_VERIFIED', user.id, `Account verified by ${pending.channel === 'sms' ? 'SMS' : 'email'}`);
    const verifiedUser = await repo.findUserById(user.id);
    const token = issueToken(verifiedUser, JWT_DEFAULT_SECONDS);
    setSessionCookie(req, res, token, JWT_DEFAULT_SECONDS);
    await repo.recordAudit(user.id, 'LOGIN_SUCCESS', user.id, 'Signed in after verifying the account');
    return res.status(200).json({
      message: 'Your account is verified.',
      tokenType: 'Bearer',
      expiresIn: JWT_DEFAULT_SECONDS,
      accessToken: token,
      user: toUserDto(verifiedUser),
    });
  } catch (err) {
    console.error('Verification confirm error:', err instanceof Error ? err.message : 'Unknown error');
    return res.status(500).json({ error: 'Unable to check the code right now. Please try again.' });
  }
});

// GET /api/auth/me — Protected endpoint returning authenticated user profile & role route
app.get('/api/auth/me', requireAuth, (req, res) => {
  return res.status(200).json({
    user: toUserDto(req.authSession.user),
  });
});

// POST /api/auth/logout — Revoke JWT and clear session cookie
app.post('/api/auth/logout', verifyCsrfForMutation, async (req, res) => {
  try {
    const session = await authenticateRequest(req);
    if (session && session.decoded && session.decoded.jti) {
      pruneRevokedTokens();
      const expMs = session.decoded.exp ? session.decoded.exp * 1000 : Date.now() + JWT_DEFAULT_SECONDS * 1000;
      revokedTokens.set(session.decoded.jti, expMs);
      await repo.recordAudit(session.user.id, 'LOGOUT', session.user.id, 'Customer signed out');
    }
  } catch {
    // Always clear cookie even if lookup fails
  }
  clearSessionCookie(req, res);
  return res.status(200).json({ message: 'Signed out successfully.' });
});

// GET /api/me/application — A kitchen partner's own application: status, review notes and
// the review result of each uploaded document (no file contents).
app.get('/api/me/application', requireAuth, async (req, res) => {
  try {
    const user = req.authSession.user;
    let partnerId = user.partnerApplication && user.partnerApplication.id;
    if (!partnerId && typeof repo.listPartnerIdsForUser === 'function') {
      const ids = await repo.listPartnerIdsForUser(user.id);
      partnerId = ids && ids[0];
    }
    const partner = partnerId ? await repo.getPartner(partnerId) : null;
    if (!partner || partner.userId !== user.id) return res.status(404).json({ error: 'No kitchen partner application found.' });
    return res.status(200).json({
      application: {
        businessName: partner.businessName,
        serviceArea: partner.serviceArea || (partner.kitchens && partner.kitchens[0] ? partner.kitchens[0].serviceArea : ''),
        status: partner.status,
        reviewNotes: partner.reviewNotes || null,
        appliedAt: partner.appliedAt || null,
        updatedAt: partner.updatedAt || null,
        documents: (partner.documents || []).map((d) => ({
          documentType: d.documentType,
          fileName: d.originalFileName || d.fileName || '',
          reviewStatus: d.reviewStatus || 'PENDING',
          reviewNote: d.reviewNote || null,
        })),
      },
    });
  } catch (err) {
    console.error('Application lookup error:', err instanceof Error ? err.message : 'Unknown error');
    return res.status(500).json({ error: 'Unable to load your application right now.' });
  }
});

// PUT /api/me/account — A signed-in user changes their own name, email and phone.
// Changing the email (the sign-in name) needs the current password.
app.put('/api/me/account', checkRateLimit, verifyCsrfForMutation, requireAuth, async (req, res) => {
  try {
    const user = req.authSession.user;
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const fullName = typeof body.fullName === 'string' ? body.fullName.trim().replace(/\s+/g, ' ') : '';
    const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
    const phoneNumber = typeof body.phoneNumber === 'string' ? body.phoneNumber.trim() : '';
    const currentPassword = typeof body.currentPassword === 'string' ? body.currentPassword : '';
    const emailChanged = email !== String(user.email || '').toLowerCase();

    const fieldErrors = {};
    if (fullName.length < 2 || fullName.length > 80) fieldErrors.fullName = 'Enter your full name (2 to 80 characters).';
    if (!EMAIL_PATTERN.test(email) || email.length > 254) fieldErrors.email = 'Enter a valid email address.';
    if (!isValidPhoneNumber(phoneNumber)) fieldErrors.phoneNumber = 'Enter a valid phone number, e.g. 071 234 5678.';
    if (emailChanged && !fieldErrors.email) {
      if (!currentPassword) {
        fieldErrors.currentPassword = 'Enter your current password to change your email.';
      } else if (!(await bcrypt.compare(currentPassword, user.passwordHash))) {
        fieldErrors.currentPassword = 'That password is not correct.';
      }
    }
    if (Object.keys(fieldErrors).length > 0) {
      return res.status(400).json({ error: 'Please check the highlighted details.', fieldErrors });
    }

    let updated;
    try {
      updated = await repo.updateUserContact(user.id, { fullName, email, phoneNumber });
    } catch (err) {
      if (err && err.code === 'DUPLICATE_EMAIL') {
        return res.status(409).json({
          error: 'Another account already uses that email.',
          fieldErrors: { email: 'Another account already uses that email.' },
        });
      }
      throw err;
    }
    if (!updated) return res.status(404).json({ error: 'Account not found.' });

    const changed = [
      fullName !== user.fullName && 'name',
      emailChanged && 'email',
      phoneNumber !== user.phoneNumber && 'phone',
    ].filter(Boolean);
    await repo.recordAudit(
      user.id,
      'ACCOUNT_DETAILS_UPDATED',
      user.id,
      changed.length ? `Changed ${changed.join(', ')}${emailChanged ? ` (email was ${user.email})` : ''}` : 'No changes'
    );
    return res.status(200).json({ message: 'Your details have been updated.', user: toUserDto(updated) });
  } catch (err) {
    console.error('Account update error:', err instanceof Error ? err.message : 'Unknown error');
    return res.status(500).json({ error: 'Unable to update your details right now. Please try again.' });
  }
});

// PUT /api/me/password — Change password while signed in. Signs out every other session
// (token_version bump) and gives this browser a fresh session cookie.
app.put('/api/me/password', checkRateLimit, verifyCsrfForMutation, requireAuth, async (req, res) => {
  try {
    const { user, decoded } = req.authSession;
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const currentPassword = typeof body.currentPassword === 'string' ? body.currentPassword : '';
    const newPassword = typeof body.newPassword === 'string' ? body.newPassword : '';

    const fieldErrors = {};
    if (!currentPassword) {
      fieldErrors.currentPassword = 'Enter your current password.';
    } else if (!(await bcrypt.compare(currentPassword, user.passwordHash))) {
      fieldErrors.currentPassword = 'That password is not correct.';
    }
    const newError = passwordError(newPassword);
    if (newError) fieldErrors.newPassword = newError;
    else if (currentPassword && newPassword === currentPassword) fieldErrors.newPassword = 'Choose a password different from your current one.';
    if (Object.keys(fieldErrors).length > 0) {
      return res.status(400).json({ error: 'Please check the highlighted details.', fieldErrors });
    }

    const newHash = await bcrypt.hash(newPassword, 12);
    const updated = await repo.updateUserPasswordAndBumpVersion(user.id, newHash, user.tokenVersion + 1);
    if (!updated) return res.status(404).json({ error: 'Account not found.' });
    await repo.recordAudit(user.id, 'PASSWORD_CHANGED', user.id, 'Password changed while signed in; other sessions signed out');

    // Keep this browser signed in for the rest of its current session length.
    const remaining = decoded.exp ? decoded.exp - Math.floor(Date.now() / 1000) : JWT_DEFAULT_SECONDS;
    const ttlSeconds = Math.max(300, Math.min(remaining, JWT_REMEMBER_SECONDS));
    const fresh = await repo.findUserById(user.id);
    setSessionCookie(req, res, issueToken(fresh, ttlSeconds), ttlSeconds);
    return res.status(200).json({ message: 'Your password has been changed.' });
  } catch (err) {
    console.error('Password change error:', err instanceof Error ? err.message : 'Unknown error');
    return res.status(500).json({ error: 'Unable to change your password right now. Please try again.' });
  }
});

// GET /api/admin/applications — Kitchen partner applications for the admin page
// (admin and operations managers). Documents open through /api/management/partners/:id/documents/:docId.
app.get('/api/admin/applications', requireRole(...MANAGEMENT_ROLES), async (_req, res) => {
  try {
    const applications = await repo.getKitchenPartnerApplications();
    return res.status(200).json({ applications });
  } catch (err) {
    console.error('Admin applications error:', err instanceof Error ? err.message : 'Unknown error');
    return res.status(500).json({ error: 'Unable to load kitchen applications right now.' });
  }
});

// GET /api/admin/stats — headline numbers for the admin dashboard cards.
app.get('/api/admin/stats', requireRole(...MANAGEMENT_ROLES), async (_req, res) => {
  try {
    const stats = await repo.getAdminStats();
    return res.status(200).json({ stats });
  } catch (err) {
    console.error('Admin stats error:', err instanceof Error ? err.message : 'Unknown error');
    return res.status(500).json({ error: 'Unable to load dashboard statistics right now.' });
  }
});

// GET /api/admin/customers — registered customers for the admin page.
app.get('/api/admin/customers', requireRole(...MANAGEMENT_ROLES), async (_req, res) => {
  try {
    const customers = await repo.getCustomers();
    return res.status(200).json({ customers });
  } catch (err) {
    console.error('Admin customers error:', err instanceof Error ? err.message : 'Unknown error');
    return res.status(500).json({ error: 'Unable to load customers right now.' });
  }
});

// GET /api/admin/customers/:id — one customer with address and recent orders.
// Activating / deactivating uses PATCH /api/management/users/:id/status (audited, signs the user out).
app.get('/api/admin/customers/:id', requireRole(...MANAGEMENT_ROLES), async (req, res) => {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(req.params.id)) {
    return res.status(404).json({ error: 'Customer not found.' });
  }
  try {
    const customer = await repo.getCustomerDetail(req.params.id);
    if (!customer) return res.status(404).json({ error: 'Customer not found.' });
    return res.status(200).json({ customer });
  } catch (err) {
    console.error('Admin customer detail error:', err instanceof Error ? err.message : 'Unknown error');
    return res.status(500).json({ error: 'Unable to load this customer right now.' });
  }
});

const accountValidators = {
  email: (email) => EMAIL_PATTERN.test(email) && email.length <= 254,
  phone: isValidPhoneNumber,
  password: passwordError,
};

// /api/management/* — users & roles, kitchen partner approvals, audit log (operations managers)
app.use(
  '/api/management',
  createManagementRouter({
    repo,
    requireRole,
    verifyCsrf: verifyCsrfForMutation,
    toUserDto,
    validators: accountValidators,
  })
);
app.use('/api/management', (_req, res) => res.status(404).json({ error: 'Not found.' }));

// /api/* — Catalogue, menu, orders, payments, quality, fulfilment, kitchens, reports
app.use(
  '/api',
  createAppRouter({
    service: createOrderingService({ repo, validators: accountValidators }),
    requireAuth,
    verifyCsrf: verifyCsrfForMutation,
  })
);
app.use('/api', (_req, res) => res.status(404).json({ error: 'Not found.' }));


// Block access to server, config, rules, migrations, and source files
app.use((req, res, next) => {
  if (
    BLOCKED_FILES.has(req.path) ||
    req.path.startsWith('/node_modules') ||
    req.path.startsWith('/src/') ||
    req.path === '/src' ||
    req.path.startsWith('/supabase/') ||
    req.path.startsWith('/tests/') ||
    req.path === '/tests' ||
    req.path === '/supabase' ||
    // Deployment files, guides and scripts are for the team, not the website.
    /^\/(deploy|docs|scripts)(\/|$)/.test(req.path) ||
    /^\/(Dockerfile|README\.md|AGENTS\.md|bun\.lock|bunfig\.toml)$/i.test(req.path)
  ) {
    return res.status(404).send('Not found');
  }
  next();
});

// Public Firebase web settings for Google/Apple sign-in, read from the environment (never stored in the repo).
const FIREBASE_PUBLIC_ENV = Object.freeze({
  apiKey: 'FIREBASE_API_KEY',
  authDomain: 'FIREBASE_AUTH_DOMAIN',
  projectId: 'FIREBASE_PROJECT_ID',
  appId: 'FIREBASE_APP_ID',
  storageBucket: 'FIREBASE_STORAGE_BUCKET',
  messagingSenderId: 'FIREBASE_MESSAGING_SENDER_ID',
  firestoreDatabaseId: 'FIREBASE_FIRESTORE_DATABASE_ID',
});
app.get('/firebase-config.js', (_req, res) => {
  const config = {};
  for (const [key, envName] of Object.entries(FIREBASE_PUBLIC_ENV)) {
    const value = (process.env[envName] || '').trim();
    if (value) config[key] = value;
  }
  res.set('Content-Type', 'application/javascript; charset=utf-8');
  res.set('Cache-Control', 'no-store');
  res.send(`window.JJK_FIREBASE_CONFIG = ${JSON.stringify(config).replace(/</g, '\\u003c')};\n`);
});

app.get('/auth.bundle.js', (_req, res) => {
  res.sendFile(path.join(__dirname, 'dist', 'auth.bundle.js'));
});

// index: false so "/" reaches the landing page route below instead of index.html.
app.use(express.static(__dirname, { dotfiles: 'ignore', index: false }));

// Landing page: what JJKhozatech is, kitchens near you, how it works, joining as a kitchen.
app.get(['/', '/home', '/home.html'], (_req, res) => {
  res.sendFile(path.join(__dirname, 'home.html'));
});

// Log in page (index.html). /login and /signin.html are friendly links to it.
app.get(['/login', '/signin.html'], (_req, res) => {
  res.sendFile(path.join(__dirname, 'index.html'));
});

// Customer page: home, menu & ordering, order tracking and details. Explicit routes so any
// spelling works on case-sensitive servers (e.g. the Linux Docker image).
app.get(['/customer', '/customer/', '/customer.html', '/Customer.html'], (_req, res) => {
  res.sendFile(path.join(__dirname, 'Customer.html'));
});

// Kitchen page (Kitchen.html + kitchen.js + kitchen.css): kitchen managers and partner applicants.
app.get(['/kitchen', '/kitchen/', '/kitchen.html', '/Kitchen.html'], (_req, res) => {
  res.sendFile(path.join(__dirname, 'Kitchen.html'));
});

// Kitchen staff page (Staff.html + staff.js + staff.css).
app.get(['/staff', '/staff/', '/staff.html', '/Staff.html'], (_req, res) => {
  res.sendFile(path.join(__dirname, 'Staff.html'));
});

// Central operations (Operations.html + ops.js + ops.css), fulfilment operators (Driver.html + driver.js +
// driver.css) and viewers/auditors (Auditor.html + auditor.js + auditor.css).
app.get(['/operations', '/operations/', '/operations.html', '/Operations.html'], (_req, res) => {
  res.sendFile(path.join(__dirname, 'Operations.html'));
});
app.get(['/driver', '/driver/', '/driver.html', '/Driver.html'], (_req, res) => {
  res.sendFile(path.join(__dirname, 'Driver.html'));
});
app.get(['/auditor', '/auditor/', '/auditor.html', '/Auditor.html'], (_req, res) => {
  res.sendFile(path.join(__dirname, 'Auditor.html'));
});

// Older shared workspace link; app.js sends each role on to its own page.
app.get(['/app', '/app/'], (_req, res) => {
  res.sendFile(path.join(__dirname, 'app.html'));
});

/**
 * Ensure a Central Operations Manager exists, so someone can approve kitchen partners
 * and manage staff roles. Set OPS_EMAIL + OPS_PASSWORD to create that account, or to
 * promote/reactivate an existing one. (In demo mode ops@jjk.demo is seeded instead.)
 */
async function ensureOpsManagerAccount() {
  const envEmail = (process.env.OPS_EMAIL || '').trim().toLowerCase();
  const envPassword = process.env.OPS_PASSWORD || '';
  if (!envEmail || !envPassword) return;
  const envName = (process.env.OPS_NAME || 'Operations Manager').trim().slice(0, 80);
  const envPhone = (process.env.OPS_PHONE || '+27 10 000 0000').trim();
  if (!EMAIL_PATTERN.test(envEmail)) throw new Error('OPS_EMAIL is not a valid email address.');
  const pwErr = passwordError(envPassword);
  if (pwErr) throw new Error(`OPS_PASSWORD is too weak: ${pwErr}`);

  const role = SYSTEM_ROLES.CENTRAL_OPERATIONS_MANAGER;
  const existing = await repo.findUserByEmail(envEmail);
  if (!existing) {
    const passwordHash = await bcrypt.hash(envPassword, 12);
    const user = await repo.createCustomerUser({ fullName: envName, email: envEmail, phoneNumber: envPhone, passwordHash, role });
    await repo.recordAudit('system', 'OPS_MANAGER_BOOTSTRAP', user.id, `Operations manager ${envEmail} created from environment`);
    console.log(`Operations manager account created: ${envEmail}`);
    return;
  }
  if (existing.role !== role) {
    await repo.updateUserRole(existing.id, role);
    await repo.recordAudit('system', 'OPS_MANAGER_BOOTSTRAP', existing.id, `${envEmail} promoted to ${role} from environment`);
  }
  if (!existing.active) await repo.setUserActive(existing.id, true);
}

/** In-memory mode only: starter menu, demo staff accounts and one active kitchen (DEMO_SEED=false to skip). */
async function seedDemoData() {
  if (repo.isSupabaseConfigured() || process.env.DEMO_SEED === 'false') return;
  const password = await seedDemo({ repo, password: process.env.DEMO_PASSWORD });
  if (password) {
    console.log(' Demo accounts (in-memory mode), password for all: ' + password);
    console.log('   ops@jjk.demo · kitchen@jjk.demo · staff@jjk.demo · driver@jjk.demo · auditor@jjk.demo · customer@jjk.demo');
    console.log(' Demo kitchen: "Soweto Grill House" (service area: Soweto)');
  }
}

/**
 * In production, refuse to start without a database or a fixed sign-in key. Otherwise a missing setting
 * would look like a working site that runs on demo data (lost on restart) and signs everyone out on restart.
 * ALLOW_IN_MEMORY=true is only for container smoke tests.
 */
function productionConfigProblems() {
  if (process.env.NODE_ENV !== 'production' || process.env.ALLOW_IN_MEMORY === 'true') return [];
  const problems = [];
  if (!repo.isSupabaseConfigured()) problems.push('SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are not set');
  if (!process.env.JWT_SECRET || process.env.JWT_SECRET.trim().length < 32) problems.push('JWT_SECRET is missing or shorter than 32 characters');
  return problems;
}

if (require.main === module) {
  const problems = productionConfigProblems();
  if (problems.length) {
    console.error('Not starting in production: ' + problems.join('; ') + '. Set them in .env (or GitHub Secrets for staging).');
    process.exit(1);
  }
  ensureOpsManagerAccount()
    .then(seedDemoData)
    .catch((err) => console.error('Startup bootstrap failed:', err instanceof Error ? err.message : err))
    .finally(() => {
      app.listen(PORT, HOST, () => {
        const dbMode = repo.isSupabaseConfigured()
          ? 'Supabase PostgreSQL'
          : 'in-memory fallback (set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY to connect Supabase)';
        console.log(`Server running at http://${HOST}:${PORT} [${dbMode}]`);
      });
    });
}

module.exports = { app, ensureOpsManagerAccount, seedDemoData, productionConfigProblems };
