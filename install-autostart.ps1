# Registers herdr-web to start hidden at logon, as you, so it can reach your herdr session.
# If the LAN listener is enabled in config.json, also opens its port for the Private network profile only.
# Run from an elevated PowerShell:  .\install-autostart.ps1      Undo:  .\install-autostart.ps1 -Uninstall
param([switch]$Uninstall)
$ErrorActionPreference = 'Stop'
$dir = $PSScriptRoot
$task = 'herdr-web'
$rule = 'herdr-web'

Remove-NetFirewallRule -DisplayName $rule -ErrorAction SilentlyContinue
if ($Uninstall) {
  Unregister-ScheduledTask -TaskName $task -Confirm:$false -ErrorAction SilentlyContinue
  Write-Host 'Removed scheduled task and firewall rule.'
  return
}

$action = New-ScheduledTaskAction -Execute 'wscript.exe' -Argument "`"$dir\start-hidden.vbs`"" -WorkingDirectory $dir
$trigger = New-ScheduledTaskTrigger -AtLogOn -User "$env:USERDOMAIN\$env:USERNAME"
$settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -MultipleInstances IgnoreNew
$principal = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\$env:USERNAME" -LogonType Interactive -RunLevel Limited
Register-ScheduledTask -TaskName $task -Action $action -Trigger $trigger -Settings $settings -Principal $principal -Force | Out-Null

$cfgPath = Join-Path $dir 'config.json'
$lan = if (Test-Path $cfgPath) { (Get-Content $cfgPath -Raw | ConvertFrom-Json).lan } else { $null }
if ($lan -and $lan.enabled) {
  New-NetFirewallRule -DisplayName $rule -Direction Inbound -Protocol TCP -LocalPort $lan.port -Action Allow -Profile Private | Out-Null
  Write-Host "Firewall: LAN port $($lan.port) open on Private networks."
} else {
  Write-Host 'Firewall: no inbound rule (LAN listener is off; the tunnel needs none).'
}

Start-ScheduledTask -TaskName $task
Write-Host "Installed. herdr-web starts at logon. Log: $dir\herdr-web.log"
