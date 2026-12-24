// Runs every .sql file in migrations/ once, in name order (001_, 002_, ...).
// The table schema_migrations remembers which files already ran,
// so running this again does nothing. A new empty database gets every table.

import { readdir, readFile } from 'node:fs/promises';
import { pool } from './pool.js';

const folder = new URL('./migrations/', import.meta.url);

export async function runMigrations() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      name   TEXT PRIMARY KEY,
      ran_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )`);

  const done = await pool.query('SELECT name FROM schema_migrations');
  const doneNames = new Set(done.rows.map((row) => row.name));

  const files = (await readdir(folder)).filter((f) => f.endsWith('.sql')).sort();

  for (const file of files) {
    if (doneNames.has(file)) continue;

    const sql = await readFile(new URL(file, folder), 'utf8');
    const client = await pool.connect();
    try {
      // A transaction: either the whole file runs and is recorded, or nothing changes.
      await client.query('BEGIN');
      await client.query(sql);
      await client.query('INSERT INTO schema_migrations (name) VALUES ($1)', [file]);
      await client.query('COMMIT');
      console.log(`Migration ran: ${file}`);
    } catch (err) {
      await client.query('ROLLBACK');
      throw new Error(`Migration ${file} failed: ${err.message}`);
    } finally {
      client.release();
    }
  }
}
