// Creates the admin user, or makes an existing user admin with a new password.
// Safe to run more than once.
//
// Local:     put ADMIN_EMAIL and ADMIN_PASSWORD in .env, then: npm run seed:admin
// Supabase:  put DATABASE_URL, DATABASE_SSL=true, ADMIN_EMAIL, ADMIN_PASSWORD in .env.supabase,
//            then: ENV_FILE=.env.supabase npm run seed:admin   (see README)

import { config } from '../config.js';
import { pool } from '../db/pool.js';
import { runMigrations } from '../db/migrate.js';
import { hashPassword } from '../auth/password.js';
import { validateSignup } from '../auth/validate.js';

try {
  const check = validateSignup({
    email: process.env.ADMIN_EMAIL,
    password: process.env.ADMIN_PASSWORD,
    name: process.env.ADMIN_NAME || 'Admin',
  });
  if (check.error) {
    throw new Error(`ADMIN_EMAIL / ADMIN_PASSWORD / ADMIN_NAME: ${check.error}`);
  }
  const { email, password, name } = check.value;

  await runMigrations(); // makes sure the users table exists

  const passwordHash = await hashPassword(password);

  // ON CONFLICT: if this email already exists, update that row instead of failing.
  const result = await pool.query(
    `INSERT INTO users (email, name, password_hash, role)
     VALUES ($1, $2, $3, 'admin')
     ON CONFLICT (email) DO UPDATE
       SET password_hash = EXCLUDED.password_hash, role = 'admin'
     RETURNING id, email, role`,
    [email, name, passwordHash]
  );

  const host = new URL(config.databaseUrl).hostname; // shows where we wrote, without the password
  const admin = result.rows[0];
  console.log(`Admin ready: ${admin.email} (id ${admin.id}) on database host ${host}`);
} catch (err) {
  console.error(`Could not create admin: ${err.message}`);
  process.exitCode = 1;
} finally {
  await pool.end();
}
