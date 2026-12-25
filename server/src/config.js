// Reads settings from environment variables, in one place.
// Locally they come from the .env file in the project root.
// On Render they come from the dashboard (Render has no .env file).

import { existsSync } from 'node:fs';

// ENV_FILE picks another file in the project root, e.g. ENV_FILE=.env.supabase for the admin script.
// Values already set in the shell win over values in the file.
const envFileName = process.env.ENV_FILE || '.env';
const envFile = new URL(`../../${envFileName}`, import.meta.url);
if (existsSync(envFile)) {
  process.loadEnvFile(envFile); // built into Node: copies the file's lines into process.env
} else if (process.env.ENV_FILE) {
  console.error(`ENV_FILE=${envFileName} was given, but that file does not exist in the project root.`);
  process.exit(1);
}

function required(name) {
  const value = process.env[name];
  if (!value) {
    console.error(`Missing environment variable ${name}. Copy .env.example to .env and fill it in.`);
    process.exit(1);
  }
  return value;
}

export const config = {
  port: Number(process.env.PORT) || 3000,
  databaseUrl: required('DATABASE_URL'),
  databaseSsl: process.env.DATABASE_SSL === 'true',
  // Required by the server (index.js checks it), not by scripts like seed-admin.
  jwtSecret: process.env.JWT_SECRET || '',
  // Optional until step 7. Code that needs them checks for an empty value.
  geminiApiKey: process.env.GEMINI_API_KEY || '',
  groqApiKey: process.env.GROQ_API_KEY || '',
};
