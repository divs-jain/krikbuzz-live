// "npm run migrate": run the migrations by hand, then exit.
import { runMigrations } from './migrate.js';
import { pool } from './pool.js';

try {
  await runMigrations();
  console.log('Migrations up to date.');
} catch (err) {
  console.error(err.message);
  process.exitCode = 1;
} finally {
  await pool.end();
}
