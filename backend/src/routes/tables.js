import { Router } from 'express';
import { requireAuth } from '../middleware/auth.js';
import {
  STAKE_TIERS,
  BUY_IN_MIN_BB,
  BUY_IN_MAX_BB,
  SMALL_BLIND_MIN,
  SMALL_BLIND_MAX,
} from '../game/tableManager.js';

export default function tablesRouter(manager) {
  const router = Router();

  router.get('/', requireAuth, (_req, res) => {
    res.json({ tables: manager.listTables() });
  });

  // The create form asks the server what the tiers are rather than keeping its
  // own copy, which is how the house tables and the presets drifted apart.
  router.get('/stakes', requireAuth, (_req, res) => {
    res.json({
      tiers: STAKE_TIERS.map(({ tier, smallBlind, bigBlind, minBuyIn, maxBuyIn }) => ({
        tier,
        smallBlind,
        bigBlind,
        minBuyIn,
        maxBuyIn,
      })),
      buyIn: { minBb: BUY_IN_MIN_BB, maxBb: BUY_IN_MAX_BB },
      blinds: { minSb: SMALL_BLIND_MIN, maxSb: SMALL_BLIND_MAX },
    });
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
