import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import { createServer } from 'node:http';
import { Server } from 'socket.io';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import authRoutes from './routes/auth.js';
import userRoutes from './routes/users.js';
import tablesRouter from './routes/tables.js';
import walletRoutes from './routes/wallet.js';
import subscriptionRoutes from './routes/subscription.js';
import notesRoutes from './routes/notes.js';
import { pool } from './db/pool.js';
import { TableManager } from './game/tableManager.js';
import { attachTableSockets } from './sockets/tables.js';
import { log } from './log.js';

const PORT = process.env.PORT || 4000;
const CLIENT_ORIGIN = process.env.CLIENT_ORIGIN || 'http://localhost:5173';
const PROD = process.env.NODE_ENV === 'production';

const manager = new TableManager();
try {
  await manager.init();
} catch (err) {
  log.fatal({ err: err.message }, 'failed to load tables — is Postgres running and migrated?');
  process.exit(1);
}

const app = express();
if (PROD) app.set('trust proxy', 1);
app.use(
  helmet({
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
        fontSrc: ["'self'", 'https://fonts.gstatic.com'],
        connectSrc: ["'self'", 'ws:', 'wss:'],
        imgSrc: ["'self'", 'data:'],
      },
    },
  })
);
app.use(cors({ origin: CLIENT_ORIGIN }));
app.use(express.json({ limit: '16kb' }));

app.use(
  '/api/auth',
  rateLimit({ windowMs: 15 * 60 * 1000, limit: 30, standardHeaders: true, legacyHeaders: false })
);
app.use(
  '/api',
  rateLimit({ windowMs: 60 * 1000, limit: 600, standardHeaders: true, legacyHeaders: false })
);

app.get('/api/health', async (_req, res) => {
  try {
    await pool.query('SELECT 1');
    res.json({ status: 'ok', db: 'connected' });
  } catch {
    res.status(503).json({ status: 'error', db: 'unavailable' });
  }
});

app.use('/api/auth', authRoutes);
app.use('/api/users', userRoutes);
app.use('/api/tables', tablesRouter(manager));
app.use('/api/wallet', walletRoutes);
app.use('/api/subscription', subscriptionRoutes);
app.use('/api/notes', notesRoutes);

// In production one process serves the built frontend too.
if (PROD) {
  const dist = join(dirname(fileURLToPath(import.meta.url)), '../../frontend/dist');
  app.use(express.static(dist));
  app.use((req, res, next) => {
    if (req.method === 'GET' && !req.path.startsWith('/api') && !req.path.startsWith('/socket.io')) {
      return res.sendFile(join(dist, 'index.html'));
    }
    next();
  });
}

app.use((err, _req, res, _next) => {
  log.error({ err: err.message, path: _req.path }, 'unhandled request error');
  res.status(500).json({ error: 'Internal server error' });
});

const httpServer = createServer(app);
const io = new Server(httpServer, { cors: { origin: CLIENT_ORIGIN } });

attachTableSockets(io, manager);

httpServer.listen(PORT, () => {
  log.info({ port: Number(PORT), prod: PROD }, 'server listening');
});

// Graceful deploys: stop dealing, let live hands finish (every stack then
// sits at a durable DB boundary), then exit. A hard kill is still safe —
// in-flight hands void back to the last boundary on restart.
let shuttingDown = false;
async function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  log.info({ signal }, 'drain started');
  io.emit('server:draining');
  const clean = await manager.drain();
  manager.stop();
  io.close();
  httpServer.close();
  await pool.end();
  log.info({ clean }, 'shutdown complete');
  process.exit(0);
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
