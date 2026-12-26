// A sliding-window counter: at most `limit` events per key in the last `windowMs`.
//   const limiter = new RateLimiter({ limit: 5, windowMs: 10_000 });
//   limiter.hit('user:7')   -> { ok: true }  or  { ok: false, retryAfterMs: 4200 }
// In memory, per server: during a handover a fan could briefly get the limit on each server.

export class RateLimiter {
  constructor({ limit, windowMs, now = () => Date.now() }) {
    Object.assign(this, { limit, windowMs, now });
    this.events = new Map(); // key -> times, oldest first
  }

  recent(key) {
    const cutoff = this.now() - this.windowMs;
    const times = (this.events.get(key) || []).filter((t) => t > cutoff);
    if (times.length) this.events.set(key, times);
    else this.events.delete(key);
    if (this.events.size > 10_000) this.sweep();
    return times;
  }

  // Would one more event be allowed? (does not count it)
  check(key) {
    const times = this.recent(key);
    if (times.length < this.limit) return { ok: true };
    return { ok: false, retryAfterMs: times[0] + this.windowMs - this.now() };
  }

  add(key) {
    this.events.set(key, [...this.recent(key), this.now()]);
  }

  // check + add in one step.
  hit(key) {
    const result = this.check(key);
    if (result.ok) this.add(key);
    return result;
  }

  clear(key) {
    this.events.delete(key);
  }

  sweep() {
    for (const key of [...this.events.keys()]) this.recent(key);
  }
}
