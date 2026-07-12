# The audit books

A read-only snapshot of the whole token economy, written to CSV every 30
minutes and read by an Excel workbook. It exists to answer three questions
without trusting the app: **who owns what**, **where did every token come
from**, and **did anything move that shouldn't have**.

The database is still the source of truth and the nightly `pg_dump` is still
the real restore. This is the human-readable safety net on top: an
append-only history you can eyeball, and a balance check that fires the moment
the books stop adding up.

## The invariant

Every token that exists was minted by the host, and the only thing that
destroys one is a membership charge. Buying into a game just turns tokens into
chips, so table flows cancel against the chips sitting on the felt. That leaves
one equation, checked on every snapshot:

```
wallets + chips on tables  ==  sum of every non-table ledger row
```

If the two sides ever disagree, a balance moved **outside the ledger** — a bug,
a manual `UPDATE`, or corruption. The export says `BALANCED` or `MISMATCH`, and
a mismatch names its own cause:

| Line | Meaning |
|---|---|
| `a wallet balance moved without a ledger row` | Someone's `token_balance` changed with nothing recording it. |
| `chips are on a table that no buy-in paid for` | Chips exist on the felt that no one bought. |
| `N ledger rows of an unrecognised type` | A transaction type the books don't know how to account for. |

The check sums *everything that isn't a table flow* rather than naming the
types it knows, so adding a new transaction type later can't silently unbalance
the books — it surfaces as `unknown_rows` instead.

## What it writes to `C:\poker-audit`

| File | Shape | Why |
|---|---|---|
| `balances_history.csv` | **append-only**, one row per player per snapshot | The restore source. Read any player's total at any point in time. |
| `economy_history.csv` | **append-only**, one row per snapshot | Circulation over time, plus the balance check. |
| `players.csv` | rewritten each run | Current per-player metrics (see below). |
| `ledger_export.csv` | rewritten each run | Every transaction, with usernames resolved. |
| `audit.log` | appended | One line per run. |

Per-player columns in `players.csv`:

- **total_tokens** — wallet **+** chips currently in play. What they actually own.
- **net_deposits / net_withdrawals** — the host's credits and debits (`admin` rows). This is the only way tokens enter or leave.
- **table_realized** — profit from games already cashed out of.
- **table_lifetime** — realized **+** chips still on the felt. True lifetime P&L.
- **membership_paid / months_paid** — what they paid for membership.
- **months_comped** — months the host gave away free.

## Running it

```powershell
cd C:\poker\backend
npm run audit
```

Writes to `C:\poker-audit` by default; set `AUDIT_DIR` to send it elsewhere. It
opens a `READ ONLY` transaction, so it physically cannot write to the ledger.

## Scheduling it

```powershell
schtasks /create /tn "PokerAudit" /sc minute /mo 30 `
  /tr "powershell -NoProfile -ExecutionPolicy Bypass -File C:\poker\scripts\audit-task.ps1"
```

Put `C:\poker-audit` inside a OneDrive/Google-Drive-synced folder and the whole
audit trail leaves the house for free — and survives the PC dying.

## The Excel workbook

One-time setup. Power Query connections can't be scripted, so this part is
clicks:

1. New workbook → save as `C:\poker-audit\Audit.xlsx`.
2. **Data → Get Data → From File → From Text/CSV**, pick `players.csv`, **Load
   To… → Table → New worksheet**. Rename the sheet **Players**.
3. Repeat for `economy_history.csv` (**Economy**), `balances_history.csv`
   (**History**), and `ledger_export.csv` (**Ledger**).
4. **Data → Queries & Connections**, then for each query: right-click →
   **Properties** → tick **Refresh every 30 minutes** *and* **Refresh data when
   opening the file**.

**What "self-refreshing" actually means:** the 30-minute *snapshot* is taken by
Task Scheduler whether or not Excel is running, so you never miss one. Power
Query refreshes the *workbook* when you open it and every 30 minutes while it
stays open — Excel cannot refresh a closed file. Nothing is ever lost; the
sheet just catches up when you open it.

### Solvency at a glance

Tokens are pegged to USD at deposit, but the reserve behind them is BTC — which
moves. On the **Economy** sheet, put your current reserve in a spare cell and
compare it to what you owe:

| Cell | Value |
|---|---|
| Token liability (USD) | `=INDEX(Economy[circulation], COUNTA(Economy[circulation]))` |
| BTC reserve (USD) | *typed in by hand* |
| Surplus / deficit | `= reserve − liability` |

If that ever goes negative, the club owes more than it holds.

## When it says MISMATCH

1. Don't panic and don't mint anything to "fix" the total — that hides the cause.
2. Open `economy_history.csv` and find the first snapshot where `reconciles`
   flipped to `false`. The 30-minute cadence brackets when it happened.
3. Compare `balances_history.csv` across that boundary to see whose total moved.
4. Cross-check `ledger_export.csv` for that player over the same window.
5. The nightly `pg_dump` from before the boundary is the clean restore point.

Note: a host **revoke** of a membership writes no ledger row, so it leaves no
trace here. It moves no money, but it does let a player buy a fresh month
immediately — which is the one legitimate way the same player can be charged
for membership twice in quick succession.
