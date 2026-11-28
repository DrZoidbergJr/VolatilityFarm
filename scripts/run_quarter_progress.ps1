# Daily job: refresh reports/quarter_progress.csv from Massive and publish it.
# Registered as the Windows scheduled task "VolatilityFarm Quarter Progress" (weekdays 23:30 local, after the US close).
# Works in its own clone (%LOCALAPPDATA%\VolatilityFarm\repo), reset to origin/main on every run, so it never touches
# the working copy or pushes anything but its own commit. Log: %LOCALAPPDATA%\VolatilityFarm\quarter_progress.log
$ErrorActionPreference = 'Continue'
$home_ = Join-Path $env:LOCALAPPDATA 'VolatilityFarm'
$work = Join-Path $home_ 'repo'
$log = Join-Path $home_ 'quarter_progress.log'
$file = 'reports/quarter_progress.csv'
$python = "$env:LOCALAPPDATA\Python\pythoncore-3.14-64\python.exe"
if (-not (Test-Path $python)) { $python = 'python' }
New-Item -ItemType Directory -Force $home_ | Out-Null

function Log($msg) { Add-Content -Path $log -Value ("{0:yyyy-MM-dd HH:mm:ss}  {1}" -f (Get-Date), $msg) -Encoding utf8 }
function Fail($msg) { Log ("ERROR: " + $msg); exit 1 }

if (-not (Test-Path (Join-Path $work '.git'))) {
    $origin = git -C (Split-Path -Parent $PSScriptRoot) remote get-url origin
    git clone --quiet $origin $work 2>&1 | Out-Null
    if ($LASTEXITCODE -ne 0) { Fail "clone of $origin failed" }
}
Set-Location $work
git fetch --quiet origin 2>&1 | Out-Null
git reset --quiet --hard origin/main 2>&1 | Out-Null
if ($LASTEXITCODE -ne 0) { Fail 'could not sync with origin/main' }

$out = & $python scripts/update_quarter_progress.py 2>&1 | Out-String
if ($LASTEXITCODE -ne 0) { Fail "update script failed: $out" }
Log ($out.Trim())

git add -- $file
git diff --cached --quiet -- $file
if ($LASTEXITCODE -eq 0) { Log 'no change'; exit 0 }
git commit --quiet -m ("Quarter progress update {0:yyyy-MM-dd}" -f (Get-Date)) -- $file 2>&1 | Out-Null
if ($LASTEXITCODE -ne 0) { Fail 'commit failed' }

for ($i = 1; $i -le 3; $i++) {
    git push --quiet origin HEAD:main 2>&1 | Out-Null
    if ($LASTEXITCODE -eq 0) { Log 'pushed'; exit 0 }
    git pull --quiet --rebase origin main 2>&1 | Out-Null
}
Fail 'push failed after 3 attempts'
