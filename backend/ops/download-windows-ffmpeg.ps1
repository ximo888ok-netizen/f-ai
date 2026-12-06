param([Parameter(Mandatory)][string] $Destination)

$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
$media = 'ffmpeg-n9.1-latest-win64-lgpl-shared-9.1'
$upstream = 'https://github.com/FFmpeg-Builds/FFmpeg-Builds/releases/download/latest'
$source = "$upstream/$media.zip"
$checksum = Join-Path $Destination 'ffmpeg-checksums.sha256'
$archive = Join-Path $Destination "$media.zip"
curl.exe --fail --location --silent --show-error --retry 3 --output $checksum "$upstream/checksums.sha256"
$entry = [regex]::Match((Get-Content -LiteralPath $checksum -Raw),
    '(?im)^([0-9a-f]{64})\s+\*?(?:\./)?' + [regex]::Escape("$media.zip") + '\r?$')
if (!$entry.Success) { throw "No upstream checksum for $media.zip" }
curl.exe --fail --location --silent --show-error --retry 3 --output $archive $source
if ((Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash -ne $entry.Groups[1].Value) {
    throw "Unexpected digest for $media.zip"
}
tar -xf $archive -C $Destination
Write-Host "FFmpeg archive SHA256 $($entry.Groups[1].Value)"
[PSCustomObject]@{ Directory = (Join-Path $Destination $media); Source = $source }
