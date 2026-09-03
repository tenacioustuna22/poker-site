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
import publicRouter from './routes/public.js';
import tablesRouter from './routes/tables.js';
import adminRoutes from './routes/admin.js';
import devRoutes from './routes/dev.js';
import notesRoutes from './routes/notes.js';
import { pool } from './db/pool.js';
import { TableManager } from './game/tableManager.js';
import { attachTableSockets } from './sockets/tables.js';
import { lapsedSeated } from './services/membership.js';
import {
  loadHalt,
  isHalted,
  haltState,
  halt,
  auditSilenceMs,
  lastAudit,
  STALE_AUDIT_REASON,
} from './services/halt.js';
import { log } from './log.js';

const PORT = process.env.PORT || 4000;
const CLIENT_ORIGIN = process.env.CLIENT_ORIGIN || 'http://localhost:5173';
const PROD = process.env.NODE_ENV === 'production';

const HALT_NOTICE =
  'The club is paused while the host checks the books. Nothing has been lost.';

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

// Health answers "can players play right now?", not "is the process alive?" —
// a halted club is down as far as players are concerned, so an uptime monitor
// pinging this one URL reaches the host's phone for every failure that matters:
// machine dead, process dead, tunnel dead, database dead, or books broken.
app.get('/api/health', async (_req, res) => {
  if (isHalted()) {
    return res.status(503).json({ status: 'halted', reason: haltState().reason });
  }
  try {
    await pool.query('SELECT 1');
    res.json({ status: 'ok', db: 'connected' });
  } catch {
    res.status(503).json({ status: 'error', db: 'unavailable' });
  }
});

// The server and socket hub come up before the routes mount: banning a player
// has to cut their live sockets, so the admin router needs io in hand. Routes
// still register ahead of the SPA catch-all below, which is what matters.
const httpServer = createServer(app);
const io = new Server(httpServer, { cors: { origin: CLIENT_ORIGIN } });

// A halt outlives the process, so a restart cannot shrug it off and deal on.
await loadHalt();
if (isHalted()) {
  log.fatal({ reason: haltState().reason }, 'starting HALTED — run `npm run repair-balances --fix`');
}

// The audit runs in its own process, so when it finds the books broken it can
// only write the flag to the database. Without this poll the server would never
// look, and would keep dealing on books it had already been told are wrong.
const HALT_POLL_MS = 15000;

// Nothing watched the watchman. The audit is the only thing looking for money
// that moves outside a hand, so if its scheduled task were deleted on moving day
// or Node were upgraded out from under it, the club would deal on with no
// oversight and nothing would ever say so. Silence is now itself a fault:
// grumble after two hours, and stop dealing after six, on the view that not
// dealing beats dealing blind. Only in production — nobody runs the audit task
// on a dev box, and halting a developer's server for it would be absurd.
const AUDIT_GRUMBLE_MS = 2 * 60 * 60 * 1000;
const AUDIT_HALT_MS = 6 * 60 * 60 * 1000;
let grumbled = false;

const haltPoll = setInterval(async () => {
  const was = isHalted();
  try {
    await loadHalt();
  } catch (err) {
    return log.error({ err: err.message }, 'halt poll failed');
  }

  if (!was && isHalted()) {
    log.fatal({ reason: haltState().reason }, 'CLUB HALTED — dealing stopped');
    io.emit('server:halted', { message: HALT_NOTICE });
    return;
  }

  if (!PROD || isHalted()) return;

  const silence = auditSilenceMs();
  if (silence > AUDIT_HALT_MS) {
    await halt(STALE_AUDIT_REASON);
    io.emit('server:halted', { message: HALT_NOTICE });
  } else if (silence > AUDIT_GRUMBLE_MS && !grumbled) {
    grumbled = true;
    log.error(
      { hours: (silence / 3600000).toFixed(1), lastAudit: lastAudit() },
      'the audit has gone quiet — the books are not being watched; check the PokerAudit task'
    );
  } else if (silence < AUDIT_GRUMBLE_MS) {
    grumbled = false;
  }
}, HALT_POLL_MS);
haltPoll.unref?.();

