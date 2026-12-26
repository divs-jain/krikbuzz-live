// The AI client. Every feature calls ai.complete(); tests pass a fake with the same method.
//
//   const { text } = await ai.complete({ model: MODELS.ask, system, user, maxTokens: 200, timeoutMs: 3000 });
//
// It throws AiUnavailable when the call is over a limit, too slow, or fails. Callers then
// use their fallback (blocked words, keywords or templates). Answers are JSON text.

import { reasoningSetting } from './models.js';

export class AiUnavailable extends Error {}

// About 4 characters per token: good enough to reserve a budget before the call.
export function estimateTokens(text, maxTokens) {
  return Math.ceil(text.length / 4) + maxTokens;
}

export class GroqClient {
  constructor({ apiKey, budget, fetchImpl = fetch, log = console }) {
    Object.assign(this, { apiKey, budget, fetchImpl, log });
  }

  async complete({ model, system, user, maxTokens, timeoutMs }) {
    const ticket = await this.budget.reserve(model, estimateTokens(system + user, maxTokens));
    if (!ticket) throw new AiUnavailable(`${model.id}: our limit reached`);

    let res;
    try {
      res = await this.fetchImpl('https://api.groq.com/openai/v1/chat/completions', {
        method: 'POST',
        headers: { Authorization: `Bearer ${this.apiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: model.id,
          messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
          max_completion_tokens: maxTokens,
          temperature: 0.3,
          reasoning_effort: reasoningSetting(model.id),
          response_format: { type: 'json_object' },
        }),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      throw new AiUnavailable(`${model.id}: ${err.name === 'TimeoutError' ? 'too slow' : err.message}`);
    }

    const data = await res.json().catch(() => ({}));
    if (res.status === 429) {
      this.budget.pause(model.id, (Number(res.headers.get('retry-after')) || 60) * 1000);
      throw new AiUnavailable(`${model.id}: Groq rate limit`);
    }
    if (!res.ok) throw new AiUnavailable(`${model.id}: HTTP ${res.status} ${data.error?.message ?? ''}`);

    await this.budget.settle(ticket, data.usage?.total_tokens ?? ticket.estimatedTokens).catch(() => {});
    const text = data.choices?.[0]?.message?.content;
    if (!text) throw new AiUnavailable(`${model.id}: empty answer`);
    return { text, tokens: data.usage?.total_tokens ?? null };
  }
}

// Parses the JSON an AI returned; null if it isn't a JSON object.
export function parseJson(text) {
  try {
    const value = JSON.parse(text);
    return value && typeof value === 'object' ? value : null;
  } catch {
    return null;
  }
}
