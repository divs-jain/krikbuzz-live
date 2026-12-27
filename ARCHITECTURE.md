# Krikbuzz Live: architecture

A live cricket match centre. There are no real matches: our own simulator bowls an
always-live demo match (`demo`), 5 overs per innings, one ball about every 2.5 seconds,
looping forever. Everything runs on free plans.

## 1. The system

```mermaid
flowchart LR
  B["Browser<br/>React app, mobile-first<br/>service worker for offline"]
  subgraph R["One Node server on Render (free plan)"]
    API["Express API<br/>auth, matches, predictions,<br/>chat, ask, simulate"]
    HUB["WebSocket hub<br/>/ws"]
    SIM["Simulator<br/>only the lease holder bowls"]
    SC["Scorer<br/>predictions after each over"]
    AI["AI service<br/>commentary, Ask, moderation"]
  end
  DB[("Supabase Postgres")]
  G["Groq API<br/>free plan"]
  UR["UptimeRobot<br/>every 5 minutes"]

  B <-->|"HTTPS: JSON"| API
  B <-->|"WebSocket: balls, commentary,<br/>chat, leaderboard"| HUB
  SIM -->|"each new ball"| HUB
  SIM -->|"each new ball"| SC
  API --> DB
  HUB --> DB
  SIM --> DB
  SC --> DB
  AI --> DB
  AI -->|"commentary: 1 call per innings<br/>Ask and moderation: 1 call each"| G
  UR -->|"GET /api/health"| API
```

- One Node process serves the API, the WebSocket and the built React files, on one port.
- Postgres stores users, balls, predictions, chat and AI usage counts. All tables are built by
  migration scripts when the server starts.
- During a deploy two servers run for a short time. A **lease row** in the database decides
  which one bowls. Chat reaches the fans of both through Postgres `LISTEN/NOTIFY`.
- UptimeRobot calls `/api/health` every 5 minutes, so the free server never spins down.

## 2. One ball, from plan to fan

```mermaid
sequenceDiagram
  participant S as Simulator (leader)
  participant DB as Postgres
  participant AI as Commentary service
  participant G as Groq
  participant H as WebSocket hub
  participant F as Fans
  S->>DB: plan the next innings into planned_balls (private)
  AI->>G: one call: a line for every planned ball (only while fans are connected)
  G-->>AI: lines
  AI->>DB: checked lines into planned_commentary (private)
  Note over S: every 2.5 s
  S->>DB: one statement: insert the ball (gets the next seq) and renew the lease
  DB-->>S: seq, bowled_at, any handover request
  S->>H: the saved ball
  H->>F: {"type":"ball", "seq": ...}
  H->>F: {"type":"commentary", "seq": ...} (the AI line, or a template)
```

- A ball is **saved first, then sent**. `seq` comes from the database, so it never repeats and
  never resets, also across loops and restarts.
- Commentary never delays a ball: it is sent after the ball as its own message. Each line may
  use only facts of that ball and earlier ones; our code checks every line and replaces a line
  that breaks a rule with a template.
- Planned balls and their lines stay private until bowled. No route, WebSocket message or
  "Ask the match" function reads `planned_balls`.

## 3. A fan reconnects

```mermaid
sequenceDiagram
  participant F as Browser
  participant H as WebSocket hub
  participant D as Stored balls (memory on the leader, else Postgres)
  F->>H: connect /ws?matchId=<id>&since=<seq> (its last seq)
  Note over H: 1. add the fan as "joining": new live balls are HELD, not sent
  H->>D: 2. read balls with seq > since
  H->>F: hello, then the missed balls in groups of 50
  H->>F: 3. the held balls
  Note over H: 4. the fan is "live": skip any ball with seq <= last sent
  H->>F: new balls as they are bowled
```

Holding live balls **before** reading the missed ones means no ball can fall in between, and the
"skip seq <= last sent" rule removes the overlap. The browser reconnects with a random growing
wait and its last `seq`; 10 seconds without a message counts as a lost connection.

## 4. Data model

