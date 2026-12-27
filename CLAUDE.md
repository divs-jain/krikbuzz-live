# Krikbuzz Live

A live cricket match centre with AI. There are no real matches: our own simulator generates them.
The full problem statement is in `PROBLEM.md`. Read it before starting. If this file and
`PROBLEM.md` disagree, `PROBLEM.md` wins.

## How to work with me

- I am a JavaScript beginner and know C++ best. Explain in simple, direct language, without analogies.
- Explain any technical term when you first use it, with a small code example.
- Build one step at a time from the build order below. After each step, explain what the code does,
  show me how to test it, and stop until I say continue.
- I must explain this project in a walkthrough, so prefer simple code over clever code.
- Commit after each working step with a clear message.
- Never commit `.env` or API keys. Keep an `.env.example` with empty values.

## Stack

- Frontend: React + Vite, mobile-first
- Backend: Node + Express + `ws`, with the API and WebSocket in one server
- Database: PostgreSQL
- AI: free plan of Gemini or Groq (compare current daily limits before choosing)
- Hosting: one Render free web service runs the API, WebSocket, simulator and built React files.
  Render provides HTTPS. A free external monitor calls `/api/health` every 5 minutes so it does
  not spin down.
- Live site: https://krikbuzz-live-l6wm.onrender.com. Never send requests to
  `krikbuzz-live.onrender.com` (without `-l6wm`): it belongs to someone else.
- Database: local PostgreSQL for development, Supabase free Postgres for the live site.
  - Connect from Render with Supabase's **shared pooler in session mode** (port 5432, IPv4).
    The direct connection is IPv6-only on the free plan, and Render's docs do not promise IPv6.
  - Render and Supabase both in Singapore (the nearest region to India that both offer).
  - All table setup lives in migration scripts that rebuild a new empty database on startup.
  - Turn off Supabase's automatic Data API: we only connect through `pg`. (README setup step.)
  - If we ever move databases, copy the data and the `seq` sequence value so `seq` continues.
- Redis (only for the 2-server extra): run locally to show it works.
- Code: a GitHub repo.

## Cost rule (fixed, never break it)

The whole project must be built and hosted completely free.

- Use only free plans or open-source tools. Prefer services that don't need a card.
- No free trials that start charging later.
- Before adding any service, check its official pricing page and report its free limits,
  whether it needs a card, and what happens when the limit is reached.
- If a feature can't be done for free, say so and suggest the closest free alternative.
  Never add anything paid without asking.
- Do not add a payment method to Render: without one, going over a limit suspends the service
  instead of charging.

### Design for the free limits
- Commentary: plan-ahead batches (see AI section), about one AI call per innings, only while
  fans are connected, templates when the AI limit is reached.
- AI budget: each AI feature (moderation, ask, commentary) has its own model and its own daily
  limit in config. Our code counts calls per feature in the database (survives restarts) and
  stops before the provider's limit. Moderation and "Ask the match" matter more than commentary.
- If AI moderation is unavailable, use a blocked-word check.
- Bandwidth (5 GB a month on Render and on Supabase): keep only balls from the last 10 match
  loops (innings are only 5 overs, so 10 loops is about 590 balls, 25 minutes, 290 KB) and
  delete older ones. Small, so a replay is fast on the free server: with 40 loops (1.2 MB),
  50 fans replaying at once delayed one live ball to other fans by 1.2 s (likely the network). Never reset `seq`. Never delete users or prediction points.
  The frontend loads the scorecard plus recent balls, then connects with `since=<lastSeq>`.
  It never uses `since=0`. Compress large HTTP responses. Explain this in the README.
- The server can restart at any time, so the match continues from the last saved ball.
- Read PORT, DATABASE_URL and API keys from environment variables. Only DATABASE_URL is required
  at startup; AI keys are optional until step 7 (features fall back to templates without them).

## Contract (automated tests use this, so match it exactly)

