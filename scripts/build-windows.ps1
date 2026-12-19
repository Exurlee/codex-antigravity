# Build the Windows GUI-subsystem launcher using the .NET Framework compiler already in Windows.
# Rebuilding is optional. Runtime operation never invokes this compiler.
[CmdletBinding()]
param()
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$folder = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../plugins/antigravity/windows'))
$compiler = Join-Path $env:WINDIR 'Microsoft.NET/Framework64/v4.0.30319/csc.exe'
if (-not (Test-Path -LiteralPath $compiler -PathType Leaf)) {
    $compiler = Join-Path $env:WINDIR 'Microsoft.NET/Framework/v4.0.30319/csc.exe'
}
if (-not (Test-Path -LiteralPath $compiler -PathType Leaf)) { throw 'Missing the Windows .NET Framework compiler.' }
$build = Start-Process -FilePath $compiler -WorkingDirectory $folder -ArgumentList @('/nologo','/optimize+','/warnaserror+','/target:winexe','/platform:anycpu','/out:AgyBackground.exe','AgyBackground.cs') -WindowStyle Hidden -PassThru -Wait
if ($build.ExitCode -ne 0) { throw "AgyBackground compilation failed with code $($build.ExitCode)." }
Get-FileHash -LiteralPath (Join-Path $folder 'AgyBackground.exe') -Algorithm SHA256 | Select-Object -ExpandProperty Hash
