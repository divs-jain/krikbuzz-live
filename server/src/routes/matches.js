// Match routes. Step 2 has only the admin-guarded simulate route.
// The rest (list, balls, predictions, ...) come in later steps.

import express from 'express';
import { requireAuth, requireAdmin } from '../auth/middleware.js';

export const matchesRouter = express.Router();

matchesRouter.post('/:id/simulate', requireAuth, requireAdmin, (req, res) => {
  res.status(501).json({ error: 'Simulator arrives in step 3' });
});