- `GET /api/health` -> `{ "status": "ok" }`
- `POST /api/auth/signup` `{email,password,name}` -> `{ "token", "user" }`
- `POST /api/auth/login` `{email,password}` -> `{ "token", "user" }`
- Auth uses a Bearer token
- `GET /api/matches`
- `GET /api/matches/:id/balls?since=<seq>` -> `{ "balls": [...] }`, every ball after `seq`
- WebSocket `/ws?matchId=<id>&since=<seq>`: each ball has `"type": "ball"` and an increasing integer `"seq"`
- `POST /api/matches/:id/predictions` `{innings, over, bucket}`, bucket is `0-5`, `6-10` or `11+`
- `GET /api/matches/:id/leaderboard`
- `POST /api/matches/:id/chat` `{text}`
- `POST /api/matches/:id/ask` `{question}` -> `{ "answer": "..." }`
- `POST /api/matches/:id/simulate` is admin only

The demo match has id `demo`, bowls at least one ball every 3 seconds, and loops forever.
Format: 5 overs per innings, 2 innings per loop. The timer bowls a ball about every 2.5 seconds
with **no pauses** between overs, innings or loops, so there is always a ball within 3 seconds.

## Design rules

### Balls and realtime
- Save a ball to the database first, then send it to fans. It must reach every fan within 1 second.
- `seq` never resets, even when the match loops or the server restarts.
- Id columns use `INTEGER GENERATED ALWAYS AS IDENTITY`, never `BIGSERIAL`/`BIGINT`: `pg` returns
  BIGINT as a string, and `seq` must be a JSON integer. This includes `balls.seq`.
- `run_no` counts the loops of the match. Store it with balls and predictions.
- On connect: start listening for live balls first and hold them, send missed balls from the
  database, send the held balls, then go live. Skip any ball with `seq <= lastSent`.
- After a server restart, the simulator continues from the saved state.
- Only one server bowls: a lease row (`simulator_leases`) renewed with every saved ball, in the
  same statement as the insert. Another server takes over when no ball was saved for 10 s; a
  stale leader notices on its next save and stops. On SIGTERM the leader releases the lease.
- Handover on deploy: a new server asks once, at startup (`handover_to` in the lease row). The
  leader sees it in its next save's reply, hands the lease over and waits. The new server bowls
  on time (last `bowled_at` + 2.5 s). Requests older than 30 s are ignored. Render's start
  command is `node server/src/index.js` (not npm), so SIGTERM reaches Node.
- The leader keeps all stored balls (10 loops) and upcoming planned balls in memory, and serves
  the scoreboard, `/balls` and WebSocket replays from them. It loads them once when it takes the
  lead (after an error, only newer balls) and drops old loops from memory when it deletes them.
  A server without the lease reads the database, with a 1-second scoreboard cache.
- Replays are paced: groups of about 50 balls, waiting until less than 64 KB is buffered for that
  fan; new balls stay held meanwhile. Close a fan whose replay makes no progress for 30 s, and a
  live fan with over 1 MB buffered. Incoming WebSocket messages are limited to 1 KB.
- Browser: reconnect with backoff and jitter and its last seq; 10 s without a message means the
  connection is lost (also checked when a hidden tab becomes visible); more than one loop behind
  means reload the scoreboard instead of replaying.
- Timer balls and admin "bowl" go through one queue, never together. An insert that adds no row
  is not a new ball. Admin speed (500–2,500 ms) returns to 2,500 ms after 2 minutes.
- `seq` increases but may skip numbers (a failed insert uses one up). Clients use `seq > last`.

### Scoring
- Wides and no-balls add runs but are not legal balls. Overs count legal balls only.
- Scoring is pure functions in `server/src/cricket/` (no database code). A no-ball gives a free
  hit; it carries over if the free hit is a wide or no-ball. No run-outs, leg-byes or super overs.
- Run rate = runs * 6 / legal balls. Handle zero legal balls.
- Example: 20 runs from 17 legal balls is 2.5 overs and a run rate of 7.06.

