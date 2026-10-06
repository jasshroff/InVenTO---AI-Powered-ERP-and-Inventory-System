<#
  InVenTO installer for Windows 10 / 11 (64-bit). Run through "Install InVenTO.cmd" (double-click).

  Installs or updates InVenTO on the shop's main PC:
    1. checks the PC (Windows build, memory, disk, virtualization)
    2. installs Docker Desktop if it is missing (asks first; then restart the PC and run this again)
    3. copies InVenTO to the install folder and writes .env with this store's own secrets
    4. loads the images from the package (offline) or pulls them from the registry
    5. backs up the database first when updating an existing install
    6. starts InVenTO, sets up HTTPS for phones, opens the firewall for the shop network
    7. schedules a daily backup and puts an InVenTO shortcut on the desktop

  Running it again is safe: secrets and data are kept, so the same package (or a newer one) repairs
  or updates the install.
#>
param(
  [string]$InstallDir = 'C:\InVenTO',
  [string]$CloudUrl = '',           # InvyoX Cloud address, if the package doesn't carry one
  [int]$HttpPort = 0,               # default 5173; change only if another program uses it
  [int]$HttpsPort = 0,              # default 5443
  [string]$BackupTime = '',         # daily backup time, e.g. 21:00 (default; runs at the next start if the PC was off)
  [int]$KeepBackups = 30,
  [string]$BackupCopyDir = '',      # also copy each backup here (e.g. a USB drive or OneDrive folder)
  [switch]$SkipBackup,              # don't back up before updating (not recommended)
  [switch]$NoBrowser
)

. (Join-Path $PSScriptRoot 'common.ps1')
$PackageDir = $Root
$transcript = Join-Path $env:TEMP 'invento-install.log'
Start-Transcript -Path $transcript | Out-Null

function Confirm-Yes([string]$Question, [bool]$Default = $true) {
  $hint = '[Y/n]'; if (-not $Default) { $hint = '[y/N]' }
  $a = Read-Host "    $Question $hint"
  if ([string]::IsNullOrWhiteSpace($a)) { return $Default }
  return $a.Trim().ToLower().StartsWith('y')
}

<# Runs admin-tasks.ps1 elevated (UAC prompt) and returns its exit code. #>
function Invoke-AdminTasks([string[]]$TaskArgs) {
  $script = Join-Path $PSScriptRoot 'admin-tasks.ps1'
  $argList = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', "`"$script`"") + $TaskArgs
  try {
    $p = Start-Process -FilePath 'powershell.exe' -ArgumentList $argList -Verb RunAs -Wait -PassThru
    return $p.ExitCode
  } catch {
    Write-Warn 'Administrator permission was not given.'
    return 1
  }
}

$shopUser = "$env:USERDOMAIN\$env:USERNAME"
$dockerExe = Join-Path $env:ProgramFiles 'Docker\Docker\Docker Desktop.exe'
$exitCode = 0

