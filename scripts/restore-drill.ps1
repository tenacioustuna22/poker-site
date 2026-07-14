# The monthly fire drill: prove the newest backup actually restores, and that
# the club inside it is internally sound. An untested backup is an assumption —
# this is the difference between believing you can recover and knowing it.
#
# Safe to run any time, even with the club live: it restores into a throwaway
# database (poker_restore_test) and drops it afterwards. Nothing touches the
# real one.

$ErrorActionPreference = 'Stop'

$envFile = 'C:\poker\backend\.env'
$psql    = 'C:\Program Files\PostgreSQL\17\bin\psql.exe'

$line  = Select-String -Path $envFile -Pattern '^\s*DATABASE_URL=' | Select-Object -First 1
$dbUrl = ($line.Line -replace '^\s*DATABASE_URL=', '').Trim().Trim('"')
$base  = $dbUrl -replace '/[^/]+$', ''
$admin = "$base/postgres"
$test  = "$base/poker_restore_test"

$backup = Get-ChildItem C:\poker-backups -Filter 'poker-club-*.sql' |
  Sort-Object Name -Descending | Select-Object -First 1
if (-not $backup) { throw 'No backups found in C:\poker-backups' }
Write-Output ("Restoring " + $backup.Name + " into a throwaway database...")

& $psql $admin -q -c "DROP DATABASE IF EXISTS poker_restore_test" | Out-Null
& $psql $admin -q -c "CREATE DATABASE poker_restore_test" | Out-Null
& $psql $test -q -v ON_ERROR_STOP=1 -f $backup.FullName | Out-Null
if ($LASTEXITCODE -ne 0) { throw ("The backup did NOT restore cleanly (psql exit " + $LASTEXITCODE + ")") }

# The restored copy must satisfy the same invariant the audit enforces on the
# live club: every wallet equals the sum of its own ledger rows. A backup that
# restores but doesn't reconcile is a backup of a problem.
$verdict = & $psql $test -t -A -c @"
SELECT 'users=' || (SELECT count(*) FROM users)
    || '  ledger_rows=' || (SELECT count(*) FROM token_transactions)
    || '  wallets=' || (SELECT coalesce(sum(token_balance), 0) FROM users)
    || '  adrift=' || (SELECT count(*) FROM (
         SELECT u.id FROM users u
         LEFT JOIN token_transactions t ON t.user_id = u.id
         GROUP BY u.id
         HAVING u.token_balance <> coalesce(sum(t.amount), 0)) x)
"@
& $psql $admin -q -c "DROP DATABASE poker_restore_test" | Out-Null

Write-Output ("  " + $verdict.Trim())
if ($verdict -match 'adrift=0' -and $verdict -match 'users=[1-9]') {
  Write-Output 'PASS - the newest backup restores, and every wallet in it matches its ledger.'
} else {
  throw ("FAIL - the restored copy is not sound: " + $verdict.Trim())
}
