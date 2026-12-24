// One shared set of database connections for the whole server.
// pool.query() borrows a free connection, runs the SQL, and gives it back.

import pg from 'pg';
import { config } from '../config.js';

export const pool = new pg.Pool({
  connectionString: config.databaseUrl,
  // Supabase needs an encrypted connection. Local Postgres does not.
  // rejectUnauthorized: false accepts Supabase's certificate without us shipping their CA file.
  ssl: config.databaseSsl ? { rejectUnauthorized: false } : false,
  max: 5, // small: the Supabase free plan has few connections
});

// A connection that breaks while idle must not crash the server.
pool.on('error', (err) => {
  console.error('Database pool error:', err.message);
});
