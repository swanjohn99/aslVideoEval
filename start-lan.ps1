$ErrorActionPreference = 'Stop'
$taskRoot = $PSScriptRoot
$administrator = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $administrator) {
    # This is the teacher's interactive server console: it must stay visible.
    $scriptArgument = '"' + $PSCommandPath + '"'
    Start-Process powershell.exe -Verb RunAs -ArgumentList @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $scriptArgument) -Wait
    exit
}
try {
    Set-Location -LiteralPath $taskRoot
    $pythonCommand = (Get-Command python -ErrorAction Stop).Source
    & $pythonCommand (Join-Path $taskRoot 'scripts/lan_launcher.py')
} catch {
    Write-Host $_ -ForegroundColor Red
} finally {
    Read-Host 'Press Enter to close'
}
