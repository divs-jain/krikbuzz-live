// Middleware: functions Express runs before a route.
// Each one either calls next() to continue, or sends an error response and stops.

import { pool } from '../db/pool.js';
import { readToken } from './token.js';

// Lets the request through only with a valid "Authorization: Bearer <token>" header.
// On success, sets req.user = { id, email, name, role }, read fresh from the database.
export async function requireAuth(req, res, next) {
  const header = req.get('Authorization') || '';
  const [scheme, token] = header.split(' ');

  if (scheme !== 'Bearer' || !token) {
    return res.status(401).json({ error: 'Login required' });
  }

  const userId = readToken(token);
  if (userId === null) {
    return res.status(401).json({ error: 'Session expired, please log in again' });
  }

  const result = await pool.query(
    'SELECT id, email, name, role FROM users WHERE id = $1',
    [userId]
  );
  if (result.rows.length === 0) {
    // The token was real, but the user has been deleted.
    return res.status(401).json({ error: 'Session expired, please log in again' });
  }

  req.user = result.rows[0];
  next();
}
// Like requireAuth, but a guest (no or bad token) may continue: req.user stays undefined.
export async function optionalAuth(req, res, next) {
  const [scheme, token] = (req.get('Authorization') || '').split(' ');
  const userId = scheme === 'Bearer' && token ? readToken(token) : null;
  if (userId !== null) {
    const result = await pool.query('SELECT id, email, name, role FROM users WHERE id = $1', [userId]);
    req.user = result.rows[0];
  }
  next();
}

export function requireAdmin(req, res, next) {
  if (req.user.role !== 'admin') {
    return res.status(403).json({ error: 'Admins only' });
  }
  next();
}
