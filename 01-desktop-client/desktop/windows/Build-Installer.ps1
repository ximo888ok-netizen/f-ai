#requires -Version 7.0
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$NodeDirectory,
    [Parameter(Mandatory)][string]$WebViewSdk,
    [Parameter(Mandatory)][string]$MediaDirectory,
    [Parameter(Mandatory)][uri]$MediaSource,
    [Parameter(Mandatory)][string]$MakeNsis,
    [Parameter(Mandatory)][string]$BuildDirectory,
    [Parameter(Mandatory)][string]$OutputFile,
    [string]$CloudWebUrl = 'http://8.163.120.167/studio'
)
$ErrorActionPreference = 'Stop'
$repo = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..\..')).Path
$backend = Join-Path $repo 'backend'
$revision = $null
$modified = $null
if (Get-Command git -ErrorAction SilentlyContinue) {
    $head = git -C $repo rev-parse --verify HEAD 2>$null
    if ($LASTEXITCODE -eq 0 -and $head -match '^[a-f0-9]{40}$') {
        $revision = $head
        $modified = [bool](git -C $repo status --porcelain -- .)
    }
}
$output = [IO.Path]::GetFullPath($OutputFile)
$build = [IO.Path]::GetFullPath($BuildDirectory)
$prefix = $repo.TrimEnd('\') + '\'
foreach ($path in @($output, $build)) {
    if ($path.Equals($repo, 'OrdinalIgnoreCase') -or $path.StartsWith($prefix, 'OrdinalIgnoreCase')) {
        throw 'Choose build and output paths outside the source checkout.'
    }
}
if ((Test-Path -LiteralPath $build) -or (Test-Path -LiteralPath $output)) {
    throw 'Choose a new build directory and output file.'
}
if ($MediaSource.Scheme -ne 'https') { throw 'Provide the HTTPS release URL of the matching LGPL FFmpeg build.' }

$payload = Join-Path $build 'payload'
$app = Join-Path $payload 'app'
$target = Join-Path $app 'backend'
$media = Join-Path $app 'media'
$licenses = Join-Path $payload 'licenses'
New-Item -ItemType Directory -Path $target,$media,$licenses,(Split-Path -Parent $output) -Force | Out-Null
Copy-Item -LiteralPath (Join-Path $backend 'package.json'),(Join-Path $backend 'package-lock.json') -Destination $target
foreach ($folder in @('src','migrations','integrations')) {
    $extension = if ($folder -eq 'src') { '*.js' } elseif ($folder -eq 'integrations') { '*.py' } else { '*.sql' }
    Get-ChildItem -LiteralPath (Join-Path $backend $folder) -Recurse -File -Filter $extension | ForEach-Object {
        $rel = [IO.Path]::GetRelativePath($backend,$_.FullName)
        $dest = Join-Path $target $rel
        New-Item -ItemType Directory -Path (Split-Path -Parent $dest) -Force | Out-Null
        Copy-Item -LiteralPath $_.FullName -Destination $dest
    }
}
$cfgExample = Join-Path $PSScriptRoot 'desktop-config.example.json'
if (Test-Path -LiteralPath $cfgExample) { Copy-Item -LiteralPath $cfgExample -Destination (Join-Path $payload 'desktop-config.example.json') }
if (![string]::IsNullOrWhiteSpace($CloudWebUrl)) {
    $cloudUri = [uri]$CloudWebUrl
    if ($cloudUri.Scheme -notin @('https','http')) { throw 'CloudWebUrl must be an http or https URL.' }
}

# The versioned help endpoint reads this guide from the source directory.
$help = New-Item -ItemType Directory -Force -Path (Join-Path $target 'src/help')
Copy-Item -LiteralPath (Join-Path $backend 'src/help/workbench-v1.md') -Destination $help.FullName
$extensionAssets = Join-Path $help.FullName 'browser-extension'
New-Item -ItemType Directory -Force -Path $extensionAssets | Out-Null
foreach ($name in @('manifest.json','popup.html')) {
    Copy-Item -LiteralPath (Join-Path $backend "src/help/browser-extension/$name") -Destination $extensionAssets
}
$templateDir = New-Item -ItemType Directory -Path (Join-Path $target 'src/document-templates')
foreach ($format in @('docx','xlsx','pptx')) {
    Copy-Item -LiteralPath (Join-Path $backend "src/document-templates/blank.$format") -Destination $templateDir.FullName
}

# Include only files served by the workbench.
$runtime = Join-Path $target 'media-runtime'
New-Item -ItemType Directory -Force (Join-Path $runtime 'aidge') | Out-Null
foreach ($file in @('prepare.mjs','Dockerfile','README.md','aidge/SKILL.md','aidge/run.py')) {
    Copy-Item -LiteralPath (Join-Path $backend "media-runtime/$file") -Destination (Join-Path $runtime $file)
}
$studio = '前端设计审查'
$root = Join-Path $app $studio
New-Item -ItemType Directory -Path (Join-Path $root 'assets') -Force | Out-Null
$files = & (Join-Path $NodeDirectory 'node.exe') --input-type=module -e "import { pathToFileURL } from 'node:url'; const {userWebPublicFiles} = await import(pathToFileURL(process.argv[1])); console.log(userWebPublicFiles.join('\n'))" (Join-Path $backend 'src/studio.js')
if ($LASTEXITCODE -or !$files) { throw 'Could not enumerate the public workbench files' }
foreach ($file in ($files | Sort-Object -Unique)) {
    $destination = Join-Path $root $file
    New-Item -ItemType Directory -Path (Split-Path -Parent $destination) -Force | Out-Null
    Copy-Item -LiteralPath (Join-Path (Join-Path $repo $studio) $file) -Destination $destination
}

# Compile the desktop workbench's layered styles in original cascade order.
$utf8 = [Text.UTF8Encoding]::new($false)
$workbenchHtml = Join-Path $root 'ai.html'
$markup = [IO.File]::ReadAllText($workbenchHtml)
$styleLink = '<link rel="stylesheet" href="/studio/studio-workbench-styles.css">'
if (!$markup.Contains($styleLink)) { throw 'The desktop stylesheet manifest link was not found' }
$directives = [IO.File]::ReadAllText((Join-Path $root 'studio-workbench-styles.css'))
$importPattern = '@import url\("/studio/([a-zA-Z0-9/_-]+\.css)"\) layer\(business\);'
$imported = [regex]::Matches($directives,$importPattern)
if (!$imported.Count -or ($directives -replace $importPattern,'').Trim()) {
    throw 'An unexpected stylesheet directive is present in the desktop workbench'
}
$parts = foreach ($entry in $imported) {
    $file = $entry.Groups[1].Value
    if ($files -notcontains $file) { throw "Desktop style $file is outside the workbench allowlist" }
    $css = [IO.File]::ReadAllText((Join-Path $root $file))
    if ($file -eq 'themes.css') {
        $palettes = [IO.File]::ReadAllText((Join-Path $root 'theme-palettes.css'))
        $css = $css.Replace('@import url("theme-palettes.css");',$palettes)
    }
    if ($css -match '@import\s|@charset\s') { throw "Unhandled at-rule in $file" }
    "/* $file */" + [Environment]::NewLine + $css
}
[IO.File]::WriteAllText((Join-Path $root 'desktop-styles.css'),"@layer business {`n" + ($parts -join "`n") + "`n}`n",$utf8)
$markup = $markup.Replace($styleLink,'<link rel="stylesheet" href="/studio/desktop-styles.css">')
[IO.File]::WriteAllText($workbenchHtml,$markup,$utf8)

Copy-Item -LiteralPath (Join-Path $NodeDirectory 'node.exe') -Destination $app
Copy-Item -LiteralPath (Join-Path $NodeDirectory 'LICENSE') -Destination (Join-Path $licenses 'Node.txt')
$node = Join-Path $app 'node.exe'
$npm = Join-Path $NodeDirectory 'node_modules/npm/bin/npm-cli.js'
Push-Location $target
try {
    & $node $npm ci --omit=dev --ignore-scripts --no-audit --no-fund
    if ($LASTEXITCODE) { throw 'npm ci failed' }
    & $node --input-type=module -e "await import('@napi-rs/canvas'); await import('@electric-sql/pglite');"
    if ($LASTEXITCODE) { throw 'A bundled runtime dependency failed to load' }
} finally { Pop-Location }

foreach ($file in @('ffmpeg.exe','ffprobe.exe')) {
    Copy-Item -LiteralPath (Join-Path $MediaDirectory "bin/$file") -Destination $media
}
Get-ChildItem -LiteralPath (Join-Path $MediaDirectory 'bin') -Filter '*.dll' -File | Copy-Item -Destination $media
$encoderHelp = & (Join-Path $media 'ffmpeg.exe') -hide_banner -encoders 2>&1 | Out-String
if ($LASTEXITCODE -or $encoderHelp -notmatch '\blibopenh264\b' -or $encoderHelp -match '\blibx264\b') {
    throw 'A Windows x64 LGPL FFmpeg build with libopenh264 is required.'
}
Copy-Item -LiteralPath (Join-Path $MediaDirectory 'LICENSE.txt') -Destination (Join-Path $licenses 'FFmpeg.txt')
@"
FFmpeg Windows binaries: $MediaSource
Build recipes and source references: https://github.com/BtbN/FFmpeg-Builds
FFmpeg LGPL information and source: https://ffmpeg.org/legal.html
OpenH264 source and license: https://github.com/cisco/openh264
"@ | Set-Content -LiteralPath (Join-Path $licenses 'Media-source.txt') -Encoding utf8

foreach ($file in @('Core','WinForms')) {
    Copy-Item -LiteralPath (Join-Path $WebViewSdk "lib/net462/Microsoft.Web.WebView2.$file.dll") -Destination $payload
}
Copy-Item -LiteralPath (Join-Path $WebViewSdk 'runtimes/win-x64/native/WebView2Loader.dll') -Destination $payload
Copy-Item -LiteralPath (Join-Path $WebViewSdk 'LICENSE.txt') -Destination (Join-Path $licenses 'WebView2.txt')
Copy-Item -LiteralPath (Join-Path $WebViewSdk 'NOTICE.txt') -Destination (Join-Path $licenses 'WebView2-notice.txt')
$csc = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
$version = (Get-Content -LiteralPath (Join-Path $backend 'package.json') -Raw | ConvertFrom-Json).version
if ($version -cnotmatch '^(0|[1-9][0-9]{0,3})\.(0|[1-9][0-9]{0,3})\.(0|[1-9][0-9]{0,3})$') {
    throw 'The Windows update channel requires a three-part package version.'
}
$versionSource = Join-Path $build 'DesktopReleaseVersion.cs'
@"
[assembly: System.Reflection.AssemblyVersion("$version.0")]
[assembly: System.Reflection.AssemblyFileVersion("$version.0")]
"@ | Set-Content -Encoding utf8 -LiteralPath $versionSource
$launcher = Join-Path $payload 'F-AI Studio.exe'
$appIcon = Join-Path $PSScriptRoot 'Studio.ico'
$references = @(
    '/reference:System.Windows.Forms.dll'
    '/reference:System.Drawing.dll'
    '/reference:System.Web.Extensions.dll'
    "/reference:$payload\Microsoft.Web.WebView2.Core.dll"
    "/reference:$payload\Microsoft.Web.WebView2.WinForms.dll"
)
$references += '/define:FAI_USER_DESKTOP'
$sources = @('Studio.cs','DesktopPreferences.cs','DesktopTaskFolders.cs','DesktopBrowserRelay.cs','DesktopStartup.cs',
    'DesktopPanelBrowser.cs','DesktopPanelProject.cs','DesktopPanelTerminal.cs','DesktopPseudoConsole.cs',
    'DesktopChrome.cs','DesktopTerminalToken.cs','DesktopUpdates.cs') | ForEach-Object { Join-Path $PSScriptRoot $_ }
& $csc /nologo /codepage:65001 /optimize+ /target:winexe /platform:x64 "/win32icon:$appIcon" "/out:$launcher" @references @sources $versionSource
if ($LASTEXITCODE) { throw 'Desktop launcher compilation failed' }
$updateHelper = Join-Path $build 'ApplyUpdate.exe'
& $csc /nologo /codepage:65001 /optimize+ /target:exe /platform:x64 "/out:$updateHelper" (Join-Path $PSScriptRoot 'ApplyUpdate.cs')
if ($LASTEXITCODE) { throw 'Update installer helper compilation failed' }

if ([Reflection.AssemblyName]::GetAssemblyName($launcher).Version.ToString(3) -ne $version) {
    throw 'The desktop executable and backend package must have matching release versions.'
}
[ordered]@{
    version = $version
    sourceCommit = $revision
    trackedSourceModified = $modified
    builtAtUtc = [DateTimeOffset]::UtcNow.ToString('o')
    nodeVersion = (& $node --version)
    ffmpegRelease = $MediaSource.AbsoluteUri
    defaultMode = 'device-trial'
    cloudWebUrl = if ([string]::IsNullOrWhiteSpace($CloudWebUrl)) { $null } else { $CloudWebUrl.Trim() }
} | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $payload 'build-info.json') -Encoding utf8

