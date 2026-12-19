# One-shot: installs cloudflared (if missing) and registers the herdr tunnel as a Windows service,
# using the token saved in .tunnel-token, then deletes that file. Run from an elevated PowerShell.
$ErrorActionPreference = 'Stop'
$tokenFile = Join-Path $PSScriptRoot '.tunnel-token'
if (-not (Test-Path $tokenFile)) { throw ".tunnel-token not found. Ask for a fresh tunnel token." }
$token = (Get-Content $tokenFile -Raw).Trim()

$exe = (Get-Command cloudflared -ErrorAction SilentlyContinue).Source
if (-not $exe) { $exe = (Get-ChildItem 'C:\Program Files*\cloudflared\cloudflared.exe' -ErrorAction SilentlyContinue | Select-Object -First 1).FullName }
if (-not $exe) {
  Write-Host 'Installing cloudflared (winget, publisher Cloudflare)…'
  winget install --id Cloudflare.cloudflared --exact --accept-source-agreements --accept-package-agreements
  $exe = (Get-ChildItem 'C:\Program Files*\cloudflared\cloudflared.exe' -ErrorAction SilentlyContinue | Select-Object -First 1).FullName
  if (-not $exe) { throw 'cloudflared not found after install.' }
}

if (Get-Service cloudflared -ErrorAction SilentlyContinue) { & $exe service uninstall | Out-Null; Start-Sleep 2 }
& $exe service install $token
Remove-Item $tokenFile -Force
Start-Sleep 3
Get-Service cloudflared | Format-Table Name, Status, StartType
Write-Host 'Tunnel service installed. .tunnel-token deleted.'
