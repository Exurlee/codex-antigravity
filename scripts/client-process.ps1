# Process creation for the Windows installer and verifier only. The plugin itself is started by Codex.
function Get-AgyNodePath {
    $node = Get-Command -Name node.exe -CommandType Application -ErrorAction Stop | Select-Object -First 1
    return $node.Source
}

function Get-AgyCodexPath {
    # A direct binary avoids the npm -> node -> CLI chain allocating another console.
    $entry = (Get-Command -Name codex -ErrorAction Stop).Source
    if ([System.IO.Path]::GetExtension($entry) -eq '.exe') { return $entry }
    $bin = Split-Path -Parent $entry
    $native = Get-Command -Name codex.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    $arch = if ($env:PROCESSOR_ARCHITECTURE -eq 'ARM64') { 'arm64' } else { 'x64' }
    $triple = if ($arch -eq 'arm64') { 'aarch64-pc-windows-msvc' } else { 'x86_64-pc-windows-msvc' }
    $pkg = "@openai/codex-win32-$arch"
    foreach ($vendor in @("node_modules/@openai/codex/node_modules/$pkg/vendor", "node_modules/$pkg/vendor", 'node_modules/@openai/codex/vendor')) {
        foreach ($folder in @('bin', 'codex')) {
            $file = Join-Path $bin "$vendor/$triple/$folder/codex.exe"
            if (Test-Path -LiteralPath $file -PathType Leaf) { return [IO.Path]::GetFullPath($file) }
        }
    }
    if ($native) { return $native.Source }
    throw 'Cannot locate a native Codex CLI executable for background use. Check the official Windows CLI installation.'
}

function Invoke-AgyHiddenClient {
    [CmdletBinding()]
    param([Parameter(Mandatory)][string]$Application, [string[]]$ArgumentVector = @())
    if (-not [IO.Path]::IsPathRooted($Application) -or [IO.Path]::GetFileName($Application) -notin @('node.exe','codex.exe')) {
        throw 'Only absolute Node.js and Codex CLI executable paths are supported.'
    }
    $start = [System.Diagnostics.ProcessStartInfo]::new()
    $start.FileName = $Application
    $start.WorkingDirectory = (Get-Location).Path
    $start.UseShellExecute = $false
    $start.CreateNoWindow = $true
    $start.WindowStyle = [System.Diagnostics.ProcessWindowStyle]::Hidden
    $start.RedirectStandardInput = $true
    $start.RedirectStandardOutput = $true
    $start.RedirectStandardError = $true
    $start.StandardOutputEncoding = [Text.Encoding]::UTF8
    $start.StandardErrorEncoding = [Text.Encoding]::UTF8
    if ($null -ne $start.PSObject.Properties['ArgumentList']) {
        foreach ($argument in $ArgumentVector) { $start.ArgumentList.Add($argument) }
    } else {
        # Windows PowerShell 5.1 lacks ArgumentList. Only fixed options and Windows paths are passed here.
        $encoded = foreach ($argument in $ArgumentVector) {
            if ($argument -match '["\r\n]') { throw 'Unexpected command-line character.' }
            '"' + ($argument -replace '(\\+)$', '$1$1') + '"'
        }
        $start.Arguments = $encoded -join ' '
    }
    $proc = [System.Diagnostics.Process]::new()
    try {
        $proc.StartInfo = $start
        if (-not $proc.Start()) { throw 'Cannot start background client.' }
        $stdout = $proc.StandardOutput.ReadToEndAsync()
        $stderr = $proc.StandardError.ReadToEndAsync()
        $proc.StandardInput.Close()
        $proc.WaitForExit()
        $text = $stdout.GetAwaiter().GetResult()
        $errors = $stderr.GetAwaiter().GetResult()
        if ($proc.ExitCode -ne 0) {
            $details = if ($errors.Trim()) { $errors.Trim() } else { $text.Trim() }
            if ($details.Length -gt 1000) { $details = $details.Substring($details.Length - 1000) }
            throw ("{0} returned {1}. {2}" -f [IO.Path]::GetFileName($Application), $proc.ExitCode, $details)
        }
        return $text.TrimEnd()
    } finally {
        $proc.Dispose()
    }
}
