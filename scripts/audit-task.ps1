# Snapshots the economy into C:\poker-audit every 30 minutes (Task Scheduler).
# Read-only against the live database except for the halt flag. See docs/AUDIT.md.
$ErrorActionPreference = 'Continue'

$dir = 'C:\poker-audit'
$log = Join-Path $dir 'audit.log'
New-Item -ItemType Directory -Force $dir | Out-Null

Set-Location C:\poker\backend
& "C:\Program Files\nodejs\node.exe" scripts\audit-export.mjs 2>&1 |
  Out-File -FilePath $log -Append -Encoding utf8

# The exit code has to reach Task Scheduler, or its "Last Result" is a lie: a
# crashed audit would report success, and the one signal that the books are
# still being watched would be the one that goes quiet without saying so.
# A non-zero code is also how a real mismatch announces itself — the club is
# already halted by then, and this makes the failure visible in the task list.
if ($LASTEXITCODE -ne 0) {
  throw "audit-export exited $LASTEXITCODE - see $log"
}
