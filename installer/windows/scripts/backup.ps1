<#
  Backs up the InVenTO database to backups\invento-<date>-<time>.archive.gz, keeps the newest
  INVENTO_BACKUP_KEEP (default 30) and, if INVENTO_BACKUP_COPY_DIR is set in .env, copies the
  backup there too (a USB drive, NAS or OneDrive folder - so a dead disk doesn't take the data with it).

  Run by the "InVenTO daily backup" scheduled task (-Scheduled), or by "Backup now.cmd".
#>
param([switch]$Scheduled)

. (Join-Path $PSScriptRoot 'common.ps1')
$logDir = Join-Path $Root 'logs'
New-Item -ItemType Directory -Force -Path $logDir | Out-Null
$log = Join-Path $logDir 'backup.log'
function Write-Log([string]$Text) {
  $line = (Get-Date -Format 'yyyy-MM-dd HH:mm:ss') + '  ' + $Text
  Add-Content -Path $log -Value $line
  Write-Host $line
}

try {
  # After a reboot the scheduled run can start before Docker Desktop is up
  $wait = 60; if ($Scheduled) { $wait = 600 }
  if (-not (Wait-Docker $wait)) { throw 'Docker Desktop is not running' }
  if (-not (Test-DatabaseRunning)) {
    if ($Scheduled) { Start-Sleep -Seconds 60 }
    if (-not (Test-DatabaseRunning)) { throw 'the InVenTO database is not running (start InVenTO, then back up)' }
  }

  $file = Invoke-InventoBackup
  $sizeMb = [math]::Round((Get-Item $file).Length / 1MB, 1)
  Write-Log "OK  $(Split-Path -Leaf $file) ($sizeMb MB)"

  $envMap = Read-EnvFile (Join-Path $Root '.env')
  $keep = 30; if ($envMap['INVENTO_BACKUP_KEEP']) { $keep = [int]$envMap['INVENTO_BACKUP_KEEP'] }
  Remove-OldBackups (Get-BackupDir) $keep

  $copyDir = $envMap['INVENTO_BACKUP_COPY_DIR']
  if ($copyDir) {
    try {
      New-Item -ItemType Directory -Force -Path $copyDir | Out-Null
      Copy-Item $file, (Join-Path (Get-BackupDir) 'invento.env') -Destination $copyDir -Force
      Remove-OldBackups $copyDir $keep
      Write-Log "OK  copied to $copyDir"
    } catch { Write-Log "WARN  could not copy to ${copyDir}: $($_.Exception.Message)" }
  }
  exit 0
} catch {
  Write-Log "FAILED  $($_.Exception.Message)"
  exit 1
}
