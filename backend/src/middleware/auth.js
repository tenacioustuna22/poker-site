import jwt from 'jsonwebtoken';

export function verifyToken(token) {
  const payload = jwt.verify(token, process.env.JWT_SECRET);
  return { userId: payload.sub, username: payload.username };
}

export function requireAuth(req, res, next) {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Missing or invalid authorization header' });
  }
  try {
    req.userId = verifyToken(header.slice(7)).userId;
    next();
  } catch {
    return res.status(401).json({ error: 'Invalid or expired token' });
  }
}
