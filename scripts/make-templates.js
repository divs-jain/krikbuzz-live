// Development only, run once: asks the AI to write commentary templates, checks them, and saves
// server/src/ai/templates.json (committed). The server never calls this.
//   node scripts/make-templates.js
// Uses 1 request of the commentary model. Never prints the API key.

import { writeFileSync } from 'node:fs';

process.loadEnvFile(new URL('../.env', import.meta.url));
const EVENTS = ['dot', 'single', 'two', 'three', 'four', 'six', 'wide', 'no_ball', 'bye', 'wicket'];
const PLACEHOLDERS = ['{bowler}', '{batter}', '{score}', '{kind}'];

const prompt = `Write short, lively T20 cricket commentary templates, 6 different ones for each event:
${EVENTS.join(', ')}.
Placeholders you may use: {bowler}, {batter}, {score} (like 45/2). For "wicket" also {kind}
(bowled, caught, lbw or stumped). No digits, no other names, under 90 characters each.
Reply with JSON only: {"dot": ["..."], "single": ["..."], ...} with all ${EVENTS.length} events.`;

const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
  method: 'POST',
  headers: { Authorization: `Bearer ${process.env.GROQ_API_KEY}`, 'Content-Type': 'application/json' },
  body: JSON.stringify({
    model: 'openai/gpt-oss-120b',
    messages: [{ role: 'user', content: prompt }],
    max_completion_tokens: 4000,
    reasoning_effort: 'low',
    response_format: { type: 'json_object' },
  }),
});
const data = await res.json();
if (!res.ok) throw new Error(`HTTP ${res.status}: ${data.error?.message}`);
const templates = JSON.parse(data.choices[0].message.content);

const clean = {};
for (const event of EVENTS) {
  clean[event] = (templates[event] || []).filter((t) => {
    const unknown = (t.match(/\{[a-z]+\}/g) || []).filter((p) => !PLACEHOLDERS.includes(p));
    return typeof t === 'string' && t.length <= 110 && !/\d/.test(t) && unknown.length === 0;
  });
  if (clean[event].length < 3) throw new Error(`too few good templates for ${event}`);
}
writeFileSync(new URL('../server/src/ai/templates.json', import.meta.url), JSON.stringify(clean, null, 2) + '\n');
console.log('saved; tokens used:', data.usage?.total_tokens);
for (const e of EVENTS) console.log(e.padEnd(8), clean[e].length, '|', clean[e][0]);
