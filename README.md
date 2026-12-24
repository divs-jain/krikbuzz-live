# Krikbuzz Live

A real-time cricket match centre with AI. Our own simulator drives an always-live demo match
(`demo`). Fans get a live scoreboard, ball-by-ball feed, predictions, a leaderboard, chat and
"Ask the match".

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
npm test                      # runs the tests
```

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
4. Start command: `npm start`
5. Environment variables: `DATABASE_URL` (from Supabase) and `DATABASE_SSL=true`.
   Render sets `PORT` itself.
6. Never add a payment method. Without one, going over a free limit suspends the service
   instead of charging.

Check: `https://<your-app>.onrender.com/api/health` returns `{"status":"ok"}`.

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

## Assumptions

- Format: 5 overs per innings, 2 innings per loop, a ball about every 2.5 s with no pauses.
- Predictions: "3 points for the next one" is read as **either neighbouring bucket**
  (`0-5` ↔ `6-10` ↔ `11+`). Predicting `0-5` when the over made `11+` scores 0.
- If the database is ever moved, the data and the `seq` value are copied so `seq` continues.

## Free-plan limits

| Service | Free limit | Card |
|---|---|---|
| Render web service | 750 h/month (one always-on service), 5 GB bandwidth, 0.1 CPU, 512 MB | No |
| Supabase Postgres | 500 MB, 5 GB egress, no backups, pauses after 1 week of inactivity | Not stated |
| UptimeRobot | 50 monitors, 5-minute checks | No |
| Gemini / Groq | Per-model limits, checked in step 7 | No |
