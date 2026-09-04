# Running No Rake Club on a spare Windows PC

The whole club — five simultaneous games is ~40 players — fits comfortably on
one spare computer: a single Node process plus PostgreSQL. This is the
first-boot-to-live run-book for a Windows machine reached through a
Cloudflare Tunnel, so friends get a normal `https://` URL and your home
network exposes nothing (no port forwarding).

What you need: the spare PC on your network, a Cloudflare account (free
plan), and a domain (~$10/yr, can be bought through Cloudflare).

Don't have the spare PC yet? The same recipe runs on your everyday
computer in the meantime — see
[Hosting temporarily from your dev machine](#hosting-temporarily-from-your-dev-machine)
for the three things that differ, and
[Moving day](#moving-day-migrating-to-the-spare-pc) for how the club moves
later without friends noticing.

## 1. Install the pieces

In an **administrator** PowerShell:

```powershell
winget install Git.Git
winget install OpenJS.NodeJS.LTS      # Node 22
winget install NSSM.NSSM              # runs the server as a Windows service
```

Install PostgreSQL with the installer from
[postgresql.org/download/windows](https://www.postgresql.org/download/windows/)
(the EDB one). Accept the defaults; **write down the `postgres` password**
it asks you to set. You do not need Stack Builder.

Close and reopen PowerShell so `git`, `node`, and `psql` are on PATH.

## 2. Get the code and create the database

```powershell
git clone https://github.com/tenacioustuna22/poker-site.git C:\poker
cd "C:\Program Files\PostgreSQL\17\bin"       # adjust if 16/18
.\psql -U postgres
```

At the `postgres=#` prompt (pick your own password):

```sql
CREATE USER poker WITH PASSWORD 'choose-a-db-password';
CREATE DATABASE poker OWNER poker;
\q
```

Start from this fresh database even though your dev machine has one — the
supply books open at zero with no test accounts in the ledger.

## 3. Configure and build

```powershell
cd C:\poker\backend
copy .env.example .env
node -e "console.log('JWT_SECRET=' + require('crypto').randomBytes(48).toString('base64url'))"
notepad .env
```

Set these three lines in `.env` (the backend reads this file itself):

```
DATABASE_URL=postgres://poker:choose-a-db-password@localhost:5432/poker
JWT_SECRET=<the value the command above printed>
NODE_ENV=production
```

Then build and run once by hand:

```powershell
cd C:\poker\frontend
npm ci
npm run build
cd C:\poker\backend
npm ci
npm run migrate
node src/index.js
```

Open http://localhost:4000 on the spare PC. **Register your own account
now** — the first account on an empty database becomes the host and needs
no invite code (leave the field blank) — then open
your profile → Security and **enable two-factor**: in production the admin
page refuses to work without it, since that account is the mint. Mint
yourself a couple of invite codes while you're there. `Ctrl+C` stops the
server.

## 4. Run it as a Windows service

So it starts on boot and restarts if it ever dies:

```powershell
nssm install NoRakeClub "C:\Program Files\nodejs\node.exe" src\index.js
nssm set NoRakeClub AppDirectory C:\poker\backend
nssm set NoRakeClub AppStopMethodConsole 150000
nssm start NoRakeClub
```

The `150000` matters: NSSM stops the service with the equivalent of
`Ctrl+C`, which triggers the graceful drain — no new hands, live hands
finish, then exit — and the drain is allowed up to ~2 minutes. A hard kill
is still money-safe (in-flight hands void to the last completed hand), but
the drain is politer to whoever is mid-river.

Keep the box awake:

```powershell
powercfg /change standby-timeout-ac 0
powercfg /hibernate off
```

Windows Update will still reboot it occasionally — set Active Hours to your
usual game nights, and don't worry about money: a reboot mid-hand voids the
hand and every stack restores to the last hand boundary.

## 5. Cloudflare Tunnel

1. Add your domain to Cloudflare (free plan) and point its nameservers at
   Cloudflare — their onboarding walks you through it.
2. In the Cloudflare dashboard: **Zero Trust → Networks → Tunnels →
   Create a tunnel** (the "Cloudflared" connector type). Name it `poker`.
3. It shows you one install command for Windows — run it in admin
   PowerShell. It installs `cloudflared` as a service with the tunnel's
   token baked in.
4. On the tunnel's **Public hostname** tab, add:
   subdomain `poker`, your domain, service **HTTP** → `localhost:4000`.

That's it — `https://poker.yourdomain.com` now reaches the spare PC from
anywhere, TLS included, websockets included. Nothing on your router changed
and the only way in is through Cloudflare to port 4000's app.

Try it from your phone (off wifi): register a second account with one of
your invite codes, flip its membership on from `/admin`, grant it some
tokens, and play a hand against yourself.

## 6. Hourly backups

The database is the only state that matters. The script is in the repo, so it
arrives with the code — it reads the credentials from `backend\.env` rather
than carrying the password itself. Schedule it:

```powershell
schtasks /create /tn "PokerBackup" /sc hourly /mo 1 `
  /tr "powershell -NoProfile -ExecutionPolicy Bypass -File C:\poker\scripts\backup-task.ps1"
```

It keeps 720 snapshots — 30 days of hourly, roughly 36 MB. `pg_dump` is
read-only and takes a consistent snapshot, so it runs happily under a live
game: it never blocks a hand and never catches a half-written transaction.

Two things in there are load-bearing, and both bite if you change them
casually. The **hour is in the filename**, because without it every run of the
day overwrites the same file and there is no such thing as an hourly restore
point. And **retention counts files**, so 720 only means 30 days while the
schedule stays hourly — reschedule it and that number has to move with it.

`C:\poker-backups` and `C:\poker-audit` are **junctions**: the real folders live
inside OneDrive (so everything leaves the house as it is written), and the
old paths keep working for every script, task, and Power Query connection.
Recreate the same layout on a new machine:

```powershell
New-Item -ItemType Junction -Path C:\poker-backups -Target "$env:OneDrive\poker-backups"
New-Item -ItemType Junction -Path C:\poker-audit  -Target "$env:OneDrive\poker-audit"
```

Restoring is `psql -U poker -d poker -f <file>` into an empty database.

**Test the restore monthly, don't assume it.** One command, safe with the
club live — it restores the newest snapshot into a throwaway database, checks
every wallet in it against its own ledger, and drops it:

```powershell
powershell -File C:\poker\scripts\restore-drill.ps1
```

Note that a restore is rarely the right tool. If wallets have drifted from the
ledger, `npm run repair-balances` rebuilds them and **nobody loses a hand** —
rolling the database back would void real pots that real people won. See
[AUDIT.md](AUDIT.md).

### The real thing: restoring after a disaster

Two shapes of disaster, one principle: the newest `poker-club-*.sql` file in
`C:\poker-backups` becomes the database again, and the audit trail covers the
gap between that file and the moment things died.

**The database is lost but the machine is fine** (corruption, an accidental
drop, a migration gone wrong):

```powershell
nssm stop NoRakeClub
psql -U postgres -c "DROP DATABASE IF EXISTS poker_club"
psql -U postgres -c "CREATE DATABASE poker_club"
$newest = Get-ChildItem C:\poker-backups\poker-club-*.sql | Sort-Object Name | Select-Object -Last 1
psql -U postgres -d poker_club -f $newest.FullName
nssm start NoRakeClub
```

(Database name per the dev-machine hosting setup below; on a standard install
it's `poker`.)

**The whole machine is dead**: follow "Moving day" below on the replacement,
with two changes. There is no old machine to drain or take a final backup on —
so at the restore step, sign into OneDrive and use the newest file from the
synced `poker-backups` folder; it is already off-site. And `backend\.env` died
with the machine, so write a fresh one. A new `JWT_SECRET` only means everyone
signs in again — accounts, passwords, 2FA enrollments, invites, balances, and
history all live in the restored database.

**Then reconcile the gap.** A restore rolls the club back to the moment of the
newest backup — up to an hour of play. The audit CSVs in `C:\poker-audit` are
newer (every 30 minutes) and also already off-site: open the most recent
`players.csv`, compare its balances against the freshly restored club, and
settle any real differences with admin adjustments, each carrying a note
(`restore make-good: ...`) so the ledger explains itself. Anything that moved
after the last audit snapshot is honestly gone — tell the table what window
was lost and square it visibly.

### Launch reset: zeroing the economy, keeping the people

This draws the line between test money and real money.

The club's first real sessions ran on tokens that meant nothing on their own:
balances had been handed out arbitrarily, and players squared up with each
other in cash afterwards. That settling-up is the part worth deleting. After
the reset the club runs the other way round — **friends pay the host up front,
the host mints that amount into their account, and the tokens in the account
are the money from then on.** Nobody chases anybody after a session.

So the reset is not housekeeping; it is the moment the ledger starts meaning
something. It zeroes the books without anyone losing their account:

```powershell
nssm stop NoRakeClub
cd C:\poker\backend
npm run economy-zero                                    # dry run: shows what would burn
npm run economy-zero -- --erase poker_club              # the real thing
nssm start NoRakeClub
```

It erases the ledger, every balance, all hand history, and all membership
terms; it keeps every login, password, 2FA enrollment, ban, and player note.
It cannot fire by accident: the default run is a dry run, the erase flag must
name the database it is pointed at, it refuses while the server is listening,
and it takes its own `pre-zero-*.sql` backup first (into `C:\poker-backups`)
and refuses to proceed if that fails. This is a launch-day tool, not a repair
tool — drifted wallets want `npm run repair-balances`.

**Then put the real money in — and hand the months back.** The reset clears
memberships as well as balances, so a returning player needs two things from
`/admin` before they can sit: a month, and the tokens they have paid in. Grant
the balance with a note saying what it was for; it lands in the ledger as an
`admin` row, so from the first token onward the books can prove where
everything came from. Until both land, a player can log in and watch but not
take a seat. (The host is exempt from the membership half — an admin always
counts as a member — but their balance is zeroed like everyone else's.)

Worth telling everyone plainly before the reset: balances are being wiped on
purpose, the old numbers were never real money, and nothing they paid in is
affected because it has not been paid in yet.

### The reset, step by step

Roughly ten minutes. The club is offline for the middle of it.

**1. Before you touch anything.** Nobody at a table (check the lobby), and a
fresh backup on disk — they are hourly, so the newest is at most an hour old:

```powershell
Get-ChildItem C:\poker-backups -Filter 'poker-club-*.sql' | Sort-Object Name -Descending | Select-Object -First 1
```

Prove it restores. A minute's work, touches nothing real, and it is the
difference between believing you can recover and knowing it:

```powershell
& C:\poker\scripts\restore-drill.ps1
```

Expect the last line to read:

```
PASS - the newest backup restores, and every wallet in it matches its ledger.
```

Anything else and **stop** — you have no proven way back yet, and the reset can
wait until you do.

**2. Erase.** The dry run refuses to say anything while the server is up, so
stop it first:

```powershell
nssm stop NoRakeClub
cd C:\poker\backend
npm run economy-zero                              # dry run: prints what would burn
npm run economy-zero -- --erase poker_club        # the real thing
nssm start NoRakeClub
```

Read the dry run before the real one. It names the database and counts exactly
what goes and what stays; if those numbers look unfamiliar, stop.

**3. Put the money back.** Every balance is zero and every membership is
cleared, so from `/admin` each returning player needs a month *and* the tokens
they have paid in, with a note saying what it was for. Until both land they can
log in and watch but not sit. You are exempt from the membership half — an
admin always counts as a member — but not from the zeroed balance.

**4. Give the spreadsheet a clean slate.** Two of the four CSVs are
append-only: they survive the erase and would otherwise drag the arbitrary-token
era into every graph of the real one.

Do this **after the erase** — any time after it, before or after the grants.
What matters is not doing it before: the audit task fires every 30 minutes
whatever you are doing, so archiving early just means it refills the "clean"
file with pre-reset rows and the cliff comes straight back. Archiving straight
after the erase gives the tidiest split, and a first row showing the club at
true zero before any money arrives.

Close `Audit.xlsx` in Excel first. Then:

```powershell
$stamp = Get-Date -Format 'yyyy-MM-dd'
New-Item -ItemType Directory -Force "C:\poker-audit\pre-reset-$stamp" | Out-Null
Move-Item C:\poker-audit\economy_history.csv,C:\poker-audit\balances_history.csv "C:\poker-audit\pre-reset-$stamp"
```

`players.csv` and `ledger_export.csv` are rewritten every run and need nothing
done to them. Nothing is deleted here — the old history keeps sitting in
`pre-reset-*` if you ever want it back.

**5. Check it took.** Force a snapshot rather than waiting half an hour — this
is also what recreates the two files you just moved, with headers:

```powershell
cd C:\poker\backend; npm run audit
```

Two things to compare against the dry run from step 2, and they are the two
ways this could have gone wrong:

- **`players=` matches the account count the dry run said it would KEEP.** This
  is the whole difference between `economy-zero` and a full wipe: people keep
  their logins, passwords, 2FA and notes. If that number dropped, something
  erased more than it should have — restore, and do not let anyone sign up
  again in the meantime.
- **`circulation=` equals exactly what you granted in step 3, and nothing
  else.** Straight after the erase and before any grants it reads `0.00`. Once
  you have granted, it is the sum of those grants to the cent. Anything else
  means tokens exist that you did not create.

The line ends `BALANCED` either way — that only says the books are
self-consistent, which empty books trivially are. It is those two numbers that
tell you the erase did what it claimed.

Then open `Audit.xlsx` and **Data - Refresh All**: the history sheets start
from this moment, and every graph built on them now describes real money only.

### If the reset goes wrong

Nothing here is one-way. `economy-zero` takes its own `pre-zero-poker_club-*.sql`
dump into `C:\poker-backups` before it erases anything, and refuses to continue
if that dump fails — so there is always a file from seconds before the erase,
on top of the hourly ones.

To put the club back exactly as it was:

```powershell
nssm stop NoRakeClub

# Credentials come from .env, so nothing is written down here — same trick
# restore-drill.ps1 uses.
$psql   = 'C:\Program Files\PostgreSQL\17\bin\psql.exe'
$dbUrl  = ((Select-String -Path 'C:\poker\backend\.env' -Pattern '^\s*DATABASE_URL=' |
            Select-Object -First 1).Line -replace '^\s*DATABASE_URL=', '').Trim().Trim('"')
$admin  = $dbUrl -replace '/[^/]+$', '/postgres'
# The pre-zero dump if there is one, otherwise the newest hourly.
$newest = Get-ChildItem C:\poker-backups -Filter 'pre-zero-poker_club-*.sql' -ErrorAction SilentlyContinue |
            Sort-Object Name -Descending | Select-Object -First 1
if (-not $newest) {
  $newest = Get-ChildItem C:\poker-backups -Filter 'poker-club-*.sql' |
              Sort-Object Name -Descending | Select-Object -First 1
}
if (-not $newest) { throw 'No backup found in C:\poker-backups' }
Write-Output "restoring $($newest.Name)"

& $psql $admin -c "DROP DATABASE poker_club WITH (FORCE)"
& $psql $admin -c "CREATE DATABASE poker_club"
& $psql $dbUrl -v ON_ERROR_STOP=1 -f $newest.FullName
nssm start NoRakeClub
```

Then `npm run audit` and expect the old numbers back. If you also moved the
CSVs in step 4, move them back out of `pre-reset-*` to match.

A restore is safe here in a way it normally is not: the usual objection is that
rolling back voids real hands somebody played, but immediately after a reset
there is nothing to lose — nobody has played yet.

## 6b. The audit books

A read-only snapshot of the economy every 30 minutes, so you can see who owns
what, prove every token traces back to a mint, and catch anything that moved
outside the ledger:

```powershell
schtasks /create /tn "PokerAudit" /sc minute /mo 30 `
  /tr "powershell -NoProfile -ExecutionPolicy Bypass -File C:\poker\scripts\audit-task.ps1"
```

It writes CSVs to `C:\poker-audit` — put that inside the synced folder from the
last step and the audit trail leaves the house too. Full details, including the
Excel setup, are in [AUDIT.md](AUDIT.md).

## 7. Updating to new code

**Almost every deploy is three commands.** Nearly all changes are source code
only, and source needs no install step: the backend runs straight from `src/`,
and the frontend only has to be rebuilt.

```powershell
cd C:\poker
git pull
cd frontend; npm run build
nssm restart NoRakeClub        # drains gracefully, then comes back up
```

`npm run build` is the moment the site actually changes — it overwrites
`frontend\dist`, which is what players are served. Until then the old build
keeps serving, so you can stop half-way and nothing is broken.

### When you need more than that

Two things sometimes change, and each needs one extra step: the **dependency
lists** (`package-lock.json`) and the **database schema**
(`backend\migrations`). Rather than guess, note where you were before pulling
and ask git:

```powershell
cd C:\poker
$before = git rev-parse HEAD
git pull
git diff --name-only $before HEAD -- frontend/package-lock.json backend/package-lock.json backend/migrations
```

**Prints nothing** — the common case. Use the three-command deploy above.

**Prints a `package-lock.json`** — that side's dependencies changed, so install
them before building. Only the side that changed:

```powershell
cd C:\poker\frontend; npm ci      # only if frontend/package-lock.json changed
```

The backend is different, and getting this wrong takes the club down:

```powershell
nssm stop NoRakeClub              # REQUIRED before a backend npm ci
cd C:\poker\backend; npm ci
nssm start NoRakeClub
```

**Stop the service first, every time.** `npm ci` deletes `node_modules`
outright before reinstalling, and the backend depends on `bcrypt`, which is a
native `.node` binary that the running server holds open. Windows refuses to
delete a file that is in use, so the delete gets most of the way, hits
`bcrypt.node`, and aborts with `EPERM` — leaving `node_modules` half-erased.

The failure is nastier than it sounds, because the running process survives it:
Node keeps already-loaded modules in memory, so `/api/health` still answers 200
while anything needing a module it has not loaded yet fails. That shows up as
**"internal server error" on login**, because parsing a JSON body reaches for
`iconv-lite/encodings` for the first time and it is no longer on disk. The
hourly audit breaks the same way and, left alone for six hours, the heartbeat
halts the club.

Recovery is the same three commands: stop the service, run `npm ci` to
completion with nothing holding the lock, start it again. No data is at risk —
the ledger is in Postgres and untouched — but nobody can log in until it is done.

**Prints anything under `backend/migrations`** — the schema changed, and the
server does **not** migrate itself at startup. Skipping this 500s every login:

```powershell
cd C:\poker\backend; npm run migrate
```

Then build and restart as usual.

### If `npm ci` hangs

`npm ci` deletes `node_modules` outright and re-downloads every package, so it
needs the network for the whole run. If one connection dies mid-fetch it sits
there silently for five minutes before retrying — no output, no spinner. Make
it fail fast and retry instead:

```powershell
npm ci --fetch-timeout=60000 --fetch-retry-maxtimeout=20000
```

Safe to interrupt with Ctrl-C and safe to re-run: it always starts clean, and
whatever it already downloaded stays in the npm cache, so the retry is quicker.
The club keeps serving throughout — `node_modules` is only used to *build*, and
`dist` is untouched until a build succeeds.

## Quick health checks

- `https://poker.yourdomain.com/api/health` → `{"status":"ok","db":"connected"}`.
  It answers "can players play right now?": a halted club or an unreachable
  database reads 503, so point a free uptime monitor (e.g. UptimeRobot) at this
  URL and your phone hears about every failure that matters — machine, process,
  tunnel, database, or books.
- `nssm status NoRakeClub` → `SERVICE_RUNNING`
- Logs: `nssm set NoRakeClub AppStdout C:\poker\logs\out.log` (once) routes
  the JSON logs to a file you can read with `Get-Content -Tail 50 -Wait`.

## Hosting temporarily from your dev machine

The club is light enough to share your everyday computer — you can work,
browse, even keep developing this repo while it runs. Follow the guide
above with three changes so the live club and the dev checkout never touch:

1. **Skip step 1's installs** you already have (Git, Node, PostgreSQL) —
   you still need NSSM and, in step 5, the Cloudflare connector.
2. **Still clone fresh to `C:\poker`** — the club runs from its own copy,
   so day-to-day development in your working tree can't redeploy it by
   accident. Updating the club stays deliberate (step 7, run in `C:\poker`).
3. **Different database and port.** Name the database `poker_club` instead
   of `poker` (your dev database probably owns that name), and add
   `PORT=4100` to `C:\poker\backend\.env`. Point the tunnel's public
   hostname at `localhost:4100`. Tests, the soak, and the dev server all
   live on other ports and databases, so nothing we do in development can
   reach the club's ledger.

Two habits while your work machine is the host: keep the sleep settings
from step 4 (or the club naps when you step away), and treat reboots like
brief outages — any live hand voids safely, but warn the table if you can.

## Moving day: migrating to the spare PC

Everything that matters lives in the database; the move is an evening
errand and the URL never changes.

1. On the spare PC: guide steps 1–4 (installs, `poker` database, `.env`
   with the **same `JWT_SECRET`** so nobody gets signed out, build,
   service) — but don't register anything on the empty database.
2. On this machine: `nssm stop NoRakeClub` (drains any live hand), then one
   final backup: `powershell -File C:\poker\backup.ps1`.
3. Restore it on the spare PC:
   `psql -U poker -d poker -f <the .sql file>` — accounts, balances,
   ledger, and hand history all arrive together.
4. In the Cloudflare dashboard, open the tunnel and run its connector
   install command on the spare PC; remove the connector from the old
   machine (Zero Trust → Tunnels → your tunnel → Connectors). The public
   hostname follows the tunnel, so friends notice nothing.
5. Re-create the two scheduled tasks on the spare PC — the backup
   (step 6) and the audit (step 6b). The scripts themselves arrive with
   `git clone`, and the history in `C:\poker-audit` arrives with the cloud
   sync, so only the schedules are machine-local. **Delete both tasks on the
   old machine first** (`schtasks /delete /tn "PokerAudit"` and
   `/tn "PokerBackup"`): two boxes appending to the same synced history would
   interleave snapshots, and two dumping the same hour would fight over the
   same filename. Keep `C:\poker-audit` at the same path on both machines so
   the Power Query connections inside `Audit.xlsx` keep resolving.
6. On this machine: `nssm remove NoRakeClub confirm`, `schtasks /delete /tn
   "PokerBackup"`, and re-enable your normal sleep settings.
