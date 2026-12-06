param([string]$ConfigPath = (Join-Path $PSScriptRoot 'desktop-config.json'))
$ErrorActionPreference = 'Stop'
if (Test-Path -LiteralPath $ConfigPath) {
  $env:FAI_DESKTOP_CONFIG = (Resolve-Path -LiteralPath $ConfigPath).Path
}
Push-Location (Join-Path $PSScriptRoot 'backend')
try {
  if (!(Test-Path -LiteralPath 'node_modules')) { npm ci --omit=dev --no-audit --no-fund }
  node src/local-studio.js
} finally { Pop-Location }