### Auth
- Hash passwords with async `crypto.scrypt` (never `scryptSync`, which would block live balls).
  Never return the hash. Store emails in lowercase.
- Roles are `fan` and `admin`, checked on the server. The token holds only the user id; the role
  is read from the database on every request.
- `requireAdmin` was written by Claude (chat), not by Claude Code. Review it when asked.
- Signup always creates a `fan` and ignores any `role` sent by the user. Create the admin with a seed script.

### Predictions
- A fan predicts the next over while the current one is being bowled. The server rejects it once
  the first ball of that over is bowled. After the last over of innings 1 the next over is
  innings 2 over 1; after innings 2 it is innings 1 over 1 of the next loop (`run_no` + 1).
- Database constraint: `UNIQUE (user_id, match_id, run_no, innings, over_no)`.
- Lock race: a prediction locks the lease row `FOR SHARE`, then reads the last ball in a new
  statement; the ball save updates that row. Scoring runs only on the leader, off the bowl
  queue, and changes only `open` rows (exactly once). Short overs are scored; unbowled overs void.
- 10 points for the right bucket and 3 for a neighbouring bucket. The statement is unclear on
  "the next one", so record this assumption in the README.

### Chat
- Check in this order: login, rate limit (5 messages per 10 seconds, else 429), blocked-word
  check (422), AI moderation (abusive gives 422), save, send.
- The blocked-word check runs first so obvious abuse never spends an AI call. If the AI is down
  or its daily limit is used up, the blocked-word result alone decides.

### AI
- Commentary never delays a ball. Send it later as a separate message with `"type": "commentary"`
  and the ball's `seq`.
- Plan-ahead commentary: the simulator generates an innings' balls in advance into a private
  `planned_balls` table, then one AI call writes commentary for the whole batch. The next innings
  is planned while the current one is bowled, so there is never a pause. Each ball is still saved
  and sent on its timer; its ready commentary follows as a separate message.
- Each commentary line may use only that ball and earlier balls, never later ones. Our code checks
  this, and replaces a line that breaks the rule with a template.
- Planned balls and their commentary stay private until bowled. No route, WebSocket message or
  "Ask the match" function may read `planned_balls`.
- If the AI is slow, fails or is out of quota, use templates (AI-written once during development,
  committed, filled in by our code) without delaying any ball.
- Budget: about 34,560 balls a day at 2.5 s. One call per innings (about 32 balls, 80 s) is about
  1,080 calls a day if fans watch all day; a limit of 80 calls covers about 1.8 hours of watched
  play, and templates cover the rest. Generate only while fans are connected.
- "Ask the match": the AI picks one of our fixed functions, our code gets the answer from the
  database, and the AI only words it. Check that every number in the answer is in the result.
  If no function fits, refuse.
- The AI never writes SQL and never calculates. Treat user questions as untrusted text.

## Build order

1. Setup: folders, health route, database, deployment
2. Auth and roles
3. Simulator and scoring, with unit tests
4. WebSocket and replay, with a 50-client test script
5. Predictions and leaderboard
6. Chat
7. AI commentary, then "Ask the match". Check requests per minute as well as per day for each
   model. The Groq safeguard model may allow only 3 per minute, too low for live chat moderation.
8. Mobile UI: loading, empty and error states, keyboard and screen-reader basics
9. Extras: innings summary with 3 highlights, offline scorecard (PWA), voice ask, wicket
   notifications, Redis across 2 servers

Step 6 also adds login limiting: count only failed logins, per email and IP together, so many
users behind one IP are not blocked.

Also needed: contract tests for every route above, and a README with setup, design and assumptions.
Tests use a separate local database and refuse to run unless the host is local and the database
name ends in `_test`. They never touch Supabase.

## Walkthrough questions to prepare

- How does a reconnecting fan get missed balls?
- How do we stop the AI from inventing stats?
- What breaks first at 100,000 fans?