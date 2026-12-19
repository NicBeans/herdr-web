# Wires herdr-web to Cloudflare Tunnel + Cloudflare Access (both free).
# Do the dashboard steps in CLOUDFLARE.md first, then run this from an elevated PowerShell:
#
#   .\setup-cloudflare.ps1 -Hostname herdr.example.com -TeamDomain myteam.cloudflareaccess.com `
#       -Aud <Application Audience tag> -Email you@example.com -TunnelToken <token> [-DisableLan]
#
# It installs cloudflared (winget) if missing, installs the tunnel as a Windows service,
# writes the Access settings into config.json, and restarts herdr-web.
param(
  [Parameter(Mandatory)] [string]$Hostname,
  [Parameter(Mandatory)] [string]$TeamDomain,
  [Parameter(Mandatory)] [string]$Aud,
  [Parameter(Mandatory)] [string[]]$Email,
  [string]$TunnelToken,
  [switch]$DisableLan
)
$ErrorActionPreference = 'Stop'
$dir = $PSScriptRoot
$cfgPath = Join-Path $dir 'config.json'

# 1. config.json
$cfg = if (Test-Path $cfgPath) { Get-Content $cfgPath -Raw | ConvertFrom-Json } else { [pscustomobject]@{} }
foreach ($k in 'tunnel', 'access', 'lan') { if (-not $cfg.$k) { $cfg | Add-Member -NotePropertyName $k -NotePropertyValue ([pscustomobject]@{}) } }
$cfg.tunnel | Add-Member -Force enabled $true
$cfg.tunnel | Add-Member -Force publicHost $Hostname
if (-not $cfg.tunnel.port) { $cfg.tunnel | Add-Member -Force port 7680 }
$cfg.access | Add-Member -Force teamDomain ($TeamDomain -replace '^https?://', '' -replace '/+$', '')
$cfg.access | Add-Member -Force aud $Aud
$cfg.access | Add-Member -Force allowedEmails @($Email | ForEach-Object { $_.ToLower() })
if ($DisableLan) { $cfg.lan | Add-Member -Force enabled $false }
$cfg | ConvertTo-Json -Depth 5 | Set-Content $cfgPath -Encoding utf8
Write-Host "config.json updated (tunnel origin http://127.0.0.1:$($cfg.tunnel.port), host $Hostname)."

# 2. cloudflared
if ($TunnelToken) {
  $cf = Get-Command cloudflared -ErrorAction SilentlyContinue
  if (-not $cf) {
    Write-Host 'Installing cloudflared with winget…'
    winget install --id Cloudflare.cloudflared --exact --accept-source-agreements --accept-package-agreements
    $cf = Get-ChildItem 'C:\Program Files*\cloudflared\cloudflared.exe' -ErrorAction SilentlyContinue | Select-Object -First 1
    if (-not $cf) { throw 'cloudflared was not found after install. Open a new terminal and re-run.' }
    $cfExe = $cf.FullName
  } else { $cfExe = $cf.Source }
  if (Get-Service cloudflared -ErrorAction SilentlyContinue) {
    Write-Host 'Replacing the existing cloudflared service…'
    & $cfExe service uninstall | Out-Null
  }
  & $cfExe service install $TunnelToken
  Write-Host 'cloudflared service installed (starts with Windows).'
}

# 3. restart herdr-web if it runs as the scheduled task
if (Get-ScheduledTask -TaskName 'herdr-web' -ErrorAction SilentlyContinue) {
  Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $_.CommandLine -match 'server\.js' -and $_.CommandLine -notmatch 'HW_CONFIG' } |
    ForEach-Object { Stop-Process -Id $_.ProcessId -Force }
  Start-ScheduledTask -TaskName 'herdr-web'
  Write-Host 'herdr-web restarted.'
} else {
  Write-Host 'Restart herdr-web (npm start, or .\install-autostart.ps1) to load the new settings.'
}
Write-Host "`nOpen https://$Hostname — Cloudflare will ask you to log in first."
