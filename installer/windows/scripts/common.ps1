# Shared helpers for the InVenTO Windows scripts (dot-sourced; Windows PowerShell 5.1 compatible).
# Keep this file ASCII-only: PowerShell 5.1 reads BOM-less scripts in the ANSI code page.

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'   # Invoke-WebRequest is very slow with the progress bar on 5.1

# The folder holding docker-compose.yml (scripts\ lives inside it)
$Root = Split-Path -Parent $PSScriptRoot

# Virtual adapters (WSL, Hyper-V, VMs) are never the shop network
$VirtualAdapters = 'Loopback|vEthernet|WSL|Hyper-V|VirtualBox|VMware|Bluetooth'

function Write-Step([string]$Text) { Write-Host ""; Write-Host "==> $Text" -ForegroundColor Cyan }
function Write-Ok([string]$Text)   { Write-Host "    OK  $Text" -ForegroundColor Green }
function Write-Note([string]$Text) { Write-Host "    $Text" }
function Write-Warn([string]$Text) { Write-Host "    !   $Text" -ForegroundColor Yellow }
function Stop-Install([string]$Text) { Write-Host ""; Write-Host "XX  $Text" -ForegroundColor Red; throw 'InVenTO: stopped' }

# Docker Desktop's CLI is not on PATH in a session that started before Docker was installed
foreach ($dir in @("$env:ProgramFiles\Docker\Docker\resources\bin")) {
  if ((Test-Path $dir) -and ($env:Path -notlike "*$dir*")) { $env:Path = "$dir;$env:Path" }
}

<#
  Runs docker with the given arguments. Native stderr must not become a terminating error under
  $ErrorActionPreference = 'Stop' (docker compose prints progress on stderr), so it is relaxed here.
  -Capture returns @{ Code; Output } instead of streaming to the console.
#>
function Invoke-Docker {
  param([Parameter(Mandatory)][string[]]$DockerArgs, [switch]$Capture, [switch]$Quiet)
  $eap = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  try {
    if ($Capture) {
      $out = & docker @DockerArgs 2>&1 | ForEach-Object { "$_" }
      return @{ Code = $LASTEXITCODE; Output = ($out -join "`n") }
    }
    # Out-Host: docker's output must not become part of this function's return value
    if ($Quiet) { & docker @DockerArgs *> $null } else { & docker @DockerArgs | Out-Host }
    return $LASTEXITCODE
  } finally { $ErrorActionPreference = $eap }
}

function Invoke-Compose {
  param([Parameter(Mandatory)][string[]]$ComposeArgs, [switch]$Capture, [switch]$Quiet)
  Push-Location $Root
  try { return Invoke-Docker -DockerArgs (@('compose') + $ComposeArgs) -Capture:$Capture -Quiet:$Quiet }
  finally { Pop-Location }
}

function Test-DockerCli { return [bool](Get-Command docker -ErrorAction SilentlyContinue) }
function Test-DockerRunning { if (-not (Test-DockerCli)) { return $false }; return (Invoke-Docker -DockerArgs @('info') -Quiet) -eq 0 }

function Wait-Docker([int]$Seconds = 300) {
  $deadline = (Get-Date).AddSeconds($Seconds)
  while ((Get-Date) -lt $deadline) {
    if (Test-DockerRunning) { return $true }
    Start-Sleep -Seconds 5
  }
  return $false
}

# ---------- .env (read / update without a BOM and with LF endings, which docker compose expects) ----------

function Read-EnvFile([string]$Path) {
  $map = [ordered]@{}
  if (Test-Path $Path) {
    foreach ($line in [IO.File]::ReadAllLines($Path)) {
      if ($line -match '^\s*([A-Za-z_][A-Za-z0-9_]*)=(.*)$') { $map[$Matches[1]] = $Matches[2] }
    }
  }
  return $map
}

function Set-EnvValues([string]$Path, [System.Collections.IDictionary]$Values) {
  $lines = New-Object System.Collections.Generic.List[string]
  if (Test-Path $Path) { foreach ($l in [IO.File]::ReadAllLines($Path)) { $lines.Add($l.TrimEnd("`r")) } }
  foreach ($key in $Values.Keys) {
    $entry = "$key=$($Values[$key])"
    $found = $false
    for ($i = 0; $i -lt $lines.Count; $i++) {
      if ($lines[$i] -match "^\s*$([regex]::Escape($key))=") { $lines[$i] = $entry; $found = $true; break }
    }
    if (-not $found) { $lines.Add($entry) }
  }
  $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
  [IO.File]::WriteAllText($Path, (($lines -join "`n") + "`n"), $utf8NoBom)
}

function New-Secret([int]$Bytes = 48) {
  $buf = New-Object byte[] $Bytes
  $rng = [Security.Cryptography.RandomNumberGenerator]::Create()
  try { $rng.GetBytes($buf) } finally { $rng.Dispose() }
  return (($buf | ForEach-Object { $_.ToString('x2') }) -join '')
}

