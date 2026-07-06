import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import { createServer } from 'node:http';
import { Server } from 'socket.io';

import authRoutes from './routes/auth.js';
import userRoutes from './routes/users.js';
import tablesRouter from './routes/tables.js';
import walletRoutes from './routes/wallet.js';
import subscriptionRoutes from './routes/subscription.js';
import { pool } from './db/pool.js';
import { TableManager } from './game/tableManager.js';
import { attachTableSockets } from './sockets/tables.js';

const PORT = process.env.PORT || 4000;
const CLIENT_ORIGIN = process.env.CLIENT_ORIGIN || 'http://localhost:5173';

const manager = new TableManager();
try {
  await manager.init();
} catch (err) {
  console.error('Failed to load tables — is Postgres running and migrated?', err.message);
  process.exit(1);
}

const app = express();
app.use(cors({ origin: CLIENT_ORIGIN }));
app.use(express.json());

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

app.use((err, _req, res, _next) => {
  console.error(err);
  res.status(500).json({ error: 'Internal server error' });
});

const httpServer = createServer(app);
const io = new Server(httpServer, { cors: { origin: CLIENT_ORIGIN } });

attachTableSockets(io, manager);

httpServer.listen(PORT, () => {
  console.log(`Server listening on http://localhost:${PORT}`);
});
