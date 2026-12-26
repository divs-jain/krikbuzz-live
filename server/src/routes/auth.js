// POST /api/auth/signup, POST /api/auth/login, GET /api/auth/me

import express from 'express';
import { pool } from '../db/pool.js';
import { hashPassword, checkPassword, DUMMY_HASH } from '../auth/password.js';
import { createToken } from '../auth/token.js';
import { validateSignup, validateLogin } from '../auth/validate.js';
import { requireAuth } from '../auth/middleware.js';
import { RateLimiter } from '../chat/rateLimit.js';

export const authRouter = express.Router();

// The only shape of user we ever send out. password_hash is never included.
export function publicUser(row) {
  return { id: row.id, email: row.email, name: row.name, role: row.role };
}

const UNIQUE_VIOLATION = '23505'; // Postgres error code for "this value already exists"

// Failed logins only, per email and IP together: 5 in 15 minutes, then 429. Counting per
// email + IP (not IP alone) means many fans behind one IP (a college network) are not blocked.
export const failedLogins = new RateLimiter({ limit: 5, windowMs: 15 * 60_000 });

authRouter.post('/signup', async (req, res) => {
  const check = validateSignup(req.body);
  if (check.error) return res.status(400).json({ error: check.error });
  const { email, password, name } = check.value;

  const passwordHash = await hashPassword(password);

  // No "does this email exist?" query first. We insert and let the UNIQUE constraint decide.
  // This is also correct when two signups with the same email arrive at the same moment.
  // role is not in the INSERT, so the database default 'fan' is always used.
  let result;
  try {
    result = await pool.query(
      `INSERT INTO users (email, name, password_hash)
       VALUES ($1, $2, $3)
       RETURNING id, email, name, role`,
      [email, name, passwordHash]
    );
  } catch (err) {
    if (err.code === UNIQUE_VIOLATION && err.constraint === 'users_email_key') {
      return res.status(409).json({ error: 'This email is already registered' });
    }
    throw err; // anything else goes to the error handler in app.js
  }

  const user = result.rows[0];
  res.status(201).json({ token: createToken(user), user: publicUser(user) });
});

authRouter.post('/login', async (req, res) => {
  const check = validateLogin(req.body);
  if (check.error) return res.status(400).json({ error: check.error });
  const { email, password } = check.value;

  const key = `${email}|${req.ip}`;
  const allowed = failedLogins.check(key);
  if (!allowed.ok) {
    const minutes = Math.ceil(allowed.retryAfterMs / 60_000);
    res.set('Retry-After', String(Math.ceil(allowed.retryAfterMs / 1000)));
    return res.status(429).json({ error: `Too many failed logins. Try again in ${minutes} minute${minutes > 1 ? 's' : ''}.` });
  }

  const result = await pool.query(
    'SELECT id, email, name, role, password_hash FROM users WHERE email = $1',
    [email]
  );
  const row = result.rows[0];

  // Always run one password check, even for an unknown email, so both cases take the same time.
  const passwordOk = await checkPassword(password, row ? row.password_hash : DUMMY_HASH);

  // One message for both cases, so nobody can find out which emails have accounts.
  if (!row || !passwordOk) {
    failedLogins.add(key);
    return res.status(401).json({ error: 'Email or password is wrong' });
  }
  failedLogins.clear(key);

  res.json({ token: createToken(row), user: publicUser(row) });
});

authRouter.get('/me', requireAuth, (req, res) => {
  res.json({ user: publicUser(req.user) });
});
