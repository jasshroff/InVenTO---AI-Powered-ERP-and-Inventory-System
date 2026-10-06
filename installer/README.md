# Installing InVenTO at a store

InVenTO is installed on **one PC per store** (the "main PC"). Every other counter, tablet and phone
on the shop Wi-Fi just opens it in a browser. Nothing is built on the store's PC and no source code
is shipped: the installer runs the images CD publishes, and gives each store its own secrets.

## What the main PC needs

| | Windows | Mac |
|---|---|---|
| System | Windows 10 (2004 or newer) or 11, 64-bit, Home or Pro | macOS 13 or newer, Apple silicon or Intel |
| Memory | 8 GB minimum, 16 GB better | 8 GB minimum, 16 GB better |
| Disk | SSD, 15 GB free | 15 GB free |
| Other | Virtualization on in the BIOS (Intel VT-x / AMD-V); the installer checks | — |
| Network | A fixed IP address for this PC in the Wi-Fi router (so counters always find it) | same |

Docker Desktop is free for stores (businesses under 250 employees **and** under $10M revenue).

## 1. Get the package

**From GitHub Releases (usual way):** every build CD publishes from `main` becomes a release
(`v<date>-<commit>`) with `InVenTO-<commit>-windows.zip` and `...-mac.zip` attached; download them
from the repository's **Releases** page (the repository is private, so sign in with an account that
has access). For stores with no or slow internet, open *Actions → Release → Run workflow*, tick
**offline** and enter that release's commit: it adds `-windows-offline`, `-mac-offline` (Apple
silicon) and `-mac-intel-offline` packages to the same release. Set the repository variables
`INVYOX_CLOUD_URL` and `INVYOX_CLOUD_PUBLIC_KEY` (the PEM) once, so every release has them built in.

**Or build it yourself** on your machine:

```bash
./installer/package.sh --cloud-url https://cloud.invyox.in --cloud-key-file invyox-signing.pub.pem
```

This makes `installer/dist/InVenTO-<version>-windows.zip` and `...-mac.zip` from the last image CD
published (or `--version <commit-sha>`). Add `--offline` to bundle the images (≈1.5 GB) for stores
with no or slow internet; `--mac-arch amd64` for an Intel Mac. `--help` lists every option.

The images on GitHub Container Registry are **private**. For online installs, create a GitHub
personal access token (classic) with **only `read:packages`**, ideally on a separate machine-user
account, and give it to the technician. The installer asks for it once and Docker remembers it.
Offline packages need no token.

## 2. Install at the store

**Windows:** unzip, double-click **Install InVenTO.cmd**. If SmartScreen warns, choose *More info → Run anyway*.
**Mac:** unzip, right-click **Install InVenTO.command → Open** (the first time macOS asks to confirm).

The installer:

1. Checks the PC (Windows build / macOS version, memory, disk, virtualization).
2. Installs **Docker Desktop** if it is missing (asks first). On Windows it then asks to restart:
   after the restart, sign in, let Docker Desktop open and **accept its terms** (signing in to a
   Docker account is not needed), and double-click *Install InVenTO* again.
3. Copies InVenTO to `C:\InVenTO` (Windows) or `~/InVenTO` (Mac) and writes `.env` with a new random
   `JWT_SECRET` and `CONNECTOR_SECRET_KEY` for this store.
4. Loads the bundled images, or pulls them (asking for the registry token if needed).
5. Starts InVenTO and waits until it answers.
6. Sets up HTTPS for phones (camera scanning) for this PC's addresses.
7. **Windows:** allows ports 5173 / 5443 in Windows Firewall for private networks, and offers to mark
   the shop Wi-Fi *Private* if Windows set it to *Public* (Public blocks the other counters).
   **Mac:** warns if the macOS firewall is on (click *Allow* when macOS asks about Docker).
8. Schedules a **daily backup** at 21:00 (runs at the next start if the PC was off then).
9. Puts an **InVenTO** shortcut on the desktop and opens the setup wizard: enter the store's
   **Software ID and PIN** from InvyoX, then the store details and the owner's account.

Windows asks for administrator permission (UAC) only for installing Docker Desktop and the firewall;
everything else runs as the shop's own Windows account.

Useful options (Windows: `scripts\install.ps1 -Option value`, Mac: `scripts/install.sh --option value`):

| Windows | Mac | |
|---|---|---|
| `-InstallDir D:\InVenTO` | `--dir PATH` | install somewhere else |
| `-CloudUrl https://...` | `--cloud-url URL` | InvyoX Cloud address, if the package has none |
| `-HttpPort 8080 -HttpsPort 8443` | `--http-port --https-port` | if 5173 / 5443 are taken |
| `-BackupTime 22:30` | `--backup-time 22:30` | daily backup time |
| `-BackupCopyDir E:\InVenTO-backups` | `--backup-copy-dir /Volumes/USB/InVenTO` | also copy every backup there |
| `-KeepBackups 60` | `--keep-backups 60` | how many backups to keep (default 30) |

## Updating a store

Build a new package and run **Install InVenTO** from it on the main PC. It backs up the database
first (`backups\invento-<date>-before-update.archive.gz`), keeps the store's secrets and data, and
switches to the new version. To roll back, run the previous package's installer.

## Backups and restore

* Daily: `backups\invento-<yyyyMMdd-HHmmss>.archive.gz` in the install folder; the newest 30 are kept.
  Log: `logs\backup.log`. InvyoX's `backup.verify` support check reads this folder.
* **Backup now.cmd / .command**: back up immediately.
* Set a copy folder (`-BackupCopyDir`) on a USB drive, NAS or OneDrive / iCloud folder so a failed
  disk doesn't take the backups with it. *That folder also gets `invento.env`, which holds the store's
  secrets: keep it somewhere private.*
* **Restore a backup.cmd / .command**: lists backups, asks you to type `RESTORE`, backs up the current
  data first, then replaces the database. Every counter sees the restored data.

**Moving to a new PC:** install InVenTO on the new PC, copy the old `backups` folder (including
`invento.env`) into the new install folder *before* running the installer, so it reuses the store's
secrets, then run **Restore a backup**.

## After installing

* Phones and tablets: open `http://<PC's IP>:5173/secure.html` once, install the certificate, then use
  `https://<PC's IP>:5443`. If the PC's IP changes, run **Update HTTPS address**.
* The PC must be on and signed in while the shop is open (Docker Desktop starts when the user signs
  in). Turn off sleep while plugged in: Windows *Settings → System → Power*; Mac *System Settings →
  Energy* (or *Battery → Options*) → *Prevent automatic sleeping*.
* Logs for support: `logs\` in the install folder, plus `docker compose logs` run in that folder.

## Uninstalling

In the install folder run `docker compose down` (stops InVenTO, keeps the data). `docker compose down -v`
**deletes the database and the phones' HTTPS certificate authority** - take a backup first. Then
delete the folder, the *InVenTO daily backup* task (Windows Task Scheduler) or
`~/Library/LaunchAgents/com.invento.backup.plist` (Mac), and optionally Docker Desktop.