try {
  Write-Host ''
  Write-Host '  InVenTO installer for Windows' -ForegroundColor White
  Write-Host "  Install folder: $InstallDir"

  # ------------------------------------------------------------------ 1. this PC
  Write-Step 'Checking this PC'
  if (-not [Environment]::Is64BitOperatingSystem) { Stop-Install 'InVenTO needs 64-bit Windows 10 or 11.' }
  $build = [int](Get-CimInstance Win32_OperatingSystem).BuildNumber
  if ($build -lt 19041) { Stop-Install "Windows build $build is too old for Docker Desktop. Update Windows 10 to version 2004 or newer (or use Windows 11)." }
  $ramGb = [math]::Round((Get-CimInstance Win32_ComputerSystem).TotalPhysicalMemory / 1GB)
  if ($ramGb -lt 6) { Stop-Install "This PC has $ramGb GB of memory. InVenTO needs at least 8 GB." }
  elseif ($ramGb -lt 8) { Write-Warn "$ramGb GB of memory: InVenTO will run, but 8 GB or more is recommended." }
  else { Write-Ok "Windows build $build, $ramGb GB memory" }
  $drive = (Split-Path -Qualifier $InstallDir).TrimEnd(':')
  $freeGb = [math]::Round((Get-PSDrive $drive).Free / 1GB)
  if ($freeGb -lt 15) { Write-Warn "Only $freeGb GB free on ${drive}:. Keep at least 15 GB free for InVenTO, its database and backups." }
  $cs = Get-CimInstance Win32_ComputerSystem
  $cpu = Get-CimInstance Win32_Processor | Select-Object -First 1
  if (-not $cs.HypervisorPresent -and -not $cpu.VirtualizationFirmwareEnabled) {
    Stop-Install ('Virtualization is switched off in this PC''s BIOS/UEFI. Restart into the BIOS setup, enable ' +
                  '"Intel VT-x" / "Intel Virtualization Technology" or "AMD-V" / "SVM Mode", save, and run this installer again.')
  }
  Write-Ok 'Virtualization is available'

  # ------------------------------------------------------------------ 2. Docker Desktop
  Write-Step 'Checking Docker Desktop'
  if (-not (Test-Path $dockerExe) -and -not (Test-DockerCli)) {
    Write-Note 'Docker Desktop is not installed. InVenTO runs inside it.'
    if (-not (Confirm-Yes 'Install Docker Desktop now? (needs internet and administrator permission)')) {
      Stop-Install 'Install Docker Desktop from https://www.docker.com/products/docker-desktop/ and run this installer again.'
    }
    if ((Invoke-AdminTasks @('-InstallDocker', '-User', "`"$shopUser`"")) -ne 0) {
      Stop-Install "Docker Desktop could not be installed. Details: $env:TEMP\invento-admin-tasks.log"
    }
    Write-Host ''
    Write-Host '  Docker Desktop is installed. Windows must restart to finish setting it up.' -ForegroundColor Green
    Write-Host '  After the restart: sign in, wait for Docker Desktop to open (accept its terms; signing in to Docker is not needed),'
    Write-Host '  then double-click "Install InVenTO" again to continue.'
    if (Confirm-Yes 'Restart now?') { Restart-Computer -Force }
    return
  }

  if (-not (Test-DockerRunning)) {
    Write-Note 'Starting Docker Desktop (this can take a minute or two)...'
    # Started through explorer so it runs as the signed-in user even if this window is elevated
    if (Test-Path $dockerExe) { Start-Process -FilePath 'explorer.exe' -ArgumentList "`"$dockerExe`"" }
    Write-Note 'If Docker Desktop shows its terms, accept them. Signing in to Docker is optional - you can skip it.'
    if (-not (Wait-Docker 420)) {
      $info = Invoke-Docker -DockerArgs @('info') -Capture
      if ($info.Output -match 'access is denied|permission denied') {
        Write-Note "Your account ($shopUser) is not allowed to use Docker yet."
        Invoke-AdminTasks @('-User', "`"$shopUser`"") | Out-Null
        Stop-Install 'Sign out of Windows and sign in again (so the new permission applies), then run this installer again.'
      }
      Stop-Install ('Docker Desktop did not start. Open Docker Desktop from the Start menu and look at its message. ' +
                    'Common fixes: run "wsl --update" in a terminal, or enable virtualization in the BIOS. Then run this installer again.')
    }
  }
  Write-Ok ('Docker is running (' + (Invoke-Docker -DockerArgs @('version', '--format', '{{.Server.Version}}') -Capture).Output.Trim() + ')')

  # Docker Desktop must start by itself after a reboot, or InVenTO stays down until someone opens it
  $autoStart = $false
  foreach ($f in @("$env:APPDATA\Docker\settings-store.json", "$env:APPDATA\Docker\settings.json")) {
    if (Test-Path $f) {
      try { $s = Get-Content $f -Raw | ConvertFrom-Json; if ($s.AutoStart -or $s.autoStart) { $autoStart = $true } } catch { }
    }
  }
  if (-not $autoStart -and (Test-Path $dockerExe)) {
    $lnk = Join-Path ([Environment]::GetFolderPath('Startup')) 'Docker Desktop.lnk'
    $sh = New-Object -ComObject WScript.Shell
    $sc = $sh.CreateShortcut($lnk); $sc.TargetPath = $dockerExe; $sc.Save()
    Write-Ok 'Docker Desktop will start when you sign in'
  }

  # ------------------------------------------------------------------ 3. files and settings
  Write-Step "Installing InVenTO files to $InstallDir"
  New-Item -ItemType Directory -Force -Path $InstallDir, (Join-Path $InstallDir 'scripts'), (Join-Path $InstallDir 'backups'), (Join-Path $InstallDir 'logs') | Out-Null
  if ((Resolve-Path $PackageDir).Path.TrimEnd('\') -ne (Resolve-Path $InstallDir).Path.TrimEnd('\')) {
    Copy-Item (Join-Path $PackageDir 'docker-compose.yml'), (Join-Path $PackageDir 'defaults.env') -Destination $InstallDir -Force
    Copy-Item (Join-Path $PackageDir 'scripts\*.ps1') -Destination (Join-Path $InstallDir 'scripts') -Force
    Get-ChildItem $PackageDir -Filter '*.cmd' | Where-Object { $_.Name -ne 'Install InVenTO.cmd' } | Copy-Item -Destination $InstallDir -Force
    if (Test-Path (Join-Path $PackageDir 'README.md')) { Copy-Item (Join-Path $PackageDir 'README.md') $InstallDir -Force }
  }
  Get-ChildItem $InstallDir -Recurse -Include '*.ps1', '*.cmd' | Unblock-File
  $Root = (Resolve-Path $InstallDir).Path   # from here on, docker compose runs in the install folder
  $envFile = Join-Path $Root '.env'

  # A lost .env on a PC that still has its data: take the copy every backup keeps
  $savedEnv = Join-Path $Root 'backups\invento.env'
  if (-not (Test-Path $envFile) -and (Test-Path $savedEnv)) {
    Copy-Item $savedEnv $envFile
    Write-Ok 'Restored settings from backups\invento.env'
  }

  $defaults = Read-EnvFile (Join-Path $PackageDir 'defaults.env')
  $current = Read-EnvFile $envFile
  if (-not $defaults['INVENTO_VERSION']) { Stop-Install 'defaults.env in this package has no INVENTO_VERSION. Rebuild the package with installer/package.sh.' }
  $isUpdate = [bool]$current['INVENTO_VERSION']

  $weak = @('', 'change-me-in-production', 'replace-with-a-long-random-string')
  $set = [ordered]@{}
  $set['INVENTO_IMAGE_PREFIX'] = $(if ($defaults['INVENTO_IMAGE_PREFIX']) { $defaults['INVENTO_IMAGE_PREFIX'] } elseif ($current['INVENTO_IMAGE_PREFIX']) { $current['INVENTO_IMAGE_PREFIX'] } else { 'ghcr.io/jasshroff/invento' })
  $set['INVENTO_VERSION'] = $defaults['INVENTO_VERSION']
  if ($weak -contains [string]$current['JWT_SECRET']) { $set['JWT_SECRET'] = New-Secret; Write-Ok 'Created this store''s sign-in secret (JWT_SECRET)' }
  if ($weak -contains [string]$current['CONNECTOR_SECRET_KEY']) { $set['CONNECTOR_SECRET_KEY'] = New-Secret; Write-Ok 'Created this store''s connector key (CONNECTOR_SECRET_KEY)' }
  if (-not $current['TZ']) { $set['TZ'] = $(if ($defaults['TZ']) { $defaults['TZ'] } else { 'Asia/Kolkata' }) }
  if (-not $current['INVYOX_LICENCE_REQUIRED']) { $set['INVYOX_LICENCE_REQUIRED'] = 'true' }
  if ($HttpPort -gt 0) { $set['INVENTO_HTTP_PORT'] = $HttpPort } elseif (-not $current['INVENTO_HTTP_PORT']) { $set['INVENTO_HTTP_PORT'] = 5173 }
  if ($HttpsPort -gt 0) { $set['INVENTO_HTTPS_PORT'] = $HttpsPort } elseif (-not $current['INVENTO_HTTPS_PORT']) { $set['INVENTO_HTTPS_PORT'] = 5443 }
  if ($defaults['INVYOX_CLOUD_PUBLIC_KEY']) { $set['INVYOX_CLOUD_PUBLIC_KEY'] = $defaults['INVYOX_CLOUD_PUBLIC_KEY'] }
  $cloud = $CloudUrl
  if (-not $cloud) { $cloud = $defaults['INVYOX_CLOUD_URL'] }
  if (-not $cloud) { $cloud = $current['INVYOX_CLOUD_URL'] }
  if (-not $cloud -and $current['INVYOX_LICENCE_REQUIRED'] -ne 'false') {
    Write-Note 'The setup wizard verifies the store''s Software ID with InvyoX Cloud.'
    $cloud = (Read-Host '    InvyoX Cloud address (e.g. https://cloud.invyox.in; leave blank to set later)').Trim()
    if (-not $cloud) { Write-Warn 'No InvyoX Cloud address: the setup wizard cannot verify the Software ID until INVYOX_CLOUD_URL is set in .env.' }
  }
  if ($cloud) { $set['INVYOX_CLOUD_URL'] = $cloud.TrimEnd('/') }
  if ($PSBoundParameters.ContainsKey('KeepBackups') -or -not $current['INVENTO_BACKUP_KEEP']) { $set['INVENTO_BACKUP_KEEP'] = $KeepBackups }
  if ($BackupCopyDir) { $set['INVENTO_BACKUP_COPY_DIR'] = $BackupCopyDir }
  if (-not $BackupTime) { $BackupTime = $current['INVENTO_BACKUP_TIME'] }
  if (-not $BackupTime) { $BackupTime = '21:00' }
  if ($BackupTime -notmatch '^([01]?[0-9]|2[0-3]):[0-5][0-9]$') { Stop-Install '-BackupTime must look like 21:00' }
  $BackupTime = ([datetime]::ParseExact($BackupTime, 'H:mm', $null)).ToString('HH:mm')
  $set['INVENTO_BACKUP_TIME'] = $BackupTime
  $lan = @(Get-LanAddresses)
  if ($lan.Count -gt 0) { $set['TLS_HOSTS'] = ($lan -join ',') }
  Set-EnvValues $envFile $set
  $ports = Get-InventoPorts
  Write-Ok "Settings saved in $envFile"

  # A fresh install needs its ports free (another program, or an old developer copy of InVenTO)
  $frontendUp = (Invoke-Compose -ComposeArgs @('ps', '--status', 'running', '-q', 'frontend') -Capture).Output.Trim()
  if (-not $frontendUp) {
    foreach ($p in @($ports.Http, $ports.Https)) {
      if (Get-NetTCPConnection -LocalPort $p -State Listen -ErrorAction SilentlyContinue) {
        Stop-Install "Port $p is already used by another program. Close it, or run the installer with -HttpPort / -HttpsPort set to free ports."
      }
    }
  }

  # ------------------------------------------------------------------ 4. images
  Write-Step "Getting InVenTO $($set['INVENTO_VERSION'].Substring(0, [Math]::Min(12, $set['INVENTO_VERSION'].Length)))"
  $tars = @(Get-ChildItem (Join-Path $PackageDir 'images') -Filter '*.tar' -ErrorAction SilentlyContinue)
  if ($tars.Count -gt 0) {
    foreach ($t in $tars) {
      Write-Note "Loading $($t.Name) ..."
      if ((Invoke-Docker -DockerArgs @('load', '-q', '-i', $t.FullName)) -ne 0) { Stop-Install "Could not load $($t.Name). The package may be damaged; copy it again." }
    }
  } else {
    function Get-MissingImages {
      $missing = @()
      foreach ($img in ((Invoke-Compose -ComposeArgs @('config', '--images') -Capture).Output -split "`n" | Where-Object { $_.Trim() })) {
        if ((Invoke-Docker -DockerArgs @('image', 'inspect', $img.Trim()) -Quiet) -ne 0) { $missing += $img.Trim() }
      }
      return ,$missing
    }
    $pull = Invoke-Compose -ComposeArgs @('pull', '-q') -Capture
    if ($pull.Code -ne 0 -and (Get-MissingImages).Count -gt 0 -and $pull.Output -match 'denied|unauthorized|authentication required|forbidden|403' -and [Environment]::UserInteractive) {
      $registry = ($set['INVENTO_IMAGE_PREFIX'] -split '/')[0]
      Write-Note "The InVenTO images on $registry are private. Enter the username and read-only token InvyoX gave you."
      $u = Read-Host '    Username'
      $sec = Read-Host '    Token' -AsSecureString
      $bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($sec)
      try { $tok = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr) } finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr) }
      $eap = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
      $tok | & docker login $registry -u $u --password-stdin | Out-Host
      $loginCode = $LASTEXITCODE
      $ErrorActionPreference = $eap; $tok = $null
      if ($loginCode -ne 0) { Stop-Install 'Signing in to the image registry failed. Check the username and token and run the installer again.' }
      $pull = Invoke-Compose -ComposeArgs @('pull', '-q') -Capture
    }
    if ($pull.Code -ne 0) {
      # Offline, or the registry is down: carry on if every image is already on this PC
      $missing = Get-MissingImages
      if ($missing.Count -gt 0) {
        Write-Host $pull.Output
        Stop-Install ('Could not download: ' + ($missing -join ', ') + '. Check the internet connection, or use the offline package.')
      }
      Write-Warn 'Could not check for newer images; using the ones already on this PC.'
    }
  }
  Write-Ok 'Images ready'

  # ------------------------------------------------------------------ 5. backup before updating
  if ($isUpdate -and (Test-DatabaseRunning)) {
    if ($SkipBackup) { Write-Warn 'Skipping the backup before updating (-SkipBackup).' }
    else {
      Write-Step 'Backing up the database before updating'
      try { $b = Invoke-InventoBackup '-before-update'; Write-Ok "Saved $b" }
      catch { Stop-Install "The backup failed ($($_.Exception.Message)), so nothing was changed. Fix it, or run with -SkipBackup." }
    }
  }

  # ------------------------------------------------------------------ 6. start
  Write-Step 'Starting InVenTO'
  if ((Invoke-Compose -ComposeArgs @('up', '-d', '--remove-orphans')) -ne 0) {
    Stop-Install "InVenTO did not start. See: docker compose logs (run in $Root)"
  }
  $health = "http://localhost:$($ports.Http)/api/health"
  $deadline = (Get-Date).AddSeconds(240); $up = $false
  while ((Get-Date) -lt $deadline -and -not $up) {
    try { $r = Invoke-WebRequest -Uri $health -UseBasicParsing -TimeoutSec 5; $up = ($r.StatusCode -eq 200) } catch { Start-Sleep -Seconds 4 }
  }
  if (-not $up) { Stop-Install "InVenTO started but is not answering on $health. Check: docker compose logs backend (in $Root)" }
  Write-Ok 'InVenTO is running'

  # ------------------------------------------------------------------ 7. shop network
  Write-Step 'Opening InVenTO to the shop network'
  $needFirewall = $true
  $rule = Get-NetFirewallRule -DisplayName 'InVenTO (shop network)' -ErrorAction SilentlyContinue
  if ($rule) {
    $rulePorts = @(($rule | Get-NetFirewallPortFilter).LocalPort)
    $needFirewall = -not (($rulePorts -contains [string]$ports.Http) -and ($rulePorts -contains [string]$ports.Https))
  }
  $public = @(Get-NetConnectionProfile -ErrorAction SilentlyContinue | Where-Object { $_.NetworkCategory -eq 'Public' -and $_.InterfaceAlias -notmatch $VirtualAdapters })
  $makePrivate = $false
  if ($public.Count -gt 0) {
    Write-Warn ("Windows treats '" + (($public | ForEach-Object { $_.Name }) -join "', '") + "' as a Public network, which blocks other counters and phones.")
    $makePrivate = Confirm-Yes 'Is this the shop''s own network? Mark it Private so counters can connect'
  }
  if ($needFirewall -or $makePrivate) {
    $adminArgs = @('-Firewall', '-HttpPort', $ports.Http, '-HttpsPort', $ports.Https)
    if ($makePrivate) { $adminArgs += '-MakeNetworkPrivate' }
    if ((Invoke-AdminTasks $adminArgs) -eq 0) { Write-Ok "Firewall allows ports $($ports.Http) and $($ports.Https) on private networks" }
    else { Write-Warn "Firewall not changed: other devices may not reach InVenTO. Details: $env:TEMP\invento-admin-tasks.log" }
  } else { Write-Ok 'Firewall already allows InVenTO' }

  # ------------------------------------------------------------------ 8. daily backup + shortcuts
  Write-Step 'Scheduling the daily backup'
  try {
    $backupScript = Join-Path $Root 'scripts\backup.ps1'
    $action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument "-NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$backupScript`" -Scheduled"
    $trigger = New-ScheduledTaskTrigger -Daily -At ([datetime]::ParseExact($BackupTime, 'HH:mm', $null))
    $settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Hours 1)
    Register-ScheduledTask -TaskName 'InVenTO daily backup' -Action $action -Trigger $trigger -Settings $settings `
      -Description 'Backs up the InVenTO database to the backups folder.' -Force | Out-Null
    Write-Ok "Every day at $BackupTime (or at the next start, if the PC was off) into $Root\backups"
  } catch { Write-Warn "Could not schedule the backup: $($_.Exception.Message). Run 'Backup now.cmd' regularly instead." }

  $desktop = [Environment]::GetFolderPath('Desktop')
  $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
  [IO.File]::WriteAllText((Join-Path $desktop 'InVenTO.url'), "[InternetShortcut]`r`nURL=http://localhost:$($ports.Http)/`r`n", $utf8NoBom)
  Write-Ok 'Desktop shortcut: InVenTO'

  # ------------------------------------------------------------------ done
  $ipList = @($lan | Where-Object { $_ -match '^\d+\.\d+\.\d+\.\d+$' })
  Write-Host ''
  Write-Host '  InVenTO is installed.' -ForegroundColor Green
  Write-Host "    On this PC:            http://localhost:$($ports.Http)"
  foreach ($ip in $ipList) {
    Write-Host "    Other counters:        http://${ip}:$($ports.Http)"
    Write-Host "    Phones (camera scan):  open http://${ip}:$($ports.Http)/secure.html once, then https://${ip}:$($ports.Https)"
  }
  if (-not $isUpdate) { Write-Host '    Next: the setup wizard opens - enter the Software ID and PIN from InvyoX.' }
  Write-Host "    Folder: $Root   (backups in $Root\backups)"
  Write-Host '    Tip: give this PC a fixed IP address in the Wi-Fi router so counters always find it.'
  if (-not $NoBrowser) { Start-Process "http://localhost:$($ports.Http)/" }
} catch {
  if ($_.Exception.Message -ne 'InVenTO: stopped') { Write-Host "XX  $($_.Exception.Message)" -ForegroundColor Red; Write-Host $_.ScriptStackTrace }
  $exitCode = 1
} finally {
  Stop-Transcript | Out-Null
  if (Test-Path (Join-Path $InstallDir 'logs')) {
    Copy-Item $transcript (Join-Path $InstallDir ('logs\install-' + (Get-Date -Format 'yyyyMMdd-HHmm') + '.log')) -Force -ErrorAction SilentlyContinue
  }
}
exit $exitCode
