# The money safety net

The one-page map of everything protecting the tokens. The deep runbooks live in
[AUDIT.md](AUDIT.md) (the books, Excel, diagnosis) and
[HOME-SERVER.md](HOME-SERVER.md) (backups, restore, moving day). This page is
what to read when something has gone wrong and you need to know what the system
already did and what is yours to do.

---

## The foundation: you can always answer "whose money is whose"

Everything rests on one design fact: **a wallet is nothing but the sum of that
player's ledger rows.** The ledger (`token_transactions`) is append-only — no
code path updates or deletes a row, ever — and every token that moves lands in
it as one of six types:

| Type | What it is |
|---|---|
| `admin` | You minted or removed tokens (deposits/withdrawals) |
| `membership` | A player bought a month (−5.00, destroyed) |
| `membership_grant` / `membership_revoke` | You comped or ended a term (0.00, trace only) |
| `buy_in` / `top_up` | Wallet → chips at a table |
| `cash_out` | Chips → wallet |

So "who owns what" has **three independent answers**, and you would need to
lose all three at once to be stuck:

1. **The database** — live truth, on the machine.
2. **`C:\poker-audit`** — `balances_history.csv` holds every player's total at
   every 30-minute mark (append-only, so it is also tamper-evident);
   `ledger_export.csv` is the whole ledger with usernames. Cloud-synced.
3. **`C:\poker-backups`** — a full database snapshot every hour, 30 days kept,
   restore-tested. Cloud-synced.

The schema itself refuses a negative wallet and negative chips, and all four
code sites that move money run inside database transactions — a crash cannot
leave half a movement.

## The tripwires: nothing waits for you to notice

| Watchdog | Catches | Reacts in |
|---|---|---|
| **Conservation guard** (in the engine) | A hand giving back more or fewer chips than it took — the only way money is *created* | Instantly |
| **The audit** (every 30 min) | Anything else: a wallet moved outside the ledger, chips no buy-in paid for | ≤ 30 min |
| **The heartbeat** (server, every 15 s) | The audit itself dying — task deleted, Node moved, machine asleep | Amber warning at 2 h, halt at 6 h |

All three throw the same switch: **the halt**. It lives in the database, so a
crash-restart cannot shrug it off; it is raised in memory *before* the database
write, so it works even when the database is the thing failing; and the audit
raises it *before* writing any file, so a locked spreadsheet cannot suppress it.

While halted: no hands are dealt, nothing that could move a token is accepted
(including the lapsed-membership sweep), players are told the club is paused
and nothing has been lost, and you can still reach `/admin` and the books.

## Every dangerous scenario

### 1. A hand pays out wrong — chopped pot, side pot, any engine bug
The one scenario that *creates* money. The guard compares chips-in to
chips-out at the boundary, before anything is written. On failure the hand is
**voided** — every stack returns to its pre-hand value, the bad numbers never
touch the database — and the club halts.
**You:** the wallets are clean by construction; run the repair flow below (it
will find nothing to fix and lift the halt), and report the void so the bug
gets fixed before play resumes.

### 2. A wallet changed with no ledger row
A script pointed at the live database, a hand-edit in psql, a future bug. The
audit's `balances_backed` check fails within 30 minutes and the club halts.
**You:** the repair flow below. Wallets are rebuilt from the ledger — the
ledger was right, the cached balance was wrong. **Nobody loses a hand.**

### 3. Chips on a table that no buy-in paid for
The audit's `chips_backed` check fails within 30 minutes and the club halts.
**You:** repair fixes wallets; seats it does not touch. If a *seat* itself
holds phantom chips, that is the one case where the fix is manual — the hourly
backup holds the last-good boundary, and the audit history shows exactly when
it appeared.

### 4. You fat-finger an adjustment (+500 instead of +50)
**Not detected, on purpose** — the wallet and ledger agree, they just agree on
the wrong number. The books prove no money was *conjured*, not that you meant
it. **You:** adjust it back with a note. Both rows stay in the ledger, so the
trail is honest.

### 5. Server crash, power cut, reboot mid-hand
Not a books problem. The database only ever holds hand boundaries; the
in-flight hand voids and every stack restores to the last boundary. NSSM
restarts the service. **You:** nothing.

### 6. The audit stops running
The watchman dying used to be silent. Now: amber banner on `/admin` after two
hours, halt after six (production only). The moment the audit runs again, this
halt lifts itself — but a halt raised for *missing money* is never lifted by
time passing, only by repair.
**You:** fix the `PokerAudit` scheduled task (`schtasks /query /tn PokerAudit`,
check Last Result; re-create it per [AUDIT.md](AUDIT.md)). No repair needed.

### 7. The database fails at the worst moment
The halt rises in memory first, so dealing stops in this process even if the
flag cannot be written; the 15-second poll retries the write until it lands.
(With the database down, nothing can move money anyway.) **You:** fix
Postgres; everything else follows.

### 8. The whole machine dies
The backups and the audit trail are in cloud-synced folders, so they left the
house. **You:** the restore recipe in [HOME-SERVER.md](HOME-SERVER.md) — new
machine, restore the newest hourly dump, same `JWT_SECRET`, repoint the
tunnel. Worst case loses one hour, and the hands in that hour are still
readable in the synced `ledger_export.csv`.

### 9. Someone gets into the host account
Minting is admin-only and requires 2FA in production. Every mint is a ledger
row with a timestamp — the books will *balance* (the tokens are real, just
illegitimate), so **this does not halt**. The defense is the trail: the
Ledger sheet shows every `admin` row, and circulation jumping without a real
deposit behind it is the tell. **You:** revoke sessions (change password),
remove the bad mints with offsetting adjustments, keep the notes honest.

## The recovery flow (the only commands you need)

```powershell
nssm stop NoRakeClub
cd C:\poker\backend
npm run repair-balances            # dry run: who drifted, by how much
npm run repair-balances -- --fix   # rebuild wallets from the ledger, lift the halt
nssm start NoRakeClub
```

Three rules burned in:

- **Repair, don't restore.** A restore voids real pots that real people won;
  repair recomputes and costs nobody anything. Restore only when repair
  refuses — which it does if a wallet holds money the ledger never saw,
  because that needs your eyes, not a script.
- **Never mint tokens to make a total look right.** It buries the cause and
  poisons the one record of who was affected.
- Repair refuses to run while the server is up. That is deliberate.

## How you find out

- **Your phone**, if an uptime monitor watches `/api/health` — the endpoint
  answers "can players play right now?", so a halt, a dead machine, a dead
  tunnel, and a dead database all trip the same alert.
- **Red banner** on `/admin`: halted, with the reason and these commands.
- **Amber banner** on `/admin`: the audit has gone quiet, play continues.
- `C:\poker-audit\audit.log`: one plain line per run — `BALANCED` or why not.
- Players telling you they can't play is the loudest alarm of all.

## The 60-second weekly habit

Open `Audit.xlsx`: **Books balance? → OK**, glance at the recent `admin` rows
(are they all yours?), and check the solvency cell against what you actually
hold. That covers the one gap no machine can: whether the numbers, while
perfectly balanced, are the ones you *meant*.
