# Offline by default. The opt-in check uses official clients. It never starts a model turn.
[CmdletBinding()]
param([switch]$CheckHost, [switch]$CheckModels)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'scripts/client-process.ps1')
$nodePath = Get-AgyNodePath
Push-Location -LiteralPath $PSScriptRoot
try {
    $runner = Join-Path $PSScriptRoot 'scripts/check-local.mjs'
    $results = Invoke-AgyHiddenClient -Application $nodePath -ArgumentVector @('--test-reporter=spec',$runner)
    $results -split '\r?\n'
    if ($CheckHost -or $CheckModels) {
        & (Join-Path $PSScriptRoot 'install.ps1') -VerifyOnly
        $client = Get-AgyCodexPath
        $mode = if ($CheckModels) { 'models' } else { 'local' }
        $hostCheck = Join-Path $PSScriptRoot 'scripts/check-host.mjs'
        $summary = Invoke-AgyHiddenClient -Application $nodePath -ArgumentVector @($hostCheck,$client,$mode)
        $summary -split '\r?\n'
    }
} finally {
    Pop-Location
}
