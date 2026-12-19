#Requires -Version 5.0
<#
  DevAtlas companion AI CLI installer (Windows)

  Installs Claude Code (cc), Antigravity CLI (agy) and OpenAI Codex CLI (codex)
  in one go, or any subset passed via -Clis.

  Examples:
    powershell -NoProfile -ExecutionPolicy Bypass -File install-clis.ps1
    powershell -NoProfile -ExecutionPolicy Bypass -File install-clis.ps1 -Clis "claude,codex" -NoPause
#>
[CmdletBinding()]
param(
  [string]$Clis = 'claude,agy,codex',
  [switch]$NoPause
)

$ErrorActionPreference = 'Continue'

try {
  $OutputEncoding = [System.Text.Encoding]::UTF8
  [Console]::OutputEncoding = [System.Text.Encoding]::UTF8
} catch {
  # Older hosts may not expose these knobs; not fatal.
}

$ValidClis = @('claude', 'agy', 'codex')

function Write-Banner {
  Write-Host ''
  Write-Host '  ============================================================' -ForegroundColor Cyan
  Write-Host '   DevAtlas  -  Companion AI CLI Installer' -ForegroundColor Cyan
  Write-Host '  ============================================================' -ForegroundColor Cyan
  Write-Host '   Claude Code (cc)  /  Antigravity (agy)  /  Codex' -ForegroundColor DarkGray
  Write-Host ''
}

function Test-NpmAvailable {
  $cmd = Get-Command npm -ErrorAction SilentlyContinue
  return [bool]$cmd
}

function Write-NpmMissingHint {
  Write-Host '  [!] npm was not found on this machine.' -ForegroundColor Yellow
  Write-Host '      Claude Code and Codex are installed through Node.js / npm.' -ForegroundColor Yellow
  Write-Host '      Install Node.js LTS from:  https://nodejs.org' -ForegroundColor Yellow
  Write-Host '      Or run:                    winget install OpenJS.NodeJS.LTS' -ForegroundColor Yellow
  Write-Host '      Then re-run this installer, or install later inside DevAtlas.' -ForegroundColor Yellow
  Write-Host ''
}

function Invoke-CliInstall {
  param([string]$Id)

  switch ($Id) {
    'claude' {
      Write-Host '  -> Installing Claude Code  (npm i -g @anthropic-ai/claude-code)' -ForegroundColor Cyan
      & npm install -g '@anthropic-ai/claude-code'
      return ($LASTEXITCODE -eq 0)
    }
    'agy' {
      Write-Host '  -> Installing Antigravity CLI  (irm https://antigravity.google/cli/install.ps1 | iex)' -ForegroundColor Cyan
      # Run the official installer in a child PowerShell so a failure cannot abort this script.
      & powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "irm https://antigravity.google/cli/install.ps1 | iex"
      return ($LASTEXITCODE -eq 0)
    }
    'codex' {
      Write-Host '  -> Installing OpenAI Codex CLI  (npm i -g @openai/codex)' -ForegroundColor Cyan
      & npm install -g '@openai/codex'
      return ($LASTEXITCODE -eq 0)
    }
    default {
      return $false
    }
  }
}

# -------- resolve requested CLIs --------
$requested = @()
if ($Clis) {
  $requested = $Clis.Split(',') |
    ForEach-Object { $_.Trim().ToLowerInvariant() } |
    Where-Object { $_ -ne '' }
}

$targets = @()
foreach ($item in $requested) {
  if (($ValidClis -contains $item) -and ($targets -notcontains $item)) {
    $targets += $item
  }
}

Write-Banner

if ($targets.Count -eq 0) {
  Write-Host '  No valid CLI was selected (expected: claude, agy, codex).' -ForegroundColor Yellow
  if (-not $NoPause) {
    try { Read-Host 'Press Enter to close...' | Out-Null } catch {}
  }
  exit 1
}

Write-Host ('  CLIs to install: ' + ($targets -join ', ')) -ForegroundColor White
Write-Host ''

# -------- install sequentially --------
$npmReady = Test-NpmAvailable
$results = [ordered]@{}

foreach ($id in $targets) {
  if ((($id -eq 'claude') -or ($id -eq 'codex')) -and (-not $npmReady)) {
    Write-NpmMissingHint
    $results[$id] = 'SKIPPED (npm missing)'
    continue
  }

  $ok = $false
  try {
    $ok = Invoke-CliInstall -Id $id
  } catch {
    Write-Host ('  [x] ' + $id + ' failed: ' + $_.Exception.Message) -ForegroundColor Red
    $ok = $false
  }

  if ($ok) {
    $results[$id] = 'OK'
    Write-Host ('  [OK] ' + $id + ' installed successfully.') -ForegroundColor Green
  } else {
    $results[$id] = 'FAILED'
    Write-Host ('  [x] ' + $id + ' failed.') -ForegroundColor Red
  }
  Write-Host ''
}

# -------- summary --------
Write-Host '  --------------------------- Summary ---------------------------' -ForegroundColor Cyan
foreach ($id in $targets) {
  $status = [string]$results[$id]
  if ($status -eq 'OK') {
    $color = 'Green'
  } else {
    $color = 'Red'
  }
  Write-Host ('   {0,-9} {1}' -f $id, $status) -ForegroundColor $color
}
Write-Host '  ---------------------------------------------------------------' -ForegroundColor Cyan
Write-Host ''
Write-Host '  Tip: open any DevAtlas terminal and run claude / agy / codex to sign in.' -ForegroundColor DarkGray

$failed = 0
foreach ($id in $targets) {
  if ([string]$results[$id] -ne 'OK') {
    $failed += 1
  }
}

if (-not $NoPause) {
  Write-Host ''
  try { Read-Host 'Press Enter to close...' | Out-Null } catch {}
}

if ($failed -gt 0) {
  exit 1
}
exit 0
