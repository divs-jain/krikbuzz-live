// AiBudget: decides whether an AI call may be made now, so we stop before Groq's limits.
//
//   Per day:    the ai_usage table (one row per model per UTC day). Reserving a call is one
//               statement that adds 1 request and the estimated tokens only if both stay
//               under our daily caps, so two servers can't go over together.
//   Per minute: a "sliding window" in memory: the times and tokens of this server's calls
//               in the last 60 seconds.
//   After a 429 from Groq, the model is paused for the time Groq asks (retry-after).

export class AiBudget {
  constructor({ db, now = () => Date.now() }) {
    this.db = db;
    this.now = now;
    this.recent = new Map(); // model id -> [{ at, tokens }] in the last minute
    this.pausedUntil = new Map(); // model id -> time
  }

  minuteUsage(modelId) {
    const cutoff = this.now() - 60_000;
    const list = (this.recent.get(modelId) || []).filter((c) => c.at > cutoff);
    this.recent.set(modelId, list);
    return { requests: list.length, tokens: list.reduce((s, c) => s + c.tokens, 0) };
  }

  // Reserves one call with an estimated token count. Returns a ticket, or null if over a limit.
  async reserve(model, estimatedTokens) {
    if ((this.pausedUntil.get(model.id) || 0) > this.now()) return null;
    const minute = this.minuteUsage(model.id);
    if (minute.requests + 1 > model.perMinute) return null;
    if (minute.tokens + estimatedTokens > model.tokensPerMinute) return null;

    const result = await this.db.query(
      `INSERT INTO ai_usage (day, model, requests, tokens)
       VALUES ((now() AT TIME ZONE 'utc')::date, $1, 1, $2)
       ON CONFLICT (day, model) DO UPDATE
         SET requests = ai_usage.requests + 1, tokens = ai_usage.tokens + $2
         WHERE ai_usage.requests + 1 <= $3 AND ai_usage.tokens + $2 <= $4
       RETURNING requests`,
      [model.id, estimatedTokens, model.perDay, model.tokensPerDay]
    );
    if (result.rows.length === 0) return null; // over the daily cap
    const entry = { at: this.now(), tokens: estimatedTokens };
    this.recent.get(model.id).push(entry);
    return { model, estimatedTokens, entry };
  }

  // After the call: replace the estimate with the real token count.
  async settle(ticket, actualTokens) {
    const diff = actualTokens - ticket.estimatedTokens;
    ticket.entry.tokens = actualTokens;
    if (diff !== 0) {
      await this.db.query(
        `UPDATE ai_usage SET tokens = GREATEST(tokens + $2, 0)
         WHERE day = (now() AT TIME ZONE 'utc')::date AND model = $1`,
        [ticket.model.id, diff]
      );
    }
  }

  pause(modelId, ms) {
    this.pausedUntil.set(modelId, this.now() + ms);
  }

  // Today's use of one model, for "call less after half the budget".
  async usedToday(modelId) {
    const r = await this.db.query(
      `SELECT requests, tokens FROM ai_usage WHERE day = (now() AT TIME ZONE 'utc')::date AND model = $1`,
      [modelId]
    );
    return r.rows[0] ?? { requests: 0, tokens: 0 };
  }

  async today() {
    const r = await this.db.query(
      `SELECT model, requests, tokens FROM ai_usage WHERE day = (now() AT TIME ZONE 'utc')::date ORDER BY model`
    );
    return r.rows;
  }
}
