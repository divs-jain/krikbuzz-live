// Checks and cleans signup and login input.
// Each function returns { error: "message" } or { value: { ...clean fields } }.

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/; // something@something.something

function cleanEmail(email) {
  if (typeof email !== 'string') return null;
  const clean = email.trim().toLowerCase();
  if (clean.length > 254 || !EMAIL_PATTERN.test(clean)) return null;
  return clean;
}

export function validateSignup(body) {
  const { email, password, name } = body ?? {};

  const cleanedEmail = cleanEmail(email);
  if (!cleanedEmail) return { error: 'Enter a valid email' };

  if (typeof password !== 'string' || password.length < 8 || password.length > 128) {
    return { error: 'Password must be 8–128 characters' };
  }

  const cleanedName = typeof name === 'string' ? name.trim() : '';
  if (cleanedName.length < 1 || cleanedName.length > 50) {
    return { error: 'Name must be 1–50 characters' };
  }

  // Note: no "role" here. Signup can never choose a role.
  return { value: { email: cleanedEmail, password, name: cleanedName } };
}

export function validateLogin(body) {
  const { email, password } = body ?? {};

  const cleanedEmail = cleanEmail(email);
  if (!cleanedEmail) return { error: 'Enter a valid email' };

  if (typeof password !== 'string' || password.length < 1 || password.length > 128) {
    return { error: 'Enter your password' };
  }

  return { value: { email: cleanedEmail, password } };
}
