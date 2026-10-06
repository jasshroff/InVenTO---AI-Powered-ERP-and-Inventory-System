<#
  Restores the InVenTO database from a backup. EVERYTHING entered since that backup is replaced.
  A fresh backup of the current data is taken first, so a restore can itself be undone.

    powershell -ExecutionPolicy Bypass -File C:\InVenTO\scripts\restore.ps1                 # pick from a list
    powershell -ExecutionPolicy Bypass -File C:\InVenTO\scripts\restore.ps1 -File D:\invento-20261006-2100.archive.gz
#>
param([string]$File = '')

. (Join-Path $PSScriptRoot 'common.ps1')

try {
  if (-not (Test-DockerRunning)) { Stop-Install 'Docker Desktop is not running. Start it and try again.' }
  if (-not (Test-DatabaseRunning)) {
    Invoke-Compose -ComposeArgs @('up', '-d', 'mongodb') | Out-Null
    Start-Sleep -Seconds 10
  }
  $dir = Get-BackupDir

  if (-not $File) {
    $list = @(Get-ChildItem $dir -Filter 'invento-*.archive.gz' | Sort-Object LastWriteTime -Descending | Select-Object -First 15)
    if ($list.Count -eq 0) { Stop-Install "No backups in $dir. Pass one with -File." }
    Write-Host ''
    for ($i = 0; $i -lt $list.Count; $i++) {
      Write-Host ('  {0,2}. {1}   {2:dd MMM yyyy HH:mm}   {3:N1} MB' -f ($i + 1), $list[$i].Name, $list[$i].LastWriteTime, ($list[$i].Length / 1MB))
    }
    $n = Read-Host "`n  Restore which backup? (number)"
    if (-not ($n -match '^\d+$') -or [int]$n -lt 1 -or [int]$n -gt $list.Count) { Stop-Install 'No backup chosen.' }
    $File = $list[[int]$n - 1].FullName
  }
  if (-not (Test-Path $File)) { Stop-Install "Not found: $File" }
  $File = (Resolve-Path $File).Path

  Write-Host ''
  Write-Host "  Restoring $(Split-Path -Leaf $File)" -ForegroundColor Yellow
  Write-Host '  Every bill, stock change and setting made after this backup will be replaced on ALL counters.' -ForegroundColor Yellow
  if ((Read-Host '  Type RESTORE to continue') -cne 'RESTORE') { Stop-Install 'Cancelled. Nothing was changed.' }

  Write-Step 'Backing up the current data first'
  $safety = Invoke-InventoBackup '-before-restore'
  Write-Ok "Saved $safety"

  # docker compose cp gets a path relative to the install folder (a drive letter would look like a container name)
  $name = Split-Path -Leaf $File
  if ((Split-Path -Parent $File) -ne $dir) { Copy-Item $File (Join-Path $dir $name) -Force }

  Write-Step 'Restoring'
  Invoke-Compose -ComposeArgs @('stop', 'frontend', 'backend', 'ai-service') | Out-Null
  try {
    Restore-InventoArchive $name
  } catch {
    $reason = $_.Exception.Message
    Write-Warn "Restore failed ($reason). Putting back the data from before the restore..."
    try { Restore-InventoArchive (Split-Path -Leaf $safety); Write-Warn 'The data from before the restore is back.' }
    catch { Write-Warn "Could not put it back automatically: restore $safety by hand." }
    Invoke-Compose -ComposeArgs @('up', '-d') | Out-Null
    Stop-Install "Restore failed: $reason"
  }
  Invoke-Compose -ComposeArgs @('up', '-d') | Out-Null
  Write-Ok 'Restored. Counters may need to sign in again.'
  exit 0
} catch {
  if ($_.Exception.Message -ne 'InVenTO: stopped') { Write-Host "XX  $($_.Exception.Message)" -ForegroundColor Red }
  exit 1
}