// Nothing that could move a token runs while the books are in doubt. The site
// still answers, so players are told why instead of meeting a dead server, and
// the host can still reach the admin page and the audit.
app.use('/api', (req, res, next) => {
  if (!isHalted() || req.path.startsWith('/admin') || req.path === '/health') return next();
  if (req.method === 'GET') return next();
  return res.status(503).json({
    error: 'The club is paused while the host checks the books. Nothing has been lost.',
  });
});

app.use('/api/auth', authRoutes);
app.use('/api/users', userRoutes);
app.use('/api/public', publicRouter(manager));
app.use('/api/tables', tablesRouter(manager));
app.use('/api/admin', adminRoutes(manager, io));
app.use('/api/notes', notesRoutes);
if (!PROD) app.use('/api/dev', devRoutes(manager, () => shutdown('DEV')));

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

attachTableSockets(io, manager);

// A player whose membership ran out mid-session keeps their seat for six hours
// (or until they stand up) before being cashed out after the current hand.
// Nothing renews on its own — a month is only ever bought by an explicit click.
const MEMBERSHIP_SWEEP_MS = 60000;
const MEMBERSHIP_GRACE_MS = 6 * 60 * 60 * 1000;
const lapseFlagged = new Set();
const membershipTimer = setInterval(async () => {
  try {
    // Cashing out a lapsed seat moves tokens, and nothing that moves a token
    // runs while the books are in doubt. The grace window just stretches.
    if (isHalted()) return;
    const lapsed = await lapsedSeated(MEMBERSHIP_GRACE_MS);
    const stillLapsed = new Set(lapsed.map((l) => `${l.table_id}:${l.user_id}`));
    for (const key of lapseFlagged) if (!stillLapsed.has(key)) lapseFlagged.delete(key);
    for (const { table_id, user_id } of lapsed) {
      const key = `${table_id}:${user_id}`;
      if (lapseFlagged.has(key)) continue;
      const result = await manager.leave(table_id, user_id).catch(() => null);
      if (!result) continue;
      lapseFlagged.add(key);
      const sockets = await io.in(`table:${table_id}`).fetchSockets().catch(() => []);
      for (const s of sockets) {
        if (s.data.userId === user_id) {
          s.emit('table:membershipLapsed', { tableId: table_id, pending: result.pending });
        }
      }
      log.info({ tableId: table_id, userId: user_id, pending: result.pending }, 'lapsed membership cashed out');
    }
  } catch (err) {
    log.error({ err: err.message }, 'membership sweep failed');
  }
}, MEMBERSHIP_SWEEP_MS);
membershipTimer.unref?.();

httpServer.listen(PORT, () => {
  log.info({ port: Number(PORT), prod: PROD }, 'server listening');
});

// Graceful deploys: stop dealing, let live hands finish (every stack then
// sits at a durable DB boundary), then exit. A hard kill is still safe —
// in-flight hands void back to the last boundary on restart.
//
// The budget is defined here and handed to drain(), so the countdown players
// are shown and the deadline the server actually keeps are the same number.
// It stays under NSSM's 150s console-stop: raise one without the other and
// the service is killed mid-drain, which is worse than timing out.
const DRAIN_MS = Number(process.env.DRAIN_MS || 120000);

let shuttingDown = false;
async function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  log.info({ signal }, 'drain started');
  clearInterval(membershipTimer);
  clearInterval(haltPoll);
  io.emit('server:draining', { deadline: Date.now() + DRAIN_MS });
  const clean = await manager.drain(DRAIN_MS);
  // The hands still running are about to be voided back to their last
  // boundary. Saying so costs one event and a beat to flush it — otherwise
  // players who just played a pot out are told only that their chips are
  // safe, which is true, and that the hand counted, which is not.
  if (!clean) {
    io.emit('server:voided');
    await new Promise((r) => setTimeout(r, 250));
  }
  manager.stop();
  io.close();
  httpServer.close();
  await pool.end();
  log.info({ clean }, 'shutdown complete');
  process.exit(0);
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
