import { Router } from 'express';
import { requireAuth } from '../middleware/auth.js';

export default function tablesRouter(manager) {
  const router = Router();

  router.get('/', requireAuth, (_req, res) => {
    res.json({ tables: manager.listTables() });
  });

  return router;
}
