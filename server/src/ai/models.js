// Which Groq model each AI feature uses, and our limits for it (about 10% under Groq's
// free limits: 10 requests/min, 100/day, 8K tokens/min, 200K/day; safeguard 3/min, 2K/min).
// One model per feature, so a model's budget is that feature's budget.

export const MODELS = {
  moderation: { id: 'openai/gpt-oss-20b', perMinute: 8, perDay: 90, tokensPerMinute: 7000, tokensPerDay: 180_000 },
  moderationBackup: { id: 'openai/gpt-oss-safeguard-20b', perMinute: 2, perDay: 90, tokensPerMinute: 1800, tokensPerDay: 180_000 },
  ask: { id: 'qwen/qwen3.8-27b', perMinute: 8, perDay: 90, tokensPerMinute: 7000, tokensPerDay: 180_000 },
  commentary: { id: 'openai/gpt-oss-120b', perMinute: 8, perDay: 90, tokensPerMinute: 7000, tokensPerDay: 180_000 },
};

// Keep "thinking" short: it costs tokens. qwen can turn it off; gpt-oss only lower it.
export function reasoningSetting(modelId) {
  return modelId.startsWith('qwen/') ? 'none' : 'low';
}
