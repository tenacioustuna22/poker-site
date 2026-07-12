# Snapshots the economy into C:\poker-audit every 30 minutes (Task Scheduler).
# Read-only against the live database; see docs/AUDIT.md.
$dir = 'C:\poker-audit'
New-Item -ItemType Directory -Force $dir | Out-Null
Set-Location C:\poker\backend
& "C:\Program Files\nodejs\node.exe" scripts\audit-export.mjs *>> "$dir\audit.log"
