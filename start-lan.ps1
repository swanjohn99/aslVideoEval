param(
    [string]$PythonExecutable,
    [int]$Port = 8000,
    [string]$DataDirectory,
    [switch]$NoDemos
)
$ErrorActionPreference = 'Stop'
$taskRoot = $PSScriptRoot
if (-not $PythonExecutable) { $PythonExecutable = (Get-Command python -ErrorAction Stop).Source }
$administrator = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $administrator) {
    # This is the teacher's interactive server console: it must stay visible.
    $scriptArgument = '"' + $PSCommandPath + '"'
    $elevatedArguments = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $scriptArgument,
        '-PythonExecutable', ('"' + $PythonExecutable + '"'), '-Port', $Port)
    if ($DataDirectory) { $elevatedArguments += @('-DataDirectory', ('"' + $DataDirectory + '"')) }
    if ($NoDemos) { $elevatedArguments += '-NoDemos' }
    $elevated = Start-Process powershell.exe -Verb RunAs -ArgumentList $elevatedArguments -Wait -PassThru
    exit $elevated.ExitCode
}
$launcherExitCode = 1
try {
    Set-Location -LiteralPath $taskRoot
    $launcherArguments = @((Join-Path $taskRoot 'scripts/lan_launcher.py'), '--port', $Port)
    if ($DataDirectory) { $launcherArguments += @('--data', $DataDirectory) }
    if ($NoDemos) { $launcherArguments += '--no-demos' }
    & $PythonExecutable @launcherArguments
    $launcherExitCode = $LASTEXITCODE
} catch {
    Write-Host $_ -ForegroundColor Red
} finally {
    Read-Host 'Press Enter to close'
}
exit $launcherExitCode
