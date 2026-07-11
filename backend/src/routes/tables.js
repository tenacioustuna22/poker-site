import { Router } from 'express';
import { requireAuth } from '../middleware/auth.js';

export default function tablesRouter(manager) {
  const router = Router();

  router.get('/', requireAuth, (_req, res) => {
    res.json({ tables: manager.listTables() });
  });

  router.post('/', requireAuth, async (req, res) => {
    const { name, smallBlind, isPrivate, sevenDeuce, minBuyIn, maxBuyIn, maxSeats } = req.body ?? {};
    try {
      const table = await manager.createTable({
        name,
        smallBlind: Number(smallBlind),
        isPrivate,
        sevenDeuce,
        minBuyIn,
        maxBuyIn,
        maxSeats,
        createdBy: req.userId,
      });
      return res.status(201).json({ table });
    } catch (err) {
      return res.status(400).json({ error: err.message });
    }
  });

  router.get('/code/:code', requireAuth, (req, res) => {
    const table = manager.findByCode(req.params.code);
    if (!table) return res.status(404).json({ error: 'No game found for that code' });
    return res.json({ table });
  });

  return router;
}