# Uninstall the exact packaged files and empty directories, preserving the local workspace.
$uninstall = Join-Path $build 'uninstall-files.nsh'
$commands = foreach ($entry in (Get-ChildItem -LiteralPath $payload -Force -Recurse | Sort-Object {$_.FullName.Length} -Descending)) {
    $name = [IO.Path]::GetRelativePath($payload,$entry.FullName).Replace('$','$$')
    $verb = if ($entry.PSIsContainer) {'RMDir'} else {'Delete'}
    $verb+' "$INSTDIR\'+$name+'"'
}
$commands | Set-Content -LiteralPath $uninstall -Encoding utf8
$definitions = @("/DVERSION=$version", "/DOUTPUT_FILE=$output", "/DPAYLOAD_DIR=$payload", "/DUNINSTALL_FILES=$uninstall", "/DAPP_ICON=$appIcon")
$payloadBytes = (Get-ChildItem -LiteralPath $payload -Recurse -File | Measure-Object -Property Length -Sum).Sum
$definitions += "/DUPDATE_HELPER=$updateHelper", "/DPAYLOAD_BYTES=$([long]$payloadBytes)"
& $MakeNsis /V3 /INPUTCHARSET UTF8 @definitions (Join-Path $PSScriptRoot 'Studio.nsi')
if ($LASTEXITCODE -or !(Test-Path -LiteralPath $output)) { throw 'Installer compilation failed' }
Get-Item -LiteralPath $output
$hash = Get-FileHash -LiteralPath $output -Algorithm SHA256
$hash.Hash.ToLowerInvariant() + '  ' + [IO.Path]::GetFileName($output) |
    Set-Content -LiteralPath ($output + '.sha256') -Encoding ascii
$hash
