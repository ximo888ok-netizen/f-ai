param([switch]$CheckOnly, [switch]$Studio, [switch]$OwnerHome)

$ErrorActionPreference = 'Stop'
$stateDir = Join-Path $env:LOCALAPPDATA 'F-AI Studio'
$pin = Join-Path $stateDir 'internal-ssh-known-hosts'
$credentialFile = Join-Path $PSScriptRoot 'F-AI超级管理员凭据.clixml'
$ssh = Join-Path $env:WINDIR 'System32\OpenSSH\ssh.exe'
$forward = '127.0.0.1:19881:127.0.0.1:19881'
$server = 'root@8.163.120.167'
if ($Studio -and $OwnerHome) { throw '请分别启动官网或桌面软件入口。' }

function Test-InternalTunnel {
    $listener = @(Get-NetTCPConnection -LocalPort 19881 -State Listen -ErrorAction SilentlyContinue)
    if ($listener.Count -eq 0) { return $false }
    if ($listener.Count -ne 1 -or $listener[0].LocalAddress -ne '127.0.0.1') {
        throw '内测端口被其他监听程序占用。'
    }
    $owner = Get-CimInstance Win32_Process -Filter ('ProcessId = ' + $listener[0].OwningProcess)
    if ($owner.ExecutablePath -ne $ssh -or !$owner.CommandLine.Contains($forward) -or
        !$owner.CommandLine.Contains($server) -or !$owner.CommandLine.Contains('StrictHostKeyChecking=yes')) {
        throw '内测端口的进程或转发目标不匹配。'
    }
    $request = [Net.WebRequest]::Create('http://127.0.0.1:19881/ready')
    $request.Proxy = $null
    $request.Timeout = 3000
    $request.AllowAutoRedirect = $false
    try {
        $response = $request.GetResponse()
        try {
            $reader = New-Object IO.StreamReader($response.GetResponseStream())
            try { return (($reader.ReadToEnd() | ConvertFrom-Json).status -eq 'ready') }
            finally { $reader.Dispose() }
        } finally { $response.Dispose() }
    } catch [Net.WebException] { return $false }
}

if ((Get-FileHash -Algorithm SHA256 -LiteralPath $pin).Hash -ne '94C0CFF4008FC88FE9EAB87D714BAADD03258B98D7DD4C9B206224C8916C34C8') {
    throw '保存的 SSH 服务器指纹文件与本次验收不一致。'
}
if (!$OwnerHome) {
    $config = Get-Content -LiteralPath (Join-Path $stateDir 'desktop-config.json') -Raw -Encoding UTF8 | ConvertFrom-Json
    if ($config.mode -ne 'remote' -or $config.webUrl -ne 'http://127.0.0.1:19881/studio') {
        throw '当前 Windows 用户的桌面客户端连接地址已变更。'
    }
}
$ready = Test-InternalTunnel
if (!$ready -and !$CheckOnly) {
    Write-Host '请在 SSH 窗口完成服务器身份验证，并在内测期间保持该窗口开启。'
    $arguments = @('-N','-L',$forward,'-o','ExitOnForwardFailure=yes','-o','StrictHostKeyChecking=yes',
        '-o','UserKnownHostsFile=internal-ssh-known-hosts','-o','ConnectTimeout=15',
        '-o','ServerAliveInterval=30','-o','ServerAliveCountMax=3',$server)
    $connection = Start-Process -FilePath $ssh -ArgumentList $arguments -WorkingDirectory $stateDir -WindowStyle Normal -PassThru
    $deadline = (Get-Date).AddMinutes(2)
    do {
        Start-Sleep -Milliseconds 800
        $ready = Test-InternalTunnel
    } while (!$ready -and !$connection.HasExited -and (Get-Date) -lt $deadline)
}
if (!$ready) { throw '内测隧道未就绪。运行本工具时去掉 -CheckOnly 可以重新连接。' }
if ($OwnerHome) {
    $launcher = Join-Path $env:WINDIR 'py.exe'
    $browserScript = Join-Path $PSScriptRoot 'owner_home.py'
    if (!(Test-Path -LiteralPath $browserScript -PathType Leaf) -or !(Test-Path -LiteralPath $launcher -PathType Leaf)) { throw '缺少官网专用窗口或 Python 运行环境。' }
    if ($CheckOnly) {
        & $launcher -3 -I -B -c 'import playwright, psutil'
        if ($LASTEXITCODE -ne 0) { throw '官网专用浏览器的运行环境不可用。' }
        $ownerCredential = Import-Clixml -LiteralPath $credentialFile
        if ($ownerCredential.UserName -cne '10086' -or $ownerCredential.Password.Length -lt 40) { throw '当前 Windows 用户无法使用官网管理员凭据。' }
        Write-Output '已核验官网专用入口、管理员凭据与 SSH 通道。'
        return
    }
    Write-Host '在打开的官网首页点「登录」，账号和密码均输入 10086，并填写当前图形验证码。'
    & $launcher -3 -I -B $browserScript --credential-file $credentialFile
    if ($LASTEXITCODE -ne 0) { throw '官网专用窗口未能完成运行，请查看上方的提示。' }
    return
}
if ($Studio) {
    $studioDir = Join-Path $env:LOCALAPPDATA 'Programs\F-AI Studio'
    $studioExe = Join-Path $studioDir 'F-AI Studio.exe'
    $studioBuild = Get-Content -LiteralPath (Join-Path $studioDir 'build-info.json') -Encoding UTF8 -Raw | ConvertFrom-Json
    if (!$studioBuild.cloudWebUrl -or !(Test-Path -LiteralPath $studioExe)) {
        throw '当前安装目录缺少支持云端登录的正式客户端。'
    }
    if ($env:FAI_DESKTOP_FORCE_LOCAL -eq '1') { throw '当前进程已显式启用独立本地模式。请从普通桌面运行此工具。' }
}
$credential = Import-Clixml -LiteralPath $credentialFile
if (!($credential -is [PSCredential]) -or $credential.Password.Length -lt 40) {
    throw '无法使用当前 Windows 用户打开超级管理员凭据。'
}
if ($CheckOnly) {
    Write-Output 'SSH 隧道、工作台地址与 Windows 加密凭据均已核验。'
    return
}
Set-Clipboard -Value ($credential.GetNetworkCredential().Password)
Write-Host ('超级管理员账号为 ' + $credential.UserName + '。新口令已复制，登录后可清空剪贴板。')
if ($Studio) {
    $separateModes = [Version]$studioBuild.version -ge [Version]'0.3.7'
    $existing = Get-CimInstance Win32_Process -Filter "Name = 'F-AI Studio.exe'" | Where-Object {
        $_.ExecutablePath -eq $studioExe -and (!$separateModes -or $_.CommandLine -match '(?:^|\s)--cloud(?:\s|$)')
    } | Select-Object -First 1
    if ($existing) {
        $shell = New-Object -ComObject WScript.Shell
        $null = $shell.AppActivate($existing.ProcessId)
    } elseif ($separateModes) {
        Start-Process -FilePath $studioExe -ArgumentList '--cloud' -WorkingDirectory $studioDir -WindowStyle Normal
    } else {
        Start-Process -FilePath $studioExe -WorkingDirectory $studioDir -WindowStyle Normal
    }
    return
}
Start-Process 'http://127.0.0.1:19881/admin'