```mermaid
erDiagram
  matches ||--o{ balls : "has"
  matches ||--o{ planned_balls : "plans"
  matches ||--|| simulator_leases : "bowled by"
  matches ||--o{ predictions : "for"
  matches ||--o{ prediction_totals : "ranks"
  matches ||--o{ chat_messages : "has"
  matches ||--o{ commentary_requests : "per innings"
  matches ||--o{ planned_commentary : "per ball"
  users ||--o{ predictions : "makes"
  users ||--o{ prediction_totals : "totals"
  users ||--o{ chat_messages : "writes"

  matches {
    text id PK "demo"
    int overs_per_innings
  }
  users {
    int id PK
    text email UK
    text name
    text password_hash
    text role "fan or admin"
  }
  balls {
    int seq PK "never resets"
    text match_id FK
    int run_no "loop number"
    int innings
    int ball_index
    int over_no
    int runs_bat
    text extra_type
    bool is_wicket
    int score_runs
    timestamptz bowled_at
  }
  planned_balls {
    int id PK
    text match_id FK
    int run_no
    int innings
    int ball_index "same columns as balls, private"
  }
  simulator_leases {
    text match_id PK
    text owner
    timestamptz renewed_at
    text handover_to
  }
  predictions {
    int id PK
    int user_id FK
    text match_id FK
    int run_no
    int innings
    int over_no
    text bucket "0-5, 6-10, 11+"
    text status "open, scored, void"
    int points
  }
  prediction_totals {
    int user_id PK
    text match_id PK
    int points
    int exact_hits
  }
  chat_messages {
    int id PK
    text match_id FK
    int user_id FK
    text
    text
  }
  commentary_requests {
    text match_id PK
    int run_no PK
    int innings PK
    jsonb summary
  }
  planned_commentary {
    text match_id PK
    int run_no PK
    int innings PK
    int ball_index PK
    text
    text
  }
  ai_usage {
    date day PK
    text model PK
    int requests
    int tokens
  }
```

- Every id is `INTEGER GENERATED ALWAYS AS IDENTITY`, so `seq` is a JSON integer (not a string).
- `UNIQUE (match_id, run_no, innings, ball_index)` on `balls`: a ball can't be saved twice.
- `UNIQUE (user_id, match_id, run_no, innings, over_no)` on `predictions`: one per fan per over.
- `ai_usage` counts calls per model per day, so the AI limits survive a restart. It has no link
  to other tables.
- Deleting a user deletes their predictions, totals and chat messages (`ON DELETE CASCADE`).

## 5. Trade-offs

| Choice | Why | What we gave up |
|---|---|---|
| **WebSocket** instead of polling | A ball must reach every fan within 1 second. One open connection per fan pushes each ball at once and costs little; polling every second would mean 50 requests a second for 50 fans. | More moving parts: reconnects, replays, slow fans and proxies. On Render, a fan on the old server waits about 9 s once per deploy (measured). |
| **One server**, no Redis | The free plan gives one web service. During a deploy, the two servers share balls through Postgres and chat through `LISTEN/NOTIFY`. | No real scale-out: about a hundred fans on 0.1 CPU. Redis pub/sub across 2 servers (G1) is not built. |
| **10 loops** of history | 10 loops are about 590 balls (290 KB): a full `since=0` replay is fast on the free server and keeps bandwidth low. | Balls older than 10 loops (about 25 minutes) are deleted, so they can't be replayed (`seq` still never resets). A fan more than one loop (about 2.5 minutes) behind reloads the scoreboard instead of replaying. |
| **Lease row** for the simulator | Only one server may bowl, also during a deploy. The lease is renewed in the same statement that saves each ball, so a stale leader notices at its next save. | A handover depends on the database; if no ball is saved for 10 s, another server takes over. |
| **Templates** when the AI limit runs out | AI commentary covers about 50 innings a day: one call per innings uses about 3,600 tokens, and the daily limit of 180,000 tokens runs out before the 90-call limit. Calls are made only while fans watch, so this is about an hour of watched play (an innings takes about 80 s); templates fill in the rest, so no ball ever waits. | Commentary is less varied and less lively after the daily limit, or when the AI is slow or down. |
| **Free hosting** (Render, Supabase, Groq, UptimeRobot) | The project must cost nothing, with no card. | 0.1 CPU and 512 MB, 5 GB bandwidth a month, daily AI limits, no database backups, and a short wait for fans during deploys. |
| **Token in `localStorage`** | Simple: a reload keeps the fan logged in, and every request sends `Authorization: Bearer <token>`. The token holds only the user id; the role is read from the database on every request. | A script running on our page could read the token (an HttpOnly cookie would hide it). The token is valid for 7 days and can't be cancelled early. |
