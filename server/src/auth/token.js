// Login tokens (JWT). The token holds only the user id ("sub" = subject).
// The role is read from the database on every request, so a role change works at once.

import jwt from 'jsonwebtoken';
import { config } from '../config.js';

export function createToken(user) {
  return jwt.sign({ sub: String(user.id) }, config.jwtSecret, { expiresIn: '7d' });
}

// Returns the user id, or null if the token is fake, changed or expired.
export function readToken(token) {
  try {
    const data = jwt.verify(token, config.jwtSecret, { algorithms: ['HS256'] });
    const userId = Number(data.sub);
    return Number.isInteger(userId) ? userId : null;
  } catch {
    return null;
  }
}
