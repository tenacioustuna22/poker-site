# Hourly snapshot of the live database (Task Scheduler). See docs/HOME-SERVER.md.
#
# pg_dump is read-only and takes a consistent MVCC snapshot, so this runs
# happily under a live game: it never blocks a hand and never catches a
# half-written transaction.
#
# The credentials are read from backend\.env rather than written here, so this
# file carries no secret and can live in the repo.

$ErrorActionPreference = 'Stop'

$dir     = 'C:\poker-backups'
$envFile = 'C:\poker\backend\.env'
$pgDump  = 'C:\Program Files\PostgreSQL\17\bin\pg_dump.exe'
$keep    = 720   # 30 days of hourly snapshots, at ~50 KB each

New-Item -ItemType Directory -Force $dir | Out-Null

$line = Select-String -Path $envFile -Pattern '^\s*DATABASE_URL=' | Select-Object -First 1
if (-not $line) { throw "No DATABASE_URL in $envFile" }
$dbUrl = ($line.Line -replace '^\s*DATABASE_URL=', '').Trim().Trim('"')

# The hour is in the name: without it every run of the day would overwrite the
# same file and there would be no such thing as an hourly restore point.
$stamp = Get-Date -Format 'yyyy-MM-dd_HH'
$out   = Join-Path $dir "poker-club-$stamp.sql"

& $pgDump $dbUrl -f $out
if ($LASTEXITCODE -ne 0) { throw "pg_dump exited $LASTEXITCODE" }

# Prune only after a dump succeeds, so a failing backup can never eat the
# history it was supposed to be adding to.
Get-ChildItem $dir -Filter 'poker-club-*.sql' |
  Sort-Object Name -Descending |
  Select-Object -Skip $keep |
  Remove-Item -Force
