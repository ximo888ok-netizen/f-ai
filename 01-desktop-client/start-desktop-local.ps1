param([string]$ConfigPath = (Join-Path $PSScriptRoot 'desktop-config.json'))
$ErrorActionPreference = 'Stop'
if (Test-Path -LiteralPath $ConfigPath) {
  $config = Get-Content -LiteralPath $ConfigPath -Raw -Encoding UTF8 | ConvertFrom-Json
  if ($config.mode -eq 'remote') { throw 'Remote mode uses the WebView2 client. Use mode=local with this script.' }
  if ($config.apiBaseUrl) { $env:FAI_USER_API_URL = $config.apiBaseUrl }
  if ($config.adminApiBaseUrl) { $env:FAI_ADMIN_API_URL = $config.adminApiBaseUrl }
  if ($config.authMode) { $env:FAI_AUTH_MODE = $config.authMode }
}
if (!$env:FAI_DESKTOP_STATE_DIR) {
  $env:FAI_DESKTOP_STATE_DIR = Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'F-AI Studio/source-data'
}
if (!$env:FAI_LOCAL_STUDIO_PORT) { $env:FAI_LOCAL_STUDIO_PORT = '18261' }
if (!$env:FAI_DESKTOP_TRIAL) { $env:FAI_DESKTOP_TRIAL = '1' }
$env:FAI_SERVE_STUDIO = 'user'
if (!$env:VIDEO_FFMPEG_PATH -and !$env:VIDEO_FFPROBE_PATH) {
  $ffmpeg = Get-Command ffmpeg -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
  $ffprobe = Get-Command ffprobe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($ffmpeg -and $ffprobe) {
    $env:VIDEO_FFMPEG_PATH = $ffmpeg.Source
    $env:VIDEO_FFPROBE_PATH = $ffprobe.Source
  }
}
Push-Location (Join-Path $PSScriptRoot 'backend')
try {
  if (!(Test-Path -LiteralPath 'node_modules/@electric-sql/pglite/package.json')) {
    npm.cmd ci --include=dev --no-audit --no-fund
    if ($LASTEXITCODE) { throw 'Desktop dependency installation failed' }
  }
  node src/local-studio.js
  if ($LASTEXITCODE) { throw 'Local studio exited with an error' }
} finally { Pop-Location }
