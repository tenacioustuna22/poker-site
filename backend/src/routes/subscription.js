import { Router } from 'express';
import { requireAuth } from '../middleware/auth.js';
import {
  getSubscription,
  startTrial,
  cancelSubscription,
  resumeSubscription,
  purchaseSubscription,
} from '../services/subscriptions.js';

const router = Router();

router.get('/', requireAuth, async (req, res) => {
  res.json({ subscription: await getSubscription(req.userId) });
});

router.post('/trial', requireAuth, async (req, res) => {
  try {
    res.json({ subscription: await startTrial(req.userId) });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

router.post('/cancel', requireAuth, async (req, res) => {
  res.json({ subscription: await cancelSubscription(req.userId) });
});

router.post('/resume', requireAuth, async (req, res) => {
  res.json({ subscription: await resumeSubscription(req.userId) });
});

router.post('/purchase', requireAuth, async (req, res) => {
  try {
    res.json({ subscription: await purchaseSubscription(req.userId, req.body?.plan) });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

export default router;
