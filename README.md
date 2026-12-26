# Krikbuzz Live

A real-time cricket match centre with AI. Our own simulator drives an always-live demo match
(`demo`). Fans get a live scoreboard, ball-by-ball feed, predictions, a leaderboard, chat and
"Ask the match".

**Live site:** https://krikbuzz-live-l6wm.onrender.com

Everything runs on free plans (see [Free-plan limits](#free-plan-limits)).

## Project layout

```
server/   Node + Express API (WebSocket and simulator are added in later steps)
client/   React + Vite web app (mobile-first)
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

To be filled in as each step is built.

### Bandwidth and old balls

Render and Supabase each allow 5 GB of traffic a month. A match loop is only 10 overs, so balls
pile up quickly (about 34,560 a day). To stop a `since=0` request from sending everything ever
stored:

- Only balls from the **last 40 match loops** are kept. Older ones are deleted.
- `seq` comes from a database sequence and **never resets**, even after deletion.
- Users and prediction points are never deleted.
- The web app loads the scorecard plus recent balls, then connects with `since=<lastSeq>`.
  It never asks for `since=0`.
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
- **Memory:** the leader keeps the current loop's balls and the upcoming plan in memory and
  answers the scoreboard and recent `/balls` from it. It reads the database only when it takes
  the lead or after an error. A server without the lease reads the database, with a 1-second
  scoreboard cache.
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
| Reloads after a restart or takeover (about 45 KB each, say 10 a day) | | about 14 MB |
| Scoreboard requests | answered from the leader's memory | 0 |
| **Total** | | **about 0.2 GB** (limit 5 GB; our own budget 2.5 GB) |

Render bandwidth (server → fans) is the tighter limit until step 4: the scoreboard response is
about 1 KB gzipped plus 0.3 KB of headers, every 3 s, so one tab open nonstop is about
1.1 GB a month. The page stops refreshing while its tab is hidden. Step 4's WebSocket sends
only new balls (about 300 bytes each), about 0.3 GB a month per nonstop tab.

## Assumptions

- Format: 5 overs per innings, 2 innings per loop, a ball about every 2.5 s with no pauses.
- Predictions: "3 points for the next one" is read as **either neighbouring bucket**
  (`0-5` ↔ `6-10` ↔ `11+`). Predicting `0-5` when the over made `11+` scores 0.
- Signup returns 201 (a new user was created); login returns 200.
- Cricket: no run-outs, leg-byes, wides that run to the boundary, or super overs. No wicket can
  fall on a free hit, and a free hit carries over a wide or no-ball. 5 bowlers bowl one over each.
- `over` is 1-based (the first over is 1); the score shows overs as completed overs, e.g. `2.5`.
- If the database is ever moved, the data and the `seq` value are copied so `seq` continues.

## Free-plan limits

| Service | Free limit | Card |
|---|---|---|
| Render web service | 750 h/month (one always-on service), 5 GB bandwidth, 0.1 CPU, 512 MB | No |
| Supabase Postgres | 500 MB, 5 GB egress, no backups, pauses after 1 week of inactivity | Not stated |
| UptimeRobot | 50 monitors, 5-minute checks | No |
| Gemini / Groq | Per-model limits, checked in step 7 | No |
