# The few InVenTO install steps that need administrator rights. install.ps1 runs this once,
# elevated (one UAC prompt), so everything else (Docker, backups, shortcuts) runs as the shop's user.
#
#   -InstallDocker        enable WSL 2 and install Docker Desktop (winget, else the signed installer from docker.com)
#   -User DOMAIN\name     the shop's Windows account: added to docker-users so it may use Docker
#   -Firewall             allow the InVenTO ports in from private / domain networks (the shop Wi-Fi)
#   -MakeNetworkPrivate   mark networks Windows set to "Public" as "Private" (only when the technician agreed)
param(
  [switch]$InstallDocker,
  [string]$User = '',
  [switch]$Firewall,
  [switch]$MakeNetworkPrivate,
  [int]$HttpPort = 5173,
  [int]$HttpsPort = 5443
)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$log = Join-Path $env:TEMP 'invento-admin-tasks.log'
Start-Transcript -Path $log -Append | Out-Null
$failed = $false

function Invoke-Native([string]$Exe, [string[]]$ArgList) {
  $eap = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
  try { & $Exe @ArgList | Out-Host; return $LASTEXITCODE } finally { $ErrorActionPreference = $eap }
}

try {
  if ($InstallDocker) {
    Write-Host "==> Enabling WSL 2 (Docker Desktop runs on it)"
    $rc = Invoke-Native 'wsl.exe' @('--install', '--no-distribution')
    if ($rc -ne 0) {
      # Older Windows 10 builds: wsl --install has no --no-distribution; turn the features on directly
      Invoke-Native 'dism.exe' @('/online', '/enable-feature', '/featurename:Microsoft-Windows-Subsystem-Linux', '/all', '/norestart') | Out-Null
      Invoke-Native 'dism.exe' @('/online', '/enable-feature', '/featurename:VirtualMachinePlatform', '/all', '/norestart') | Out-Null
    }
    Invoke-Native 'wsl.exe' @('--update') | Out-Null

    Write-Host "==> Installing Docker Desktop"
    $installed = $false
    if (Get-Command winget -ErrorAction SilentlyContinue) {
      $rc = Invoke-Native 'winget' @('install', '--id', 'Docker.DockerDesktop', '-e', '--source', 'winget', '--silent',
                                     '--accept-package-agreements', '--accept-source-agreements')
      # -1978335189 = already installed
      $installed = ($rc -eq 0 -or $rc -eq -1978335189)
    }
    if (-not $installed) {
      $arch = 'amd64'; if ($env:PROCESSOR_ARCHITECTURE -eq 'ARM64') { $arch = 'arm64' }
      $url = "https://desktop.docker.com/win/main/$arch/Docker%20Desktop%20Installer.exe"
      $exe = Join-Path $env:TEMP 'DockerDesktopInstaller.exe'
      Write-Host "    Downloading $url"
      Invoke-WebRequest -Uri $url -OutFile $exe -UseBasicParsing
      $sig = Get-AuthenticodeSignature $exe
      if ($sig.Status -ne 'Valid' -or $sig.SignerCertificate.Subject -notmatch 'Docker Inc') {
        throw "The downloaded Docker Desktop installer is not signed by Docker Inc ($($sig.Status)). Not running it."
      }
      $p = Start-Process -FilePath $exe -ArgumentList @('install', '--quiet', '--backend=wsl-2') -Wait -PassThru
      if ($p.ExitCode -ne 0) { throw "Docker Desktop installer exited with code $($p.ExitCode)" }
      Remove-Item $exe -Force -ErrorAction SilentlyContinue
    }
  }

  if ($User) {
    # Docker Desktop's installer creates docker-users; members may use Docker without admin rights
    if (Get-LocalGroup -Name 'docker-users' -ErrorAction SilentlyContinue) {
      $member = Get-LocalGroupMember -Group 'docker-users' -ErrorAction SilentlyContinue | Where-Object { $_.Name -ieq $User }
      if (-not $member) {
        Add-LocalGroupMember -Group 'docker-users' -Member $User
        Write-Host "    Added $User to docker-users (takes effect after signing out and in again)"
      }
    }
  }

  if ($Firewall) {
    Write-Host "==> Allowing InVenTO through Windows Firewall (ports $HttpPort, $HttpsPort; private networks)"
    $name = 'InVenTO (shop network)'
    Get-NetFirewallRule -DisplayName $name -ErrorAction SilentlyContinue | Remove-NetFirewallRule
    New-NetFirewallRule -DisplayName $name -Description 'Lets counters, tablets and phones on the shop network open InVenTO.' `
      -Direction Inbound -Action Allow -Protocol TCP -LocalPort @($HttpPort, $HttpsPort) -Profile @('Domain', 'Private') | Out-Null
  }

  if ($MakeNetworkPrivate) {
    Get-NetConnectionProfile | Where-Object { $_.NetworkCategory -eq 'Public' -and $_.InterfaceAlias -notmatch 'vEthernet|WSL|Hyper-V|VirtualBox|VMware|Loopback' } | ForEach-Object {
      Set-NetConnectionProfile -InterfaceIndex $_.InterfaceIndex -NetworkCategory Private
      Write-Host "    Network '$($_.Name)' is now Private"
    }
  }
} catch {
  Write-Host "XX  $($_.Exception.Message)" -ForegroundColor Red
  $failed = $true
} finally {
  Stop-Transcript | Out-Null
}
if ($failed) { exit 1 }
exit 0
