#requires -Version 7.0
# This test owns the current user's install, shortcuts, registry entry and WebView2 profile.
# Run only on the fresh GitHub-hosted runner in desktop-release.yml.
$ErrorActionPreference = 'Stop'
if (!$IsWindows -or $env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_ENVIRONMENT -ne 'github-hosted') {
    throw 'The installer lifecycle requires a disposable GitHub-hosted Windows runner.'
}
$installer = Join-Path $env:RUNNER_TEMP 'installer/F-AI-Studio-Setup-x64.exe'
$reportFile = Join-Path $env:RUNNER_TEMP 'windows-native-lifecycle.json'
$install = Join-Path $env:LOCALAPPDATA 'Programs/F-AI Studio'
$state = Join-Path $env:LOCALAPPDATA 'F-AI Studio'
$launcher = [IO.Path]::GetFullPath((Join-Path $install 'F-AI Studio.exe'))
$registry = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\F-AI-Studio'
$shortcuts = foreach ($folder in 'Programs','DesktopDirectory') {
    Join-Path ([Environment]::GetFolderPath($folder)) 'F-AI Studio.lnk'
}
$origin = 'http://127.0.0.1:18261'
$script:isRemoteMode = $false
$script:remoteOrigin = $null
$timings = Join-Path $state 'desktop-startup.log'
$report = [ordered]@{
    sourceCommit = $env:GITHUB_SHA
    runnerImage = $env:ImageVersion
    runnerOS = [Environment]::OSVersion.VersionString
    phases = [ordered]@{ preflight = 'pending'; install = 'pending'; firstLaunch = 'pending'; persistence = 'pending'; uninstall = 'pending' }
}

