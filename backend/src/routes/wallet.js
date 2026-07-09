import { Router } from 'express';
import { requireAuth } from '../middleware/auth.js';
import { getWallet, requestDeposit, requestWithdrawal, userTransactions } from '../services/wallet.js';

const router = Router();

router.get('/', requireAuth, async (req, res) => {
  res.json(await getWallet(req.userId));
});

router.get('/transactions', requireAuth, async (req, res) => {
  res.json({ transactions: await userTransactions(req.userId) });
});

router.post('/deposits', requireAuth, async (req, res) => {
  try {
    res.status(201).json({ transfer: await requestDeposit(req.userId, req.body?.amount) });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

router.post('/withdrawals', requireAuth, async (req, res) => {
  try {
    res.status(201).json({
      transfer: await requestWithdrawal(req.userId, req.body?.amount, req.body?.address),
    });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

export default router;
