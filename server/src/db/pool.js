// One shared set of database connections for the whole server.
// pool.query() borrows a free connection, runs the SQL, and gives it back.

import pg from 'pg';
import { config } from '../config.js';

// Two pools, 5 connections per server in all (Supabase free plan: pool size 15, so even two
// servers during a deploy fit):
//   pool          4 connections for API requests (logins, predictions, leaderboards ...)
//   simulatorPool 1 connection for the simulator only, so a burst of requests can never make
//                 a ball wait for a free connection
function makePool(max) {
  const p = new pg.Pool({
    connectionString: config.databaseUrl,
    // Supabase needs an encrypted connection. Local Postgres does not.
    // rejectUnauthorized: false accepts Supabase's certificate without us shipping their CA file.
    ssl: config.databaseSsl ? { rejectUnauthorized: false } : false,
    max,
  });
  // A connection that breaks while idle must not crash the server.
  p.on('error', (err) => {
    console.error('Database pool error:', err.message);
  });
  return p;
}

export const pool = makePool(4);
export const simulatorPool = makePool(1);
