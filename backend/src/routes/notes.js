import { Router } from 'express';
import { requireAuth } from '../middleware/auth.js';
import { getNotes, saveNote } from '../services/notes.js';

const router = Router();

router.get('/', requireAuth, async (req, res) => {
  res.json({ notes: await getNotes(req.userId) });
});

router.put('/:subjectId', requireAuth, async (req, res) => {
  const subjectId = Number(req.params.subjectId);
  if (!Number.isInteger(subjectId)) return res.status(400).json({ error: 'Invalid player' });
  try {
    const note = await saveNote(req.userId, subjectId, req.body?.note);
    return res.json({ note });
  } catch (err) {
    if (err.code === '23503') return res.status(400).json({ error: 'No such player' });
    throw err;
  }
});

export default router;
