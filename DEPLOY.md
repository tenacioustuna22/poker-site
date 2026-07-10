# Deploying No Rake Club

One Node process serves the API, websockets, and the built frontend. Postgres
is the only other moving part.

Hosting it on a spare Windows PC behind a Cloudflare Tunnel? That exact
recipe is written out step-by-step in [docs/HOME-SERVER.md](docs/HOME-SERVER.md).

## Build & run

```bash
# 1. Frontend build (output: frontend/dist, served by the backend in prod)
cd frontend && npm ci && npm run build

# 2. Backend
cd ../backend && npm ci
npm run migrate            # applies pending migrations/NNN_*.sql
NODE_ENV=production node src/index.js
```

## Environment (backend/.env or process env)

| Variable | Required | Notes |
| --- | --- | --- |
| `DATABASE_URL` | yes | Postgres connection string. Use a managed instance with automated backups + PITR in production. |
| `JWT_SECRET` | yes | Long random string. Rotating it signs everyone out. |
| `NODE_ENV` | prod | `production` enables static serving of `frontend/dist`. |
| `PORT` | no | Default 4000. |
| `CLIENT_ORIGIN` | dev only | CORS origin for the Vite dev server; irrelevant when same-origin in prod. |
| `LOG_LEVEL` | no | pino level, default `info`. Logs are JSON on stdout — point your log shipper at them. |

## First boot: becoming the host

The first account registered on an empty database is automatically the host
(admin + member) — register yours before sharing the URL. Every later signup
needs a single-use invite code minted from `/admin`. In production the admin
page refuses to work until the host account has two-factor sign-in enabled
(profile → Security), since that account controls the token supply.

Password resets go through you too — there is no email anywhere. "Forgot your
password?" flags the account on your admin roster; you mint a one-time reset
code (Reset button, valid one hour) and hand it to the player over text or
Discord. They redeem it at `/reset`.

## Deploys and restarts

`SIGTERM`/`SIGINT` triggers a graceful drain: no new hands are dealt, players
see a "restarting after this hand" notice, live hands finish (auto-fold
timers still run), and the process exits once every stack is at a durable DB
boundary (2-minute cap). A hard kill is still money-safe: in-flight hands
void and chips restore to the last completed hand on boot.

Run under a supervisor (systemd/PM2/container runtime) that sends SIGTERM and
allows ≥150s for shutdown.

## Fronting it

Terminate TLS at a reverse proxy (Caddy/nginx/load balancer) and forward to
the Node port; websockets need `Upgrade` passthrough. Put DDoS/WAF protection
(e.g. Cloudflare) in front — this is a poker site.

## CI

`.github/workflows/ci.yml` runs on every push: backend tests + the
crash-recovery smoke against a real Postgres service, plus frontend lint and
build.

## Scaling note

Tables live in one process's memory. One node handles hundreds of concurrent
players; going multi-node later requires the socket.io Redis adapter and
pinning each table to one node.
