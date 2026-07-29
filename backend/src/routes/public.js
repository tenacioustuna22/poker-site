import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { leaderboard } from '../db/tableStore.js';

// The shop window: what a visitor with no account may see. Everything here is
// read-only, curated by hand, and assembled from shapes that already exclude
// the sensitive parts — listTables() has no seat identities and no invite
// codes and skips private rooms entirely, and the leaderboard is stripped to
// username, net, and hands (no user ids, nothing to enumerate). Nothing in
// this file takes a parameter that selects a player or a private room, so
// there is nothing to probe.
export default function publicRouter(manager) {
  const router = Router();

  // On top of the site-wide /api limiter: these are the only endpoints a
  // stranger can hit without credentials, so they get their own tighter
  // bucket, and short shared caching so a scraper mostly hits the cache.
  router.use(
    rateLimit({ windowMs: 60 * 1000, limit: 120, standardHeaders: true, legacyHeaders: false })
  );

  router.get('/tables', (_req, res) => {
    res.set('Cache-Control', 'public, max-age=5');
    res.json({ tables: manager.listTables() });
  });

  router.get('/leaderboard', async (_req, res) => {
    const { monthly, allTime } = await leaderboard();
    const strip = (rows) => rows.map(({ username, net, hands }) => ({ username, net, hands }));
    res.set('Cache-Control', 'public, max-age=30');
    res.json({ monthly: strip(monthly), allTime: strip(allTime) });
  });

  return router;
}