function Get-InventoPorts {
  $envMap = Read-EnvFile (Join-Path $Root '.env')
  $http = 5173; $https = 5443
  if ($envMap['INVENTO_HTTP_PORT'])  { $http  = [int]$envMap['INVENTO_HTTP_PORT'] }
  if ($envMap['INVENTO_HTTPS_PORT']) { $https = [int]$envMap['INVENTO_HTTPS_PORT'] }
  return @{ Http = $http; Https = $https }
}

# ---------- network ----------

<# This PC's addresses on the shop network: IPv4 of adapters that have a default gateway, plus <name>.local #>
function Get-LanAddresses {
  $ips = @()
  try {
    $ips = @(Get-NetIPConfiguration -ErrorAction Stop |
      Where-Object { $_.IPv4DefaultGateway -and $_.NetAdapter -and $_.NetAdapter.Status -eq 'Up' } |
      ForEach-Object { $_.IPv4Address } | ForEach-Object { $_.IPAddress })
  } catch { $ips = @() }
  if ($ips.Count -eq 0) {
    $ips = @(Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue |
      Where-Object { $_.IPAddress -notlike '127.*' -and $_.IPAddress -notlike '169.254.*' -and
                     $_.InterfaceAlias -notmatch $VirtualAdapters } |
      ForEach-Object { $_.IPAddress })
  }
  $all = @($ips | Where-Object { $_ -and $_ -notlike '169.254.*' } | Select-Object -Unique)
  if ($env:COMPUTERNAME) { $all += ($env:COMPUTERNAME.ToLower() + '.local') }
  return $all
}

# ---------- backups ----------

function Get-BackupDir { $d = Join-Path $Root 'backups'; if (-not (Test-Path $d)) { New-Item -ItemType Directory -Path $d | Out-Null }; return $d }

function Test-DatabaseRunning {
  $r = Invoke-Compose -ComposeArgs @('ps', '--status', 'running', '-q', 'mongodb') -Capture
  return ($r.Code -eq 0 -and $r.Output.Trim() -match '^[0-9a-f]{6,}')
}

<#
  Dumps the invento database to backups\invento-<yyyyMMdd-HHmmss><Tag>.archive.gz (same format as
  mongodump --archive --gzip). The dump is written inside the container and copied out with
  docker compose cp: piping binary stdout through Windows PowerShell 5.1 would corrupt it.
#>
function Invoke-InventoBackup([string]$Tag = '') {
  $dir = Get-BackupDir
  $name = 'invento-' + (Get-Date -Format 'yyyyMMdd-HHmmss') + $Tag + '.archive.gz'
  $tmp = "/tmp/$name"
  if ((Invoke-Compose -ComposeArgs @('exec', '-T', 'mongodb', 'mongodump', '--quiet', '--db', 'invento', '--gzip', "--archive=$tmp")) -ne 0) {
    throw 'mongodump failed'
  }
  try {
    if ((Invoke-Compose -ComposeArgs @('cp', "mongodb:$tmp", "backups/$name") -Quiet) -ne 0) { throw 'copying the backup out of the database container failed' }
  } finally {
    Invoke-Compose -ComposeArgs @('exec', '-T', 'mongodb', 'rm', '-f', $tmp) -Quiet | Out-Null
  }
  $file = Join-Path $dir $name
  if (-not (Test-Path $file) -or (Get-Item $file).Length -eq 0) { throw "backup file $name is missing or empty" }
  # Keep the store's settings next to the dumps: CONNECTOR_SECRET_KEY is needed to restore on a new PC
  Copy-Item (Join-Path $Root '.env') (Join-Path $dir 'invento.env') -Force
  return $file
}

<#
  Replaces the invento database with backups\<Name> (a file inside the backups folder). The whole
  database is dropped first, so collections created after the backup don't survive. Stop the
  containers that use the database before calling this.
#>
function Restore-InventoArchive([string]$Name) {
  if ((Invoke-Compose -ComposeArgs @('cp', "backups/$Name", 'mongodb:/tmp/restore.archive.gz') -Quiet) -ne 0) { throw 'could not copy the backup into the database container' }
  try {
    if ((Invoke-Compose -ComposeArgs @('exec', '-T', 'mongodb', 'mongosh', '--quiet', 'invento', '--eval', 'db.dropDatabase()') -Quiet) -ne 0) { throw 'could not clear the database' }
    if ((Invoke-Compose -ComposeArgs @('exec', '-T', 'mongodb', 'mongorestore', '--quiet', '--gzip', '--archive=/tmp/restore.archive.gz', '--nsInclude=invento.*')) -ne 0) { throw 'mongorestore failed' }
  } finally {
    Invoke-Compose -ComposeArgs @('exec', '-T', 'mongodb', 'rm', '-f', '/tmp/restore.archive.gz') -Quiet | Out-Null
  }
}

function Remove-OldBackups([string]$Dir, [int]$Keep) {
  if ($Keep -lt 1 -or -not (Test-Path $Dir)) { return }
  Get-ChildItem -Path $Dir -Filter 'invento-*.archive.gz' | Sort-Object LastWriteTime -Descending |
    Select-Object -Skip $Keep | Remove-Item -Force
}
