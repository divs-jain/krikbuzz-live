// A fake AI client for tests: the same complete() as GroqClient, answers from a function.
// It respects timeoutMs like the real client, so slow answers can be tested.

import { AiUnavailable } from '../src/ai/groq.js';

export class FakeAi {
  // answer(args) returns the reply text (or an object, sent as JSON), or throws.
  // delayMs(args): how long the "AI" takes.
  constructor(answer, { delayMs = () => 0 } = {}) {
    this.answer = answer;
    this.delayMs = delayMs;
    this.calls = [];
  }

  async complete(args) {
    this.calls.push(args);
    const delay = this.delayMs(args);
    if (delay > args.timeoutMs) {
      await new Promise((r) => setTimeout(r, args.timeoutMs));
      throw new AiUnavailable('too slow');
    }
    if (delay) await new Promise((r) => setTimeout(r, delay));
    const reply = await this.answer(args);
    return { text: typeof reply === 'string' ? reply : JSON.stringify(reply), tokens: 100 };
  }
}

export function down() {
  throw new AiUnavailable('down');
}
