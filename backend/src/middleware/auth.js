import { decodeToken, assertTokenCurrent } from '../services/auth.js';
import { touchActivity } from '../services/activity.js';

export async function requireAuth(req, res, next) {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Missing or invalid authorization header' });
  }
  try {
    const decoded = decodeToken(header.slice(7));
    await assertTokenCurrent(decoded);
    req.userId = decoded.userId;
    touchActivity(decoded.userId);
    next();
  } catch {
    return res.status(401).json({ error: 'Invalid or expired token' });
  }
}
