# Krikbuzz Live

A real-time cricket match centre with AI. Our own simulator drives an always-live demo match
(`demo`). Fans get a live scoreboard, ball-by-ball feed, predictions, a leaderboard, chat and
"Ask the match".

**Live site:** https://krikbuzz-live-l6wm.onrender.com

Everything runs on free plans (see [Free-plan limits](#free-plan-limits)).

How it fits together, with diagrams: **[ARCHITECTURE.md](ARCHITECTURE.md)**.

## Test logins (public demo accounts)

These accounts are public on purpose, for trying the app. Don't reuse these passwords anywhere.

| Role | Email | Password |
|---|---|---|
| fan | `demo.fan@example.com` | `<FAN PASSWORD>` |
| admin | `demo.admin@example.com` | `<ADMIN PASSWORD>` |

## Feature status

| Feature | Status | Proof |
|---|---|---|
| M1 Auth and roles | Done | scrypt hashes, a 7-day token with only the user id, role read from the database on every request; live: `POST /api/matches/demo/simulate` gives 401 to a guest and 403 to a fan (`server/test/auth.test.js`) |
| M2 Live feed | Done | every ball saved with an increasing integer `seq`; overs count legal balls only; 20 runs from 17 legal balls is 2.5 overs and a run rate of 7.06 (`server/test/scoring.test.js`) |
| M3 Realtime | Done, except during a deploy | live, 50 fans: 9,552 balls delivered, 0 missing, 0 repeated, p99 154 ms; reconnects with `since=<last seq>` get every missed ball in order. During a deploy, fans on the old server wait about 9 s once ([measured](#latest-deploy-measurement)) |
| M4 Predictions | Done | live: the over being bowled and a second prediction both give 409; an over of 11 runs gave 10 points for `11+`, 3 for `6-10`, 0 for `0-5`; the leaderboard is pushed after each scored over |
| M5 Fan chat | Done | live: the 6th message in 10 s gives 429; blocked words give 422; 2 abusive messages without blocked words got 422 from AI moderation |
| M6a AI commentary | Partly | a line for every ball, sent after the ball so it never waits; AI lines for at most 90 innings a day (our limit under Groq's free plan; after half of it, every third innings), **templates** after that or when the AI is slow or down |
| M6b Ask the match | Done | 15 fixed functions; our code computes every number and checks it; unknown players and the future are refused; live: 3 questions answered correctly |
| M7 Product quality | Done | loading, empty and error states; keyboard and screen-reader basics; live Lighthouse: accessibility 100 on mobile and desktop, mobile layout shift 0.03 |
| G1 Redis across 2 servers | **Not done** | no Redis code. During a deploy two servers share balls through Postgres and chat through Postgres `LISTEN/NOTIFY` |
| G2 Innings summary with 3 highlights | Done | at the end of each innings our code writes the facts and the AI only picks 3 of them by number (our code picks them when the AI is unavailable) (`server/test/ai.test.js`) |
| Bonus: push notifications for wickets | **Not done** | no notification code |
| Bonus: offline scorecard (PWA) | Done | live: after one visit, a new page with no network showed the last score with "Offline · 01:10" (the time it was saved) |
| Bonus: voice "Ask the match" | Done | a Speak button using the browser's Web Speech API (Chrome, Edge, Safari; not Firefox). Not part of the automated tests |

## AI usage log

AI tools used:

- **Claude** (chat): planning and review.
- **Claude Code**: wrote the code, tests and docs, one step at a time; each commit carries a
  `Co-Authored-By: Claude` line.
- **Groq** (free plan), inside the app: commentary (`openai/gpt-oss-120b`), choosing the Ask
  function (`qwen/qwen3.8-27b`) and chat moderation (`openai/gpt-oss-20b`, backup
  `openai/gpt-oss-safeguard-20b`). Automated tests use a fake AI, never Groq.

What I decided and checked myself: the stack, free hosting with no card, the rules in
`CLAUDE.md` (seq never resets, save before send, the lease, the AI never calculates), the
build order, approving each step before the next, the light design, and the bug lists. I wrote
`requireAdmin` myself; Claude Code only reviewed it.

| Date | What the AI did | Mistakes found and fixed |
|---|---|---|
| 24 Dec | Step 1: folders, health route, migrations, Render and Supabase setup | |
| 25 Dec | Step 2: auth and roles | |
| 26 Dec | Steps 3–5: simulator and scoring with unit tests, the handover on deploy (tested with real deploys), WebSocket replay with a 50-fan load test, predictions | A `since=0` replay of 40 loops delayed one live ball by 1.2 s: we keep 10 loops instead |
| 26 Dec | Chat, AI commentary, innings summaries, Ask, mobile UI, offline app, voice Ask, contract tests. Stricter rules for Groq's commentary lines: no numbers, no pronouns, no "Bowler to Batter" openings, no repeated starts, lively words only when the facts support them | The first templates (written by AI during development) mentioned details our data doesn't have (covers, the rope, the keeper): our code now rejects such words in every line. A template said "1 balls". Claude Code used an emoji as an icon, against my rule |
| 26 Dec | Two UI designs | I rejected the first (dark navy, too heavy) and approved the light one |
| 27 Dec | Fixed 8 bugs from a review, each with a test, then tested the live site against `PROBLEM.md` | After a handover, the old server stopped sending balls to most of its fans and refused new ones (`simulator.match` was null); the first replay after a restart was slow; offline needed two visits; Ask had no answer for unknown players; blocked words missed spaced letters and Hindi script and blocked "we are tardy today"; a null character gave 500; tests failed on an empty database; templates claimed things that can be false ("gets off strike" on the last ball of an over) |
| 27 Dec | `restarting` message before a close, no layout shift while loading, a flaky chat test, a measured deploy | The live test found that Render does not pass on our close messages, and that fans on the old server get no balls for about 9 s during a deploy. The fix works locally, but the measurement showed it does not help on Render: written down below, not hidden |

## Latest deploy measurement

27 Dec 2026, 50 browser-like fans on the old server during a deploy: 0 balls lost or
repeated, bowling never paused (longest gap 2,673 ms), and each fan waited 8.1–9.4 s
(median 9.0 s) once for a ball, until the browser's 10-second silence rule reconnected it.
Details: [Fans on the old server during a deploy](#fans-on-the-old-server-during-a-deploy-27-dec-2026).

## Project layout

```
server/   Node + Express API, WebSocket hub and simulator
client/   React + Vite web app (mobile-first)
shared/   Pure code used by both: scoring rules, teams, building the scoreboard
scripts/  ws-load-test.js (50 WebSocket fans), make-icons.js, make-templates.js (run once)
```

In production, one Node process serves the API, the WebSocket and the built React files.

## Local setup

Needs Node 24 and PostgreSQL 17 from [Postgres.app](https://postgresapp.com) (free, open source).

1. Install Postgres.app, open it, and start a PostgreSQL 17 server (it listens on `localhost:5432`).
2. Create the database:

```bash
/Applications/Postgres.app/Contents/Versions/17/bin/createdb krikbuzz
```

3. Install and prepare the project:

```bash
cp .env.example .env          # then set DATABASE_URL=postgresql://<your-mac-username>@localhost:5432/krikbuzz
npm install                   # installs server and client packages
npm run migrate               # creates the tables
```

4. Set `JWT_SECRET` in `.env` (at least 32 characters, see `.env.example`).
5. Create the admin: set `ADMIN_EMAIL` and `ADMIN_PASSWORD` in `.env`, then `npm run seed:admin`.

### Tests

Tests use their own local database, `krikbuzz_test`, and empty its tables on every run.

```bash
/Applications/Postgres.app/Contents/Versions/17/bin/createdb krikbuzz_test   # once
npm test
```

`npm test` sets `DATABASE_URL` and a test-only `JWT_SECRET` itself, so `.env` is not used.
`test/helpers.js` refuses to run unless the database host is local **and** the name ends in
`_test`, so tests can never touch Supabase.

### WebSocket load test

With a server running (`npm start`, or the live site):

```bash
npm run loadtest -- --url http://localhost:3000 --clients 50 --seconds 60 --reconnecters 10
npm run loadtest -- --url http://localhost:3000 --since0      # all 50 replay everything at once
npm run loadtest -- --url https://krikbuzz-live-l6wm.onrender.com --minutes 5   # during a deploy
```

Each fan reconnects like the browser does (after code 1012 or a lost connection, with its last
seq). At the end the script asks `GET /api/matches/:id/balls?since=<seq>` for the true list and reports, per fan, missing,
repeated and out-of-order balls, plus delivery times (p50, p99, max, how many over 1 s) and the
spread between fans. It exits with an error if anything is wrong.

On a Mac, run it with `caffeinate -i npm run loadtest ...`, which keeps the Mac awake. A
sleeping Mac freezes the test fans and makes the server look broken: one of our runs stopped
receiving balls at the exact second the Mac went to sleep.

Run in development (two terminals):

```bash
npm run dev:server            # API on http://localhost:3000
npm run dev:client            # React on http://localhost:5173 (forwards /api to :3000)
```

Run like production (one process):

```bash
npm run build && npm start    # everything on http://localhost:3000
```

## Live setup (all free, no card)

### 1. Database: Supabase

1. Create a project. Region: **Southeast Asia (Singapore)**, the same region as Render.
2. **Turn off the Data API.** We only connect with `pg`, so Supabase's automatic REST API is not
   needed and should not expose our tables. Untick "Enable Data API" when creating the project.
   If you missed it, turn it off in the project settings under Data API.
3. Click **Connect** and copy the **Session pooler** string (host `aws-…pooler.supabase.com`,
   port `5432`, user `postgres.<project-ref>`). Do not use the direct connection: on the free plan
   it is IPv6 only, and Render connects over IPv4. Do not use the transaction pooler (port 6543).
4. Put your database password into that string. This is `DATABASE_URL`.

No tables need to be created by hand: the server runs the migrations every time it starts.

### 2. Server: Render

1. Push this repo to GitHub.
2. In Render: **New → Web Service**, pick the repo, plan **Free**, region **Singapore**.
3. Build command: `npm install --include=dev && npm run build`
   (`--include=dev` makes sure Vite is installed even when Render sets production mode.)
4. Start command: `node server/src/index.js`
   (Node directly, not through npm, so Render's SIGTERM reaches our shutdown code.)
5. Environment variables: `DATABASE_URL` (from Supabase) and `DATABASE_SSL=true`.
   Render sets `PORT` itself.
6. Never add a payment method. Without one, going over a free limit suspends the service
   instead of charging.

5b. Also set `JWT_SECRET` (a different random value from your local one).

Check: `https://<your-app>.onrender.com/api/health` returns `{"status":"ok"}`.

### Create the admin on Supabase

Render's free plan has no shell, so run the admin script **from your laptop**, connected to
Supabase:

1. Create `.env.supabase` in the project root (git ignores it, like every `.env.*` file):
   ```
   DATABASE_URL=<Supabase session pooler string>
   DATABASE_SSL=true
   ADMIN_EMAIL=<admin email>
   ADMIN_PASSWORD=<strong password>
   ```
2. Run `ENV_FILE=.env.supabase npm run seed:admin`. It prints the database host it wrote to;
   check that it is the `pooler.supabase.com` host.
3. Log in as the admin on the live site, then delete `.env.supabase`.

Running it again is safe: an existing user with that email becomes admin with the new password.

### 3. Keep it awake: UptimeRobot

Render's free plan stops a service after 15 minutes without incoming traffic. Create a free
UptimeRobot **HTTP(s)** monitor for `https://<your-app>.onrender.com/api/health`, every
5 minutes. This route does not touch the database, so the pings cost almost nothing.

## Design

### Bandwidth and old balls

Render and Supabase each allow 5 GB of traffic a month. A match loop is only 10 overs, so balls
pile up quickly (about 34,560 a day). To stop a `since=0` request from sending everything ever
stored:

- Only balls from the **last 10 match loops** are kept (about 590 balls, 25 minutes of play,
  290 KB as JSON). Older ones are deleted, from the database and from memory. Why so few: a
  replay must be fast on a small server. See [Live test results](#live-test-results).
- `seq` comes from a database sequence and **never resets**, even after deletion.
- Users and prediction points are never deleted.
- The web app loads the scoreboard (with this loop's balls), then connects with
  `since=<lastSeq>`. It never asks for `since=0`. If it is more than one loop behind, it
  reloads the scoreboard instead of replaying.
- HTTP responses over 1 KB are gzip-compressed.

### Auth

- Passwords are hashed with Node's built-in `crypto.scrypt` (async, so it never delays live
  balls), with a random salt per user, and stored as `salt:hash`. The hash is never sent out.
- Emails are trimmed and stored lowercase. The database rejects uppercase emails.
- The token (JWT, 7 days) holds only the user id. The role is read from the database on every
  request, so removing an admin role takes effect at once.
- Signup never reads `role`; the database default makes every new user a `fan`.
- Duplicate signups are caught by the database `UNIQUE` constraint (returns 409), which also works
  when two signups arrive at the same moment.
- Login gives one message for a wrong email and a wrong password, so nobody can find out which
  emails have accounts.
- The web app keeps the token in `localStorage` so a reload keeps you logged in. Trade-off: if
  someone ran their own script on our page, they could read it. Acceptable for this demo.

| Route | Success | Errors |
|---|---|---|
| `POST /api/auth/signup` | 201 `{token, user}` | 400 bad input, 409 email taken |
| `POST /api/auth/login` | 200 `{token, user}` | 400 bad input, 401 wrong email or password |
| `GET /api/auth/me` | 200 `{user}` | 401 no or bad token |
| `POST /api/matches/:id/simulate` | admin only | 401 no or bad token, 403 not admin |

`user` is always `{id, email, name, role}`. Every error is `{"error": "<message>"}`.

### Simulator

- Each innings is generated in advance into `planned_balls` (private: never read by any route).
  "Bowling" a ball copies the next planned ball into `balls` (public). The next innings is
  planned when the current one starts, so there is never a pause.
- A ball is bowled about every 2.5 s, with no pauses between overs, innings or loops.
- The next ball is always "the first planned ball after the last saved ball". After a restart
  or a failed save, the simulator just asks again and gets the same ball: nothing is skipped
  or bowled twice. `UNIQUE (match_id, run_no, innings, ball_index)` on `balls` is a second guard.
- **One simulator only:** a lease row in `simulator_leases`. The leader renews it in the same
  SQL statement that saves each ball, and the ball is inserted only if the renewal succeeded.
  Another server takes over when no ball has been saved for 10 s. A stale leader that wakes up
  finds its save inserts nothing, sees another owner, and stops.
- **Handover on deploy:** a newly started server asks once, at startup, to take over: it writes
  itself into `handover_to` in the lease row. The leader sees the request in the reply to its
  next ball save, gives the lease to the new server and goes back to waiting. The new server
  bowls its first ball 2.5 s after the leader's last ball (both times from the database clock).
  A server asks only once, so the lead can't bounce back and forth, and requests older than
  30 s are ignored. Backups: the leader also releases the lease on SIGTERM, and the 10-second
  takeover still works if both fail.
- **Memory:** the leader keeps every stored ball (the last 10 loops, about 290 KB) and the
  upcoming plan in memory, and answers the scoreboard, `GET /api/matches/:id/balls?since=<seq>` and WebSocket replays from it.
  It loads all balls once when it takes the lead; after an error it reads only the newer ones.
  Old loops are removed from memory when they are deleted from the database. A server without
  the lease reads the database, with a 1-second scoreboard cache.
- Timer balls and admin `bowl` requests go through one queue, so they never run together.
- `seq` always increases but can skip numbers (a failed insert uses one up). Clients should
  ask for `seq > lastSeq`, never `lastSeq + 1`.

Admin route `POST /api/matches/:id/simulate`:

| Body | Effect |
|---|---|
| `{"action":"bowl"}` | Bowls the next ball now and returns `{ball}`. The timer keeps running. |
| `{"action":"speed","msPerBall":1000}` | 500–2,500 ms per ball, back to 2,500 ms after 2 minutes. |

There is no pause: the demo must always bowl at least every 3 seconds. Errors: 400 bad body,
404 unknown match, 503 simulator not running on this server.

### Realtime (WebSocket)

`/ws?matchId=<id>&since=<seq>` (the match id is `demo`) shares the HTTP server and port. Messages are JSON:

| Message | When |
|---|---|
| `{"type":"hello","matchId","lastSeq","oldestSeq","runNo","gap"}` | first, once per connection |
| `{"type":"ball","seq",...}` | each missed ball, then each new ball (same fields as `GET /api/matches/:id/balls?since=<seq>`) |
| `{"type":"commentary","seq","text","source"}` | right after each ball (`source`: `ai` or `template`) |
| `{"type":"summary","runNo","innings","text","highlights","source"}` | after the last ball of an innings |
| `{"type":"leaderboard","top"}` | after hello, and 1 s after an over that changed the top 20 |
| `{"type":"chat","id","name","text","createdAt"}` | each new chat message |
| `{"type":"error","error"}` | before closing with 4400 (bad `since`) or 4404 (unknown match); the browser stops retrying |
| `{"type":"restarting"}` | before closing with 1012 when the server shuts down; the browser reconnects 0.2–1 s later |

`since` missing = new balls only. `since` ahead of the server = new balls only, and
`hello.lastSeq` is lower than the fan's seq, so the browser reloads. `gap: true` = some balls
the fan asked for were already deleted (older than the 10 loops we keep).

How a connecting fan gets missed balls without repeats or holes (`server/src/realtime/hub.js`):

1. The fan is added as "joining": from now on new balls are **held** for it, not sent.
2. Its missed balls (`seq > since`) are read: from memory on the leader, else the database.
3. `hello`, then the missed balls in groups of 50. After each group the hub waits until less
   than 64 KB is waiting to be sent to that fan, so a `since=0` replay (about 290 KB) never
   piles up in memory. A fan whose waiting data does not go down for 30 s is closed.
4. The held balls are sent, repeated until none are left.
5. The fan becomes "live". Every send skips `seq <= lastSent`, which removes the overlap
   between the replay and the held balls.

New balls: the leader's simulator tells the hub at once after each save (memory, no database
read). A server without the lease checks the database every 400 ms while it has fans, so its
fans get each ball within about 0.5 s. During a handover, each hub simply switches source.

Other rules: a live fan with more than 1 MB waiting is closed (its browser reconnects with its
last seq). A ping every 30 s; a connection that missed the last pong is closed. Fans never
need to send us anything, so incoming messages over 1 KB close the connection (code 1009).
On shutdown every fan first gets `{"type":"restarting"}`, then code 1012 ("service restart"),
and reconnects to the new server. (On Render neither arrives: see the deploy measurement.)

Browser (`client/src/useMatchFeed.js`): reconnects after a random wait up to 1, 2, 4 … 30 s
(the randomness spreads out many fans who lost the same server). No message for 10 s means
the connection is lost (also checked when a hidden tab becomes visible again). The `online`
event reconnects at once. `restarting` reconnects after 0.2–1 s without waiting for the
close; `error` (or close code 4400 or 4404) stops retrying. The page shows **Live**, **Reconnecting…** or an error.

### Predictions and leaderboard

| Route | Answer |
|---|---|
| `POST /api/matches/:id/predictions` `{innings, over, bucket}` (login) | 201 `{prediction}`; 400 bad input, 401 not logged in, 404 unknown match, 409 over started / will not be bowled / already predicted, 503 try again |
| `GET /api/matches/:id/predictions/mine` (login) | my last 10 predictions with status, runs and points, plus `me: {rank, points, exactHits}` |
| `GET /api/matches/:id/leaderboard` | top 20 `{rank, name, points, exactHits, predictions}`, plus `me` when logged in |

- **Which over:** the server picks the loop (`run_no`) from the last bowled ball, never from the
  client. Any over of the current loop that hasn't started is accepted; during the last over of
  innings 2 (or once innings 2 ended) also innings 1 over 1 of the next loop. Only bowled balls
  are used, so nothing about the planned balls leaks. The web page offers only the over after
  the over of the last ball.
- **Locking (the race):** an over locks when its first ball (wide and no-ball included) is saved.
  The ball is saved in one statement that also updates the lease row. A prediction runs in a
  transaction that first locks that row with `FOR SHARE`, then reads the last ball in a new
  statement, then inserts. So the database orders the two: a prediction that arrives during the
  ball save waits and then sees the ball (409); a ball that arrives during a prediction waits a
  few ms for it to commit. `lock_timeout` and `idle_in_transaction_session_timeout` (1 s each)
  stop a stuck request from holding the lock longer; the user then gets 503.
- **One per over:** `UNIQUE (user_id, match_id, run_no, innings, over_no)`; no changes later.
- **Scoring:** only the simulator leader scores, in its own queue (it never delays a ball). After
  each ball that ends an over, and when a server takes the lead, it scores every over that still
  has open predictions: finished overs get `over_runs` (all runs, extras included) and points,
  overs that will never be bowled become `void` (0 points). One statement updates the prediction
  and the leaderboard totals together, and only rows still `open` change, so each prediction is
  scored exactly once even after a restart or with two servers.
- **Leaderboard:** total points across all loops. Ties: more exact hits (10-pointers) first; fans
  equal on both share a rank (`=3`). About 1 s after an over ends, each hub checks a tiny version
  (the last scoring time) and, only if it changed and the top 20 differ, sends
  `{type: "leaderboard", top}` over the WebSocket. New fans get it after `hello`.
- **Privacy:** no route or message shows other fans' buckets, emails or ids.
- **Connections:** the simulator has its own 1-connection pool and the API 4, so a burst of
  predictions can't make a ball wait for a connection (Supabase free plan: pool size 15).

Deleting test users (their predictions and totals go with them, `ON DELETE CASCADE`):

```sql
DELETE FROM users WHERE email LIKE 'live-test-%@example.com';
```

### Chat

`POST /api/matches/demo/chat {text}` runs these checks in order:

1. Login (401).
2. At most 5 messages per user in 10 seconds (429 with `Retry-After`).
3. Length 1–300 after trimming (400).
4. **Blocked-word check** (422). Our own list of English and Hindi/Hinglish abuse, in Latin
   and in Hindi script (`server/src/chat/blockedWords.js`), runs first, so obvious abuse never
   spends an AI call. Whole words only. Letters typed one by one ("f u c k", "c h u t i y a")
   are joined back into a word; ordinary words are never joined, so "we are tardy today" and
   "swan kerala fans" are not blocked.
5. **AI moderation** (422 if abusive). `gpt-oss-20b` is tried first, then
   `gpt-oss-safeguard-20b`, in at most 2.3 s in all. If both are down or their daily limit is
   used up, the blocked-word result alone decides.
6. Save, then send to every fan.

How a message reaches fans on every server: the insert statement also runs
`pg_notify('chat', ...)`. Every server keeps one database connection that runs `LISTEN chat`,
and its hub sends each message to its live fans. If that connection drops, it reconnects and
catches up from the last message id it saw. Only the newest 500 messages are kept.
`GET /api/matches/:id/chat` returns the last 50. The page loads them again after every reconnect, because
messages sent while a fan was away are not replayed.

Failed logins are limited too: 5 per 15 minutes for each email and IP **together**. Many fans
behind one IP (a college network) are not blocked by one person's mistakes, and one attacker
can't lock out someone else's email from another IP. Only failures count; a success clears it.

### AI (Groq free plan)

Every AI feature has its own model and its own limits in `server/src/ai/models.js`. They are
set about 10% under Groq's free limits:

| Feature | Model | Our limit |
|---|---|---|
| Chat moderation | `openai/gpt-oss-20b`, backup `openai/gpt-oss-safeguard-20b` | 8/min (backup 2/min), 90/day |
| Ask the match | `qwen/qwen3.8-27b` | 8/min, 90/day |
| Commentary | `openai/gpt-oss-120b` | 8/min, 90/day, 180K tokens/day |

How calls are counted (`server/src/ai/budget.js`):

- Per day: our code counts calls and tokens for each model in the `ai_usage` table, so the
  counts survive restarts.
- A call is reserved before it is sent, with one conditional statement, so two servers can't
  both take the last call.
- Per minute: counted in memory.
- If Groq answers 429, that model is paused.

Automated tests use a fake AI (`server/test/fakeAi.js`) and never call Groq.

**Commentary** (`server/src/ai/commentary.js`):

- The simulator plans each innings in advance in the private `planned_balls` table. The leader
  then makes **one AI call for the whole innings**: one line per ball, plus its pick of the 3
  best summary facts.
- It calls only while fans are connected, and at most once per innings, even across restarts:
  a row in `commentary_requests` claims the innings first.
- After half the day's budget is used, only every third innings gets a call.
- Our code checks every line before it can be shown (`checkLine`). Its numbers, player names
  and event words ("out", "four", "six", "wide", "no-ball", "free hit") must fit **that ball
  and earlier balls only**.
- A line may not mention anything the ball data doesn't contain. That rules out shot type
  (drive, pull, flick), direction or field position (covers, third man, the rope), fielders or
  the keeper, the crowd, the pitch, the kind of delivery (short, yorker, spin) and the umpire.
  The AI is told this, and our code rejects any line with such words (`mentionsMissingDetail`).
  The templates follow the same rule, and a test runs every template through the same check.
- A line that fails the check, or is not ready when its ball is bowled, is replaced by a
  template. The templates were written once by the AI during development, corrected by hand
  and committed in `templates.json`; our code fills in the names.
- The ball is always sent first, on time. Its line follows as a separate message:
  `{"type":"commentary","seq","text","source"}`.
- **Innings summary** (after the last ball, `{"type":"summary","text","highlights",...}`):
  - Our code writes the summary sentence (score, overs, run rate, result of the chase) and
    up to 10 true facts from the balls. Examples: "Over 2.3: X dismissed Y (caught)",
    "Z top-scored with 31 off 14 balls", "Over 4 cost 17 runs".
  - The AI only picks the best 3 facts **by number**. It writes no text in the summary.
  - A pick that isn't 3 different numbers from the list is ignored, and our code picks
    instead (wickets, top scorer and sixes first).
- Lines and summaries are saved privately (`planned_commentary`) and read only for balls that
  have been bowled. No route or message reads `planned_balls`.

Measured with one real call (before the missing-detail rule): 31 of 31 lines passed the check. The call took 1.9 s and used
about 3,600 tokens, so about 50 innings a day get AI commentary.

**Ask the match** (`server/src/ai/ask.js`), `POST /api/matches/:id/ask {question}` → `{ "answer": "..." }`. No login,
20 a minute per IP.

1. Questions about the future ("who will win", "next ball", "predict") are refused at once.
2. One AI call only **picks** one of 15 fixed functions and its arguments: score, top scorer,
   best bowler, a batter, a bowler, extras, boundaries, run rate, chase, last wicket, last over,
   previous result, who is batting and bowling now, wickets fallen, most fours or sixes. The
   question is sent as untrusted data. A question about a player who is not in this match
   ("How many runs did Virat Kohli score?") gets "I don't have data on that player in this
   match." from our code, without an AI call.
3. Our code checks the pick: a known function, a real innings, a player who has appeared.
4. Our code computes the answer from **bowled balls of the current loop** (never planned
   ones) and writes the sentence. It also checks that every number in the answer is one it
   computed.
5. If no function fits, the answer is a refusal. If the AI is unavailable, keyword matching
   picks the function.

The AI never writes SQL, never calculates and never writes the answer, so it can't invent a
statistic.

### Offline and voice

- **Installable app:** the page has a manifest and icons. `scripts/make-icons.js` draws the
  icons with no libraries.
- **Service worker** (`client/public/sw.js`):
  - It tries the network first and uses saved copies only when offline.
  - It saves only the app's files and the scoreboard (`GET /api/matches/<id>`). Offline, the
    page shows the last scorecard with "Offline · 01:10", the time it was saved.
  - It never saves login, chat, predictions, Ask, the leaderboard or `GET /api/matches/:id/balls?since=<seq>`.
  - When it installs, it saves the page, its JS and CSS, the font and the scoreboard at once,
    so the site works offline after one visit. A new version deletes the old saved files, and
    the page is always fetched from the network first, so a new design shows after an update.
- **Voice Ask** uses the browser's Web Speech API. The Speak button appears only in browsers
  that have it (Chrome, Edge and Safari; not Firefox). **Chrome sends the audio to Google's
  servers** to turn it into text; we never receive or store audio, only the text question.

### Scoring rules

| Event | Runs | Legal ball | Ball faced | Against bowler | Strike |
|---|---|---|---|---|---|
| Runs off the bat | runs | yes | yes | yes | swaps on 1 or 3 |
| Wide | 1 extra | no | no | yes | no change |
| No-ball | 1 extra + bat runs | no | yes | yes | swaps on odd bat runs; next ball is a free hit |
| Byes | extras | yes | yes | no | swaps on 1 |
| Wicket | 0 | yes | yes | yes, and the wicket | new batter on strike |
| 6th legal ball | | | | | batters swap ends |

An innings ends after 5 overs (30 legal balls), at 10 wickets, or when the chasing team reaches
the target (even mid-over). Run rate = runs × 6 / legal balls, 0 when there are none.

### Free-plan bandwidth estimate

Supabase egress (database → server), one fan tab open nonstop for 30 days:

| Traffic | Size | Per month |
|---|---|---|
| Saving a ball (one statement, reply about 170 bytes) | 34,560 balls a day | about 180 MB |
| Planning an innings (about 1,080 a day) and deleting old loops (about 540 a day) | under 300 bytes each | about 7 MB |
| Loading all stored balls when taking the lead (about 290 KB, say 10 a day) | | about 90 MB |
| Scoreboard, `GET /api/matches/:id/balls?since=<seq>` and WebSocket replays | answered from the leader's memory | 0 |
| A server without the lease (only during a handover, or with 2 servers) | empty replies every 400 ms | small |
| Predictions: open-overs check and leaderboard version after each over (about 0.3 KB) | 5,400 overs a day | about 50 MB |
| Predictions: placing, scoring, `mine` and top-20 reads (about 1.5 KB each) | 10 fans predicting 2 h a day | about 0.2 GB |
| **Total** | | **about 0.55 GB** (limit 5 GB; our own budget 2.5 GB) |

Render bandwidth (server → fans): the WebSocket sends only new balls, about 480 bytes each, so
one tab open nonstop for 30 days is about 0.5 GB a month (34,560 balls a day). Opening the page
costs one scoreboard (about 3 KB gzipped). Five fans watching all month would use the 5 GB, but
a fan watches for minutes, not a month. If needed, WebSocket compression (`perMessageDeflate`)
would cut this, at some CPU cost. A leaderboard message (about 1.3 KB) is sent only after an over that
changed the top 20: at most about 0.2 GB a month per nonstop tab if someone scores every over.

### Live test results

Run from one Mac against the live site, with `npm run loadtest`. Times are arrival minus
`bowledAt`; the Mac's clock was about 96 ms slow, so real times are about 96 ms longer than
the measured ones shown here.

| Test (26 Dec 2026) | p50 | p99 | Slowest | Missing / repeated / out of order | Longest gap between balls |
|---|---|---|---|---|---|
| 50 fans, 10 min, 10 reconnecting, one deploy in the middle | −37 ms | 47 ms | 272 ms | 0 / 0 / 0 | 2,518 ms |
| since=0, 50 fans at once, 40 loops kept (about 1.2 MB each, 60 MB in all) | | | | 0 / 0 / 0 | 2,596 ms |
| — 5 normal fans watching during that replay | −24 ms | 329 ms | 1,072 ms | 0 / 0 / 0 | |
| since=0, 50 fans at once, 10 loops kept (582 balls, about 280 KB each, 14 MB in all) | −25 ms | 61 ms | 166 ms | 0 / 0 / 0 | 2,527 ms |
| — 5 normal fans watching during that replay | −21 ms | 91 ms | 91 ms | 0 / 0 / 0 | |
| With AI commentary and chat: 50 fans, 4 min, 10 reconnecting (271 connections) | 26 ms | 122 ms | 139 ms | 0 / 0 / 0 | 2,535 ms |

In the commentary run, every ball got its commentary message at most 4 ms after the ball
(92 balls: 46 AI lines, 46 templates, because after half the day's budget only every third
innings uses the AI). Ask answered in about 0.4 s. Chat: a clean message was saved in 0.7 s
and pushed to fans; blocked words got 422 and the 6th message in 10 s got 429.

With 10 loops, replays took 527 ms (p50) and at most 3.6 s. A ball bowled during a fan's own
replay waited at most 207 ms for it to finish.

During the 40-loop replay one live ball reached one normal fan after about 1.2 s. The
**likely cause was the network, not proven**: the server kept bowling on time (the timer
slipped at most 96 ms, so Node was not blocked), and the 5 watching fans got that ball up to
1 s apart although the server sends a ball to all fans in the same loop. Filling the test Mac's
own connection with another download did not reproduce it, so the full outgoing connection of
the free Render server (or its proxy) is the most likely place. We did not add a replay limit,
because it would delay the held balls of replaying fans even more. Instead we send less: only
10 loops are kept, so a `since=0` replay is about 290 KB.

### Fans on the old server during a deploy (27 Dec 2026)

When we deploy, Render starts the new server, our new server takes over the bowling (the
handover), Render moves new connections to it, and then stops the old server. Measured with
50 fans that behave like the browser, connected to the old server before a deploy:

| What | Result |
|---|---|
| Balls lost or repeated | 0 |
| Bowling during the deploy | no pause (longest gap between balls 2,673 ms) |
| Last ball the old server delivered | the one bowled just before the handover |
| How fans left the old server | 24 by the browser's "10 s without a message" rule, 26 because the connection dropped (code 1006), all within 0.5 s of each other |
| Fans that received `{"type":"restarting"}` | 0 of 50 |
| Longest wait for one ball, per fan | 8.1–9.4 s (median 9.0 s) |
| Longest time with no new ball, per fan | 10.6–11.9 s (normally 2.5 s) |

On Render, the old server's connections stop receiving anything at the moment of the switch,
before our shutdown code runs, so neither the `restarting` message nor the 1012 close reaches
fans there. (Both work locally and in the tests, and help on hosts that pass them on.) What
brings fans back is the browser's 10-second silence rule: it reconnects with its last `seq`
and gets the missed balls, so nothing is lost, but each fan waits about 9 seconds once per
deploy. A shorter silence limit (for example 6 s, still more than two balls) would cut that
wait to about 5 s; we kept 10 s.

## What breaks first at 100,000 fans

Today the app runs on one free server (0.1 CPU, 512 MB), sized for about a hundred fans.

1. **Memory and CPU on one server.** Each open WebSocket costs memory, and every ball is
   written to every socket. 100,000 sockets won't fit in 512 MB, and 0.1 CPU can't write
   40,000 messages a second.
   - Fix: many servers behind a load balancer, each holding a share of the fans. The servers
     already share balls (from the database) and chat (through NOTIFY), so this works; Redis
     pub/sub would replace the 400 ms polling.
2. **Bandwidth.** 100,000 fans × 480 bytes per ball, every 2.5 s, is about 19 MB a second.
   Render's free 5 GB a month would last about 4 minutes (then the service is suspended).
   - Fix: a paid plan or a CDN. Sending less also helps: compression, and short field names.
3. **Chat grows much faster than balls.** A ball is one message to every fan. Chat is every
   message to every fan, so the number of sends is messages × fans. 1,000 fans each chatting
   once every 10 s is 100 messages a second × 100,000 fans = 10 million sends a second,
   250 times the ball traffic. AI moderation (8 a minute) would also fall back to the
   blocked-word check almost at once.
   - Fix: chat rooms of a few hundred fans each, sending each room's messages together once a
     second, and slow mode when busy.
4. **Prediction rush.** Most fans predict just before an over starts, which means thousands
   of inserts in a few seconds through a pool of 4 connections.
   - Fix: a bigger pool, or a queue that saves them in groups. The leaderboard would read
     precomputed ranks.
5. **AI.** Free daily limits are about 90 calls per feature. Commentary already falls back to
   templates and Ask to keywords, so the site keeps working without AI.

None of these fixes is free, so they are not built. The free design instead keeps the site
working and inside its limits for a demo-sized audience.

## Assumptions

- Format: 5 overs per innings, 2 innings per loop, a ball about every 2.5 s with no pauses.
- Predictions: "3 points for the next one" is read as **either neighbouring bucket**
  (`0-5` ↔ `6-10` ↔ `11+`). Predicting `0-5` when the over made `11+` scores 0.
- Predictions: runs of an over include all extras. An over cut short by the end of the innings
  is scored with the runs made; an over that is never bowled is void (0 points).
- Leaderboard ties: points, then exact hits; fans equal on both share a rank.
- Signup returns 201 (a new user was created); login returns 200.
- Cricket: no run-outs, leg-byes, wides that run to the boundary, or super overs. No wicket can
  fall on a free hit, and a free hit carries over a wide or no-ball. 5 bowlers bowl one over each.
- `over` is 1-based (the first over is 1); the score shows overs as completed overs, e.g. `2.5`.
- If the database is ever moved, the data and the `seq` value are copied so `seq` continues.
- Ask the match needs no login (limited per IP). It answers only about the current loop's
  bowled balls and the previous loop's result.
- Chat needs a login. Moderation allows banter about teams and players; abuse of people is
  blocked.

## Free-plan limits

| Service | Free limit | Card |
|---|---|---|
| Render web service | 750 h/month (one always-on service), 5 GB bandwidth, 0.1 CPU, 512 MB | No |
| Supabase Postgres | 500 MB, 5 GB egress, no backups, pauses after 1 week of inactivity | Not stated |
| UptimeRobot | 50 monitors, 5-minute checks | No |
| Groq (AI) | Per model, per minute and per day, e.g. 10 requests/min, 100/day, 8K tokens/min, 200K tokens/day for `qwen3.8-27b`; over the limit it answers 429 (no charge) | No |
