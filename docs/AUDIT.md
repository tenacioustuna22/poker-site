# The audit books

A snapshot of the whole token economy, taken every 30 minutes and read by an
Excel workbook. It answers three questions without trusting the app: **who owns
what**, **where did every token come from**, and **did anything move that
shouldn't have**.

It is not only a report. **If the books do not balance, the audit stops the
club** — see [section 5](#5-what-happens-when-the-money-is-wrong). Detection
that only wrote the problem down would leave the club dealing on known-bad books
until somebody opened a spreadsheet, and every hand played in the meantime would
pile on top of the corruption.

Recovery is a **rebuild, not a rollback**: `npm run repair-balances` recomputes
wallets from the append-only ledger, so nobody loses the pot they won. Restoring
a `pg_dump` is the last resort, not the first.

---

## 1. The invariant

Tokens are only ever created by the host and only ever destroyed by a
membership charge. Buying into a game doesn't create anything — it just turns
tokens into chips, so table flows cancel against the chips sitting on the felt.
That leaves one equation, checked on every snapshot:

```
wallets + chips on tables  ==  sum of every non-table ledger row
```

The check sums *everything that isn't a table flow* rather than naming the
types it knows about. That matters: adding a new transaction type later can't
silently unbalance the books — an unrecognised one surfaces as `unknown_rows`
instead of quietly breaking the maths.

An unrecognised type on its own does **not** halt the club. The equation still
adds up, so it is a bookkeeping gap rather than missing money: it is worth
saying out loud, but not worth stopping a game over. Add the new type to
`KNOWN_TYPES` in `audit-export.mjs` and it stops being a mystery. Only a genuine
imbalance — `reconciles = FALSE` — stops play.

### The two halves

`reconciles` is the headline, but it's made of two independent checks, and
they're reported separately so a failure tells you **which side** broke.

**`balances_backed` — are the wallets honest?**

```
sum of every token_balance  ==  sum of every row in the ledger
```

Every token in a wallet should have arrived through a recorded transaction.
FALSE means a balance moved with nothing explaining it — a hand-edited
database, or a bug that credited someone without writing the row.

**`chips_backed` — are the chips honest?**

```
chips on all tables  ==  (everything bought in)  −  (everything cashed out)
```

Chips are just tokens in a temporary costume. If players bought in for 1000 and
cashed out 700, exactly 300 must still be on the felt. This holds across the
club even though individuals win and lose, because poker is zero-sum: chips
move *between* players, they are never created.

FALSE means chips exist that nobody paid for. Worth knowing: **this is an
independent check on the pot maths.** If a chopped pot or an all-in side pot
ever paid out a chip more or less than the pot held, the chips on the felt
would drift from what was bought in, and this goes red.

### The ledger types

| `type` | Amount | What it is |
|---|---|---|
| `admin` | ± | Host mints or removes tokens. The only way supply changes. |
| `membership` | −5.00 | A player bought a month. The only way tokens are destroyed. |
| `membership_grant` | 0.00 | Host comped a month. No tokens move; recorded so comped months can be counted. |
| `membership_revoke` | 0.00 | Host ended a term early. No tokens move; recorded because it's the one thing that lets a player buy a second month the same day. |
| `buy_in` / `top_up` | − | Wallet → chips. |
| `cash_out` | + | Chips → wallet. |

---

## 2. What it writes to `C:\poker-audit`

| File | Shape | Why |
|---|---|---|
| `balances_history.csv` | **append-only**, one row per player per snapshot | The restore source, and how you find *who* moved. Carries `wallet`, `chips_in_play`, `total_tokens`, `is_member`, and `table_lifetime` (lifetime poker P&L) so both ownership and earnings can be graphed over time. |
| `economy_history.csv` | **append-only**, one row per snapshot | Circulation over time, plus the balance check. |
| `players.csv` | rewritten each run | Current per-player metrics. |
| `ledger_export.csv` | rewritten each run | Every transaction, usernames resolved. |
| `audit.log` | appended | One plain-English line per run. |

Per-player columns in `players.csv`:

- **total_tokens** — wallet **+** chips in play. What they actually own.
- **net_deposits / net_withdrawals** — the host's credits and debits (`admin`).
- **table_realized** — profit from games already cashed out of.
- **table_lifetime** — realized **+** chips still on the felt. True lifetime P&L.
- **membership_paid / months_paid** — what they paid for membership.
- **months_comped** — months the host gave away free.

---

## 3. Running and scheduling

```powershell
cd C:\poker\backend
npm run audit
```

Writes to `C:\poker-audit`; set `AUDIT_DIR` to send it elsewhere. It reads the
economy inside a `READ ONLY, REPEATABLE READ` transaction: read-only so it cannot
touch the ledger, and repeatable-read so all of its queries see the same instant —
otherwise a buy-in landing between them would make the sheets disagree and raise
a mismatch that was never real.

The one thing it may write is the halt flag, and only when the books do not
balance. It exits non-zero in that case, so the scheduled task's Last Result
shows the failure too.

```powershell
schtasks /create /tn "PokerAudit" /sc minute /mo 30 `
  /tr "powershell -NoProfile -ExecutionPolicy Bypass -File C:\poker\scripts\audit-task.ps1"
```

Put `C:\poker-audit` inside a OneDrive/Google-Drive-synced folder and the audit
trail leaves the house for free — and survives the PC dying.

---

## 4. The Excel workbook

One-time setup; Power Query connections can't be scripted.

1. New workbook → save as `C:\poker-audit\Audit.xlsx` (same folder as the CSVs).
2. **Data → Get Data → From File → From Text/CSV** → pick `players.csv`.
   Confirm the delimiter is a comma, then — **don't hit Load** — use the arrow
   next to it: **Load To… → Table → New worksheet**. Rename the sheet
   **Players**.
3. Repeat for `economy_history.csv` (**Economy**), `balances_history.csv`
   (**History**), `ledger_export.csv` (**Ledger**).
4. **Data → Queries & Connections**, and for *each* query: right-click →
   **Properties** → tick **Refresh every 30 minutes**, **Refresh data when
   opening the file**, and **Enable background refresh**. Save.

**What "self-refreshing" really means:** the 30-minute *snapshot* is taken by
Task Scheduler whether or not Excel is running, so a snapshot is never missed.
Power Query refreshes the *workbook* on open and every 30 minutes while it
stays open — Excel cannot refresh a closed file. Nothing is lost; the sheet
just catches up when you open it.

### Set this up before you need it

**Conditional formatting on the Economy sheet.** Select the `reconciles` column
→ **Home → Conditional Formatting → Highlight Cells Rules → Equal To** →
`FALSE` → red. Do the same for `balances_backed` and `chips_backed`. Now a bad
snapshot is impossible to scroll past.

**The one cell you actually watch**, anywhere on the Economy sheet:

```excel
=IF(INDEX(economy_history[reconciles],ROWS(economy_history[reconciles]))=TRUE,"OK","*** INVESTIGATE ***")
```

`ROWS()` counts the rows, `INDEX()` takes the last one — and because the
history is append-only, the last row is always the newest snapshot. It keeps
pointing at the latest reading forever, without ever being edited.

### Solvency

Tokens are pegged to USD at deposit, but the reserve behind them is BTC, which
moves. On the Economy sheet:

| Label | Value |
|---|---|
| Token liability (USD) | `=INDEX(economy_history[circulation],ROWS(economy_history[circulation]))` |
| BTC reserve (USD) | *typed in by hand* |
| Surplus / deficit | `= reserve − liability` |

If that goes negative, the club owes more than it holds.

### The graphs

All of these live on one sheet (e.g. `books_balance`) so the state of the club
is a single glance. Build the charts *from the query tables* — a chart anchored
to a table grows with it, so new snapshots flow into every graph on refresh.

**Per-player charts come from a PivotChart on the History table:**

1. Click inside the History table → **Insert → PivotChart** → *Existing
   Worksheet* → pick a cell on the graphs sheet.
2. **Axis** = `snapshot_at`, **Legend** = `username`, **Values** = Sum of
   `total_tokens` → chart type **Line**. That's *what each player owns, over
   time*.
3. Repeat with **Values** = Sum of `table_lifetime` for *what each player has
   won or lost at the tables, over time* — earnings without deposits muddying
   them.
4. In **PivotTable Options → Data**, tick **Refresh data when opening the
   file** — pivots cache their data and do *not* follow the query refresh on
   their own. **Data → Refresh All** updates everything at once while the file
   is open.

The legend filter (the funnel on the chart) ticks players on and off — useful
once the roster outgrows a readable line chart.

**Club-wide charts are plain line charts on the Economy table:**

- **Chips on the felt over time** — select the `snapshot_at` and
  `chips_on_tables` columns (Ctrl-click the second) → **Insert → Line**.
- **Net money in over time** — deposits minus withdrawals is `minted −
  redeemed`. Type a header `net_deposited` in the first empty cell to the right
  of the Economy table, and `=[@minted]-[@redeemed]` in the cell below; the
  table adopts the column and fills it on every refresh. Chart it against
  `snapshot_at` like the others.
- Worth having too: `snapshot_at` vs `wallets` and `chips_on_tables` as a
  **stacked area** — the two stack to `circulation`, so one picture shows the
  economy's size *and* how much of it is sitting in play; and
  `membership_revenue` over time, which is the club's actual income line.

Solvency over time needs a number no export can know — the BTC reserve — so if
you want that graphed, keep a small hand-typed table of `date, reserve (USD)`
on the graphs sheet and chart it against `circulation`. The gap between the two
lines is the surplus.

### Gotchas

- **"External Data Connections have been disabled"** — Excel shows this banner
  when you reopen the workbook. Click **Enable Content**, or nothing refreshes.
- **Don't open the CSVs directly in Excel.** That locks the file and the next
  export can't write. Always go through `Audit.xlsx`. (A blocked run recovers
  on its own 30 minutes later.)
- **New columns don't appear automatically.** Power Query pins the column count
  when you first import a file. If a future change adds a column, re-import
  that one query — or, without losing anything built on the table: **Data →
  Queries & Connections** → double-click the query → click the **Source** step
  → in the formula bar change `Columns=6` to the new count → **Close & Load**.
  New *rows* always flow through untouched.
  (This used to apply: `table_lifetime` was added to `balances_history.csv`
  after the fact, so the **History** query needed a one-time bump from 6 to 7
  columns. The 2026-09-04 economy reset archived that file and the exporter
  wrote a fresh one carrying all seven from its first row, so the bump is no
  longer needed — re-import History once against the new file and it is
  simply right.)

---

## 5. What happens when the money is wrong

**Nothing waits for you to notice.** There are two tripwires and they both act
on their own:

| Trigger | What fires | How long it takes |
|---|---|---|
| A hand gives back more or fewer chips than it took | The hand is **voided** and never written; the club **halts** | **Instantly** |
| The books stop balancing for any other reason | The audit **halts** the club itself | **Within one export (30 min)** |

The first is caught in the engine, at the last gate before a number becomes
permanent: every hand records what it started with, and nothing can add to or
take from its players while it runs, so the same total must come back out. If it
doesn't, the hand is voided to the boundary the database already holds, every
stack goes back where it started, and no bad number ever reaches the ledger.

The second is this file's job. Finding a mismatch and merely writing it down
would leave the club dealing on books known to be wrong until somebody happened
to open a spreadsheet — and every hand played in the meantime piles on top of
the corruption. So the audit throws the same switch.

The halt lives in the **database**, not in the server's memory, which matters
twice over: the restart NSSM performs on a crash cannot shrug it off, and the
audit — a separate process — can raise it at all. The server re-reads the flag
every 15 seconds, so a halt raised from outside stops the dealing without anyone
being at the keyboard.

While halted: no hands are dealt, nothing that could move a token is accepted,
and players are told plainly that the club is paused and nothing has been lost.
The site stays up, so they see *why* rather than a dead server, and you can still
reach `/admin` and the books.

### How you find out

- `/admin` shows a red banner with the reason, the time, and the commands
- `C:\poker-audit\audit.log` says `CLUB HALTED`
- Players tell you they can't play

### Putting it right

```powershell
nssm stop NoRakeClub
cd C:\poker\backend
npm run repair-balances            # dry run: shows every drifted wallet
npm run repair-balances -- --fix   # rebuilds them from the ledger, lifts the halt
nssm start NoRakeClub
```

**Nobody loses a hand.** A wallet is only ever a cached sum of an append-only
ledger, so when the two disagree it is the wallet that is wrong — the repair
recomputes it. It deliberately does **not** write a correcting transaction: that
would move the ledger to meet the bad balance and quietly bless the error.

It refuses to run while the server is up (rewriting balances under a live hand
would race whatever it is settling), and it refuses outright if a wallet's ledger
sums below zero — that account holds tokens the ledger never saw, which is a
bigger problem than drift and wants a human, not a script.

**Do not mint tokens to make the total look right.** It buries the cause, the
next snapshot is still wrong, and you lose the record of who was affected.

**A restore is the last resort, not the first.** Rolling the database back voids
real hands that real people played — someone loses the pot they won. Repair costs
nobody anything. Restore only when repair refuses, i.e. when the ledger itself is
not a complete record.

## 6. Working out what actually happened

The club is already stopped and the money is already safe, so this is diagnosis,
not firefighting. Each sheet answers one question.

Work the sheets in order. Each one answers exactly one question.

### Step 1 — WHEN: the Economy sheet

Find the **first row where `reconciles` is FALSE**. That row and the one above
it **bracket the incident to a 30-minute window**. Note both `snapshot_at`
values; everything below keys off them.

Then read *which* check failed:

| Column | Meaning |
|---|---|
| `balances_backed = FALSE` | A **wallet** moved outside the ledger. |
| `chips_backed = FALSE` | **Chips** were created or destroyed at a table. |
| `unknown_rows > 0` | A transaction type the books can't account for. |

### Step 2 — HOW MUCH: still on Economy

Compare `circulation` against `external_supply` on that row. The difference is
**exactly how many tokens are unaccounted for**. If circulation reads 3,610 and
supply reads 3,110, you are hunting **500 tokens**. Knowing the number usually
identifies the culprit on sight.

### Step 3 — WHO: the History sheet

This is why the balance history is per-player *and* append-only — you can diff
across the break.

1. Click inside the History table → **Insert → PivotTable**
2. **Rows** = `username`, **Columns** = `snapshot_at`, **Values** = Sum of
   `total_tokens`
3. Find the two columns matching your good and bad snapshots

Every player is now a row showing their total before and after. **The one whose
total moved by the amount from Step 2 is your culprit.** Everyone else will be
flat or explained.

### Step 4 — WHY: the Ledger sheet

Filter `username` to that player, sort by `created_at`, and look at the window
between the two snapshots.

- **Wallet moved, no ledger row in that window** → the unbacked change.
  Something wrote to the database directly.
- **`chips_in_play` moved with no `buy_in` / `top_up` / `cash_out`** → chips
  appeared at a table. This is where a pot-splitting bug would show itself.
- **A row exists but its `type` is unfamiliar** → that's the `unknown_rows`.

`audit.log` says the same thing in one line, if you'd rather read it there:

```
MISMATCH - circulation 3610.00 vs supply 3110.00
  * a wallet balance moved without a ledger row
```

### Then repair

Once you know what happened, section 5 has the commands. The **last snapshot
where `reconciles` was TRUE** holds every player's correct `total_tokens`, so
it is also the number to sanity-check the repair against.

### One thing that is *not* a fault

A player can legitimately be charged for two months in quick succession: if the
host **revokes** their term, they may immediately buy a fresh one. The
`membership_revoke` row sitting between the two `membership` charges in the
Ledger is what explains it — which is exactly why revokes are recorded.