function Wait-For($description, [scriptblock]$condition) {
    $limit = [Diagnostics.Stopwatch]::StartNew()
    do {
        if (& $condition) { return }
        Start-Sleep -Milliseconds 400
    } while ($limit.Elapsed.TotalSeconds -lt 90)
    throw "Timed out waiting for $description"
}
function Has-Listener {
    [bool]([Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners() |
        Where-Object Port -eq 18261)
}
function Invoke-Silent($binary, $arguments) {
    $process = Start-Process -FilePath $binary -ArgumentList $arguments -PassThru -WindowStyle Hidden
    try {
        if (!$process.WaitForExit(180000) -or $process.ExitCode -ne 0) { throw 'Silent installer or uninstaller failed.' }
    } finally { $process.Dispose() }
}
function Get-WebViewVersion {
    $key = 'Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}'
    foreach ($root in 'HKLM:\SOFTWARE\WOW6432Node','HKCU:\SOFTWARE') {
        $value = Get-ItemPropertyValue -LiteralPath "$root\$key" -Name pv -ErrorAction SilentlyContinue
        if ($value -and [version]$value -gt [version]'0.0.0.0') { return $value }
    }
}
function Open-Studio($launchNumber) {
    # Inherit only the Windows environment required by the native app. Never pass service credentials.
    $start = [Diagnostics.ProcessStartInfo]::new($launcher)
    $start.UseShellExecute = $false
    $start.WorkingDirectory = $install
    $start.Environment.Clear()
    foreach ($name in 'SystemRoot','WINDIR','SystemDrive','ProgramFiles','ProgramFiles(x86)','ProgramData','CommonProgramFiles',
        'ComSpec','PATH','PATHEXT','TEMP','TMP','USERPROFILE','USERNAME','USERDOMAIN','LOCALAPPDATA','APPDATA','COMPUTERNAME') {
        $value = [Environment]::GetEnvironmentVariable($name)
        if ($value) { $start.Environment[$name] = $value }
    }
    $start.Environment['FAI_DESKTOP_MEASURE'] = '1'
    $script:studio = [Diagnostics.Process]::Start($start)
    Wait-For "WebView2 page-ready message on launch $launchNumber" {
        if ($studio.HasExited) { throw 'The native application exited before rendering the page.' }
        (Test-Path -LiteralPath $timings) -and @(Select-String -LiteralPath $timings -Pattern '^view-ready=\d+$').Count -eq $launchNumber
    }
    $phases = @(Get-Content -LiteralPath $timings)
    $expectedMilestones = if ($script:isRemoteMode) { @('webview-ready','navigate','view-ready') } else { @('backend-ready','webview-ready','navigate','view-ready') }
    foreach ($milestone in $expectedMilestones) {
        if (@($phases -match "^$milestone=\d+$").Count -ne $launchNumber) { throw "Missing native timing: $milestone" }
    }
    if ($script:isRemoteMode) {
        if (Has-Listener) { throw 'Remote desktop mode unexpectedly started a local 18261 listener.' }
        if ((Invoke-RestMethod "$($script:remoteOrigin)/health").status -ne 'ok' -or (Invoke-RestMethod "$($script:remoteOrigin)/ready").status -ne 'ready') {
            throw 'The remote cloud backend failed its liveness or database readiness check.'
        }
    } else {
        $listener = @(Get-NetTCPConnection -LocalPort 18261 -State Listen)
        if ($listener.Count -ne 1 -or $listener[0].LocalAddress -ne '127.0.0.1') { throw 'Unexpected studio listener.' }
        $node = Get-CimInstance Win32_Process -Filter "ProcessId=$($listener[0].OwningProcess)"
        if ($node.ParentProcessId -ne $studio.Id -or $node.ExecutablePath -ne [IO.Path]::GetFullPath((Join-Path $install 'app/node.exe'))) {
            throw 'The HTTP listener is not the installed native launcher child.'
        }
        if ((Invoke-RestMethod "$origin/health").status -ne 'ok' -or (Invoke-RestMethod "$origin/ready").status -ne 'ready') {
            throw 'The native backend failed its liveness or database readiness check.'
        }
    }
}
function Close-Studio {
    $studio.Refresh()
    if (!$studio.CloseMainWindow() -or !$studio.WaitForExit(30000) -or $studio.ExitCode -ne 0) {
        throw 'The test window failed to close normally.'
    }
    $studio.Dispose()
    $script:studio = $null
    if (!$script:isRemoteMode) {
        Wait-For 'the native backend to relinquish its port' { !(Has-Listener) }
    }
}
function Open-TrialSession {
    $headers = @{'x-fai-studio-session' = 'cookie'}
    $body = @{identifier = '本机测试账号'; password = '1'} | ConvertTo-Json
    $session = Invoke-RestMethod "$origin/v1/auth/desktop-trial" -Method Post -Headers $headers -SessionVariable webSession -ContentType 'application/json' -Body $body
    $headers['x-fai-studio-account'] = $session.account.id
    $headers['x-workspace-id'] = $session.workspaces[0].id
    return @{Headers = $headers; WebSession = $webSession}
}
function Get-DatabaseFingerprint {
    $database = Join-Path $state 'data/database'
    $files = @(Get-ChildItem -LiteralPath $database -Recurse -File -Force | Sort-Object FullName)
    if (!$files.Count) { throw 'Persistent database is empty.' }
    $hashes = foreach ($file in $files) {
        [IO.Path]::GetRelativePath($database, $file.FullName) + ' ' + (Get-FileHash -LiteralPath $file.FullName).Hash
    }
    $bytes = [Text.Encoding]::UTF8.GetBytes(($hashes -join '|'))
    [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($bytes))
}

$phase = 'preflight'
try {
    foreach ($path in @($install, $state, $registry) + $shortcuts) {
        if (Test-Path -LiteralPath $path) { throw 'The runner already has Studio installation or user state.' }
    }
    if (Has-Listener) { throw 'The desktop port is in use.' }
    $expected = (Get-Content -LiteralPath ($installer + '.sha256') -Raw).Trim()
    $report.installerSha256 = (Get-FileHash -LiteralPath $installer).Hash.ToLowerInvariant()
    if ($expected -cne ($report.installerSha256 + '  ' + [IO.Path]::GetFileName($installer))) { throw 'Installer checksum mismatch.' }
    if (!(Get-WebViewVersion)) {
        $bootstrap = Join-Path $env:RUNNER_TEMP 'MicrosoftEdgeWebView2Setup.exe'
        Invoke-WebRequest 'https://go.microsoft.com/fwlink/p/?LinkId=2124703' -OutFile $bootstrap
        $signature = Get-AuthenticodeSignature -LiteralPath $bootstrap
        if ($signature.Status -ne 'Valid' -or $signature.SignerCertificate.Subject -notmatch '(?:^|, )O=Microsoft Corporation(?:,|$)') {
            throw 'Cannot verify the Microsoft signature on the WebView2 bootstrapper.'
        }
        Invoke-Silent $bootstrap @('/silent','/install')
    }
    $report.webViewVersion = Get-WebViewVersion
    if (!$report.webViewVersion) { throw 'WebView2 Runtime is unavailable.' }
    $report.phases[$phase] = 'passed'

    $phase = 'install'
    Invoke-Silent $installer '/S'
    $manifest = Get-Content -LiteralPath (Join-Path $install 'build-info.json') -Raw | ConvertFrom-Json
    if ($manifest.sourceCommit -ne $env:GITHUB_SHA -or $manifest.trackedSourceModified -ne $false) { throw 'Installed source provenance mismatch.' }
    $info = Get-ItemProperty -LiteralPath $registry
    if ($info.InstallLocation -ne [IO.Path]::GetFullPath($install) -or $info.DisplayVersion -ne ($manifest.version + '测试')) { throw 'Invalid uninstall registration.' }
    $shell = New-Object -ComObject WScript.Shell
    foreach ($path in $shortcuts) {
        if (!(Test-Path -LiteralPath $path) -or $shell.CreateShortcut($path).TargetPath -ne $launcher) { throw 'Invalid Studio shortcut.' }
    }
    $desktopConfigPath = Join-Path $install 'desktop-config.json'
    if (Test-Path -LiteralPath $desktopConfigPath) {
        $desktopCfg = Get-Content -LiteralPath $desktopConfigPath -Raw | ConvertFrom-Json
        if ($desktopCfg.mode -eq 'remote' -and ![string]::IsNullOrWhiteSpace($desktopCfg.webUrl)) {
            $script:isRemoteMode = $true
            $script:remoteOrigin = ([uri]$desktopCfg.webUrl).GetLeftPart('Authority')
            $report.mode = 'remote'
            $report.cloudWebUrl = $desktopCfg.webUrl
            if ($manifest.cloudWebUrl -ne $desktopCfg.webUrl) { throw 'Installed build-info cloudWebUrl mismatch.' }
        }
    }
    if (!$script:isRemoteMode) { $report.mode = 'local' }
    $report.phases[$phase] = 'passed'

    $phase = 'firstLaunch'
    Open-Studio 1
    if (!$script:isRemoteMode) {
        $auth = Open-TrialSession
        $projectName = 'Windows acceptance ' + [Guid]::NewGuid()
        $project = Invoke-RestMethod "$origin/v1/projects" @auth -Method Post -ContentType 'application/json' -Body (@{name=$projectName} | ConvertTo-Json)
        if (!$project.id -or $project.name -ne $projectName) { throw 'First-launch project creation failed.' }
    }
    Close-Studio
    $report.phases[$phase] = 'passed'

    $phase = 'persistence'
    Open-Studio 2
    if (!$script:isRemoteMode) {
        $reopened = Open-TrialSession
        $saved = Invoke-RestMethod "$origin/v1/projects/$($project.id)" @reopened
        if ($auth.Headers['x-workspace-id'] -ne $reopened.Headers['x-workspace-id'] -or $saved.name -ne $projectName -or $saved.id -ne $project.id) { throw 'Reopening the native workspace lost the project.' }
    }
    Close-Studio
    $before = if ($script:isRemoteMode) { $null } else { Get-DatabaseFingerprint }
    $report.phases[$phase] = 'passed'

    $phase = 'uninstall'
    Invoke-Silent (Join-Path $install 'Uninstall.exe') '/S'
    Wait-For 'uninstall to remove program files, shortcuts and registration' {
        @(@($install, $registry) + $shortcuts | Where-Object { Test-Path -LiteralPath $_ }).Count -eq 0
    }
    if ($script:isRemoteMode) {
        if (!(Test-Path -LiteralPath (Join-Path $state 'browser/EBWebView'))) {
            throw 'Uninstall removed the retained WebView2 profile.'
        }
    } else {
        if ((Get-DatabaseFingerprint) -ne $before -or !(Test-Path -LiteralPath (Join-Path $state 'browser/EBWebView'))) {
            throw 'Uninstall changed the retained database or removed the WebView2 profile.'
        }
    }
    $report.phases[$phase] = 'passed'
} catch {
    $report.phases[$phase] = 'failed'
    throw
} finally {
    $report | ConvertTo-Json | Set-Content -LiteralPath $reportFile
    if ($studio -and !$studio.HasExited) {
        $null = $studio.CloseMainWindow()
        $null = $studio.WaitForExit(30000)
    }
}
