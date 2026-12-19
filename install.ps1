# Install only the local AGY plugin with the official Codex CLI. No sign-in or hook trust changes.
[CmdletBinding()]
param([switch]$VerifyOnly)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'scripts/client-process.ps1')
$nodePath = Get-AgyNodePath
$codexPath = Get-AgyCodexPath
$homeDir = [System.IO.Path]::GetFullPath($PSScriptRoot)
$target = 'antigravity@agy-local'
foreach ($program in @('node','codex','agy')) {
    if (-not (Get-Command -Name $program -ErrorAction SilentlyContinue)) {
        throw "Missing $program. Install the official client and open a new terminal."
    }
}
$nodeVersion = Invoke-AgyHiddenClient -Application $nodePath -ArgumentVector @('--version')
$nodeMajor = [int]($nodeVersion.TrimStart('v').Split('.')[0])
if ($nodeMajor -lt 22) { throw 'Node.js 22 or later is required.' }
$manifest = Join-Path $homeDir 'plugins/antigravity/plugin.json'
$version = (Get-Content -LiteralPath $manifest -Raw -Encoding utf8 | ConvertFrom-Json).version
if ($version -notmatch '^\d+\.\d+\.\d+$') { throw 'Expected a numeric local release version.' }
$launcher = Join-Path $homeDir 'plugins/antigravity/windows/AgyBackground.exe'
if (-not $VerifyOnly -and -not (Test-Path -LiteralPath $launcher -PathType Leaf)) {
    & (Join-Path $homeDir 'scripts/build-windows.ps1') | Out-Null
}
$catalog = Invoke-AgyHiddenClient -Application $codexPath -ArgumentVector @('plugin','marketplace','list','--json')
$found = @(($catalog | ConvertFrom-Json).marketplaces | Where-Object { $_.name -eq 'agy-local' })
if ($found.Count -gt 0) {
    $existingPath = [System.IO.Path]::GetFullPath(($found[0].root -replace '^\\\\\?\\',''))
    if ($existingPath -ne $homeDir) {
        throw "agy-local already refers to $existingPath. Use that checkout or remove its marketplace before moving it."
    }
} elseif ($VerifyOnly) { throw 'agy-local is not registered.' }

$codexRoot = if ($env:CODEX_HOME) { $env:CODEX_HOME } else { Join-Path ([Environment]::GetFolderPath('UserProfile')) '.codex' }
$installedPath = Join-Path $codexRoot "plugins/cache/agy-local/antigravity/$version"
$plugin = Join-Path $homeDir 'plugins/antigravity'
$sources = @(Get-ChildItem -LiteralPath $plugin -File -Recurse -Force)

function Test-AgyInstalledCopy {
    param([string]$Location)
    if (-not (Test-Path -LiteralPath $Location -PathType Container)) { return $false }
    $copies = @(Get-ChildItem -LiteralPath $Location -File -Recurse -Force)
    if ($sources.Count -ne $copies.Count) { return $false }
    foreach ($f in $sources) {
        $rel = $f.FullName.Substring($plugin.Length + 1)
        $copy = Join-Path $Location $rel
        if (-not (Test-Path -LiteralPath $copy -PathType Leaf) -or
            (Get-FileHash -LiteralPath $copy -Algorithm SHA256).Hash -ne (Get-FileHash -LiteralPath $f.FullName -Algorithm SHA256).Hash) {
            return $false
        }
    }
    return $true
}
function Test-AgyEnabledVersion {
    $entries = Invoke-AgyHiddenClient -Application $codexPath -ArgumentVector @('plugin','list','--marketplace','agy-local','--json')
    $status = @(($entries | ConvertFrom-Json).installed | Where-Object { $_.pluginId -eq $target -and $_.enabled -and $_.version -eq $version })
    return ($status.Count -eq 1)
}

if ($found.Count -eq 0) {
    $added = Invoke-AgyHiddenClient -Application $codexPath -ArgumentVector @('plugin','marketplace','add',$homeDir,'--json')
    if (($added | ConvertFrom-Json).marketplaceName -ne 'agy-local') { throw 'Unexpected marketplace name.' }
}
$ready = (Test-AgyInstalledCopy -Location $installedPath) -and (Test-AgyEnabledVersion)
if (-not $VerifyOnly -and -not $ready) {
    $installed = Invoke-AgyHiddenClient -Application $codexPath -ArgumentVector @('plugin','add',$target,'--json')
    $item = $installed | ConvertFrom-Json
    if ($item.pluginId -ne $target -or $item.version -ne $version) { throw 'Unexpected plugin version or ID.' }
    $installedPath = $item.installedPath
    $ready = (Test-AgyInstalledCopy -Location $installedPath) -and (Test-AgyEnabledVersion)
}
if (-not $ready) { throw 'The requested release is not enabled, or the installed files differ from this release.' }
Write-Output "All $($sources.Count) installed plugin files match SHA-256 hashes of the local source."
Write-Output "AntiGravity $version is installed and enabled. Open a new local Codex chat to use it."
Write-Output 'Optional: review the two plugin hooks in Settings > Hooks. Their trust settings have not been changed.'
