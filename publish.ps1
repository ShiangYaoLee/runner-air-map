# Copy the public site files from ..\runner-air-map into this folder, then commit and push to GitHub Pages.
# Only the files the web page needs are published (no build scripts, notes, keys or raw data).
# Usage (PowerShell, in this folder):  .\publish.ps1            -> copy + commit + push
#                                      .\publish.ps1 -NoPush    -> copy + commit only
param([switch]$NoPush)
$ErrorActionPreference = 'Stop'
$src = Join-Path (Split-Path $PSScriptRoot -Parent) 'runner-air-map'
$dst = $PSScriptRoot

foreach ($f in 'index.html', 'i18n.js', 'planner.js', 'run.js', 'run.css') { Copy-Item (Join-Path $src $f) (Join-Path $dst $f) -Force }
foreach ($d in 'data', 'assets') {           # data files and images (logos)
  if (Test-Path (Join-Path $dst $d)) { Remove-Item (Join-Path $dst $d) -Recurse -Force }
  if (Test-Path (Join-Path $src $d)) { Copy-Item (Join-Path $src $d) (Join-Path $dst $d) -Recurse -Force }
}
if (-not (Test-Path (Join-Path $dst '.nojekyll'))) { New-Item -ItemType File (Join-Path $dst '.nojekyll') | Out-Null }

Push-Location $dst
try {
  git add -A
  git diff --cached --quiet
  if ($LASTEXITCODE -eq 0) { Write-Output 'No changes to publish.'; return }
  git commit -m ("Update site " + (Get-Date -Format 'yyyy-MM-dd HH:mm'))
  if (-not $NoPush) { git push }
} finally { Pop-Location }
