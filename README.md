# No Rake Club ♠

A full-stack Texas Hold 'Em site for a private club of friends: **the house takes nothing**,
no pot is ever raked, and the whole token supply is controlled by one host. Invite-only,
admin-run, real stakes settled between friends outside the app.

![The table mid-hand](docs/images/table.png)

## What's inside

**The game**
- Full No Limit Hold 'Em engine: side pots, split pots, chopped pots, all-in runouts — fuzz-tested
  for chip conservation across hundreds of thousands of scripted hands
- Real-time tables over Socket.io with per-viewer card redaction (your hole cards never leave the
  server for anyone else)
- Action clock with a visible countdown and a 60-second time bank, pre-selected actions
  (check/fold, call any) that execute silently, live hand-strength labels under your cards
- Card-deal and chip-movement animations, synthesized table sounds, table chat, spectator counts
- Public and private games (invite codes), player notes, host moderation

**The money**
- Tokens (account balance) ↔ chips (in play) at 1:1, all movements in an append-only ledger
- Buy-ins, cash-outs, and every completed hand settle in atomic transactions; the database only
  ever holds hand-boundary state, so **a crash voids the in-flight hand and nobody loses a cent**
- **The host is the only mint**: an admin page manages the whole economy — grant or remove
  tokens (with an optional note that lands in the player's receipt history), flip memberships
  on and off, mint single-use invite codes, and watch total supply reconcile against the ledger
- Registration is invite-only; the first account created on an empty database becomes the host

**Accounts & stats**
- Sessions with server-side revocation, password change, optional TOTP two-factor
  (RFC 6238 on `node:crypto`, verified against the RFC test vectors)
- Forgotten passwords route through the host: the request lands on the admin roster, the host
  mints a one-time reset code and relays it out-of-band — no email anywhere in the stack
- VPIP / PFR / flop c-bet / WTSD tracked per player from recorded hand history, with an in-app
  hand-history viewer and monthly + all-time biggest-winner leaderboards

![The lobby](docs/images/lobby.png)

## Stack

Node 22 (ESM) · Express 5 · Socket.io 4 · PostgreSQL (raw `pg`, numbered migrations) ·
React 19 + Vite · plain CSS. No ORM, no state library, one dependency short of none for 2FA.

## Running it

You need Node 22+ and a local PostgreSQL with a `poker` database.

```bash
# backend
cd backend
cp .env.example .env        # set DATABASE_URL + JWT_SECRET
npm ci
npm run migrate
npm run dev                 # http://localhost:4000

# frontend (second terminal)
cd frontend
npm ci
npm run dev                 # http://localhost:5173
```

Production mode serves the built frontend from the backend process:

```bash
cd frontend && npm run build
cd ../backend && NODE_ENV=production node src/index.js
```

Deploys drain gracefully on SIGTERM — no new hands, live hands finish, then exit. See
[DEPLOY.md](DEPLOY.md) for the full run-book.

## Testing

```bash
cd backend
npm test                    # 109 unit + DB integration tests (needs Postgres)
npm run smoke               # end-to-end money path: plays a hand over sockets,
                            #   SIGKILLs the server mid-hand, verifies recovery
node scripts/soak.mjs       # bot players hammer an isolated server, then the
                            #   ledger must balance to the cent

# full browser E2E (needs both dev servers up)
node ../scripts/ui-verify.cjs
```

CI runs the test suite and the crash-recovery smoke against a real Postgres on every push.

## Layout

```
backend/
  migrations/          numbered SQL migrations
  src/game/            pure poker engine (cards, evaluator, hand, table) + manager
  src/services/        auth/2FA, admin economy, notes
  src/sockets/         table rooms, chat, per-viewer state
  src/routes/          REST: auth, users, tables, admin, notes
frontend/
  src/pages/           landing, lobby, table, reset
docs/                  PRD, screenshots
```

## Status

Built for a private circle of friends: the app itself never touches payments — tokens are
IOUs the host grants and the ledger tracks, settled between friends outside the software.
It is not, and is not licensed to be, a public real-money gambling service.
