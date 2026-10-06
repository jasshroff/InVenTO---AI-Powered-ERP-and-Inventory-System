<#
  HTTPS for phones / tablets on the shop network (browsers only allow camera scanning over HTTPS).
  Detects this PC's network addresses, saves them as TLS_HOSTS in .env and restarts the web
  container, which issues a certificate for them. Run it again whenever this PC's IP address changes
  (phones that already trust InVenTO's certificate don't need setting up again).

    setup-https.ps1                       # auto-detect
    setup-https.ps1 -Address 192.168.1.50  # or give addresses / names yourself
#>
param([string[]]$Address = @())

. (Join-Path $PSScriptRoot 'common.ps1')

try {
  $hosts = @($Address | ForEach-Object { $_ -split '[,\s]+' } | Where-Object { $_ })
  if ($hosts.Count -eq 0) { $hosts = @(Get-LanAddresses) }
  if ($hosts.Count -eq 0) { Stop-Install 'Could not detect this PC''s network address. Run: setup-https.ps1 -Address <ip-address>' }

  Set-EnvValues (Join-Path $Root '.env') ([ordered]@{ TLS_HOSTS = ($hosts -join ',') })
  if ((Invoke-Compose -ComposeArgs @('up', '-d', 'frontend')) -ne 0) { Stop-Install 'Restarting the web container failed.' }

  $ports = Get-InventoPorts
  $first = @($hosts | Where-Object { $_ -match '^\d+\.\d+\.\d+\.\d+$' } | Select-Object -First 1)
  if (-not $first) { $first = $hosts[0] }
  Write-Host ''
  Write-Host "HTTPS is on for: $($hosts -join ', ')" -ForegroundColor Green
  Write-Host 'On each phone / tablet (same Wi-Fi):'
  Write-Host "  1. Open  http://${first}:$($ports.Http)/secure.html  and follow the steps (install InVenTO's certificate once)"
  Write-Host "  2. Then use  https://${first}:$($ports.Https)"
  exit 0
} catch {
  if ($_.Exception.Message -ne 'InVenTO: stopped') { Write-Host "XX  $($_.Exception.Message)" -ForegroundColor Red }
  exit 1
}
