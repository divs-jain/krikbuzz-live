// GET  /api/matches/:id/chat   the last 50 messages, oldest first
// POST /api/matches/:id/chat   { text }  (login)
//
// POST checks, in this order: login (401), rate limit (429), length (400),
// blocked words (422), AI moderation (422), then save. Saving also notifies every server,
// which sends the message to its fans (see realtime/chatBus.js).

import express from 'express';
import { pool } from '../db/pool.js';
import { requireAuth } from '../auth/middleware.js';
import * as simStore from '../simulator/store.js';
import * as chatStore from '../chat/store.js';
import { hasBlockedWord } from '../chat/blockedWords.js';
import { moderate } from '../chat/moderation.js';
import { RateLimiter } from '../chat/rateLimit.js';

export const MAX_CHAT_LENGTH = 300;
const BLOCKED = 'Message blocked: please keep the chat friendly';

export function chatRouter({ ai = null } = {}) {
  const router = express.Router();
  const perUser = new RateLimiter({ limit: 5, windowMs: 10_000 });

  router.get('/:id/chat', async (req, res) => {
    const match = await simStore.loadMatch(pool, req.params.id);
    if (!match) return res.status(404).json({ error: 'Match not found' });
    res.json({ messages: await chatStore.loadRecent(pool, match.id, 50) });
  });

  router.post('/:id/chat', requireAuth, async (req, res) => {
    const match = await simStore.loadMatch(pool, req.params.id);
    if (!match) return res.status(404).json({ error: 'Match not found' });

    const limit = perUser.hit(`user:${req.user.id}`);
    if (!limit.ok) {
      res.set('Retry-After', String(Math.ceil(limit.retryAfterMs / 1000)));
      return res.status(429).json({ error: 'Slow down: at most 5 messages in 10 seconds' });
    }

    const text = typeof req.body?.text === 'string' ? req.body.text.trim() : '';
    if (text.length === 0 || text.length > MAX_CHAT_LENGTH) {
      return res.status(400).json({ error: `Write a message of 1 to ${MAX_CHAT_LENGTH} characters` });
    }

    if (hasBlockedWord(text)) return res.status(422).json({ error: BLOCKED });
    // 'unknown' (no AI answer in time): the blocked-word check above already passed.
    if ((await moderate(ai, text)) === 'abusive') return res.status(422).json({ error: BLOCKED });

    const message = await chatStore.saveMessage(pool, match.id, req.user.id, text);
    res.status(201).json({ message });
  });

  return router;
}
