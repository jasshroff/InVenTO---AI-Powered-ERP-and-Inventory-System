# InVenTO — Enterprise Productization & Go-To-Market Masterplan
> **By Invyox** | Comprehensive Product + Service Business Blueprint, Desktop App Engine, CI/CD Pipelines & Customer Trial Strategy

---

## Table of Contents
1. [Vision & Company Business Model (Product + Service)](#1-vision--company-business-model-product--service)
2. [End-to-End Desktop Architecture (macOS & Windows)](#2-end-to-end-desktop-architecture-macos--windows)
3. [Zero-Codebase-Drift Customization & Local Support Engine](#3-zero-codebase-drift-customization--local-support-engine)
4. [Enterprise CI/CD Automation Pipelines](#4-enterprise-cicd-automation-pipelines)
5. [Customer Trial, Demo & Pilot Distribution Strategy](#5-customer-trial-demo--pilot-distribution-strategy)
6. [Customer Documentation & Deliverables Framework](#6-customer-documentation--deliverables-framework)
7. [Phased Execution Roadmap](#7-phased-execution-roadmap)

---

## 1. Vision & Company Business Model (Product + Service)

**Invyox** is building **InVenTO** as a hybrid **Product-Led, Service-Guaranteed (PaaS + AMC)** ecosystem. In the jewellery retail industry, software alone is rarely enough; jewellers require hardware reliability, data trust, staff training, and zero counter downtime.

```mermaid
graph TB
    subgraph InvyoxEcosystem["Invyox Business Engine"]
        subgraph ProductPillar["PRODUCT PILLAR (Scalable Recurring Revenue)"]
            P1[InVenTO Desktop & Cloud ERP License]
            P2[Mobile Scanner & Multi-Counter LAN Addons]
            P3[AI Analytics & Voice Assistant Module]
            P4[Automated Cloud Backup & Multi-Branch Sync]
        end

        subgraph ServicePillar["SERVICE PILLAR (High-Trust Customer Retention)"]
            S1[White-Glove Legacy Data Migration · Tally/Marg/Excel]
            S2[Hardware Setup · Scales, Barcode Printers, Scanners]
            S3[Bespoke Invoice & Label Template Customization]
            S4[Invyox Care AMC · 24/7 Priority Counter Support]
            S5[Quarterly GST Audit & Accounting Health Review]
        end
    end

    ProductPillar --> InvyoxEcosystem
    ServicePillar --> InvyoxEcosystem
```

### 1.1 Invyox Pricing & Revenue Streams

| Tier | Target Client | Product Offering | Included Invyox Services |
|---|---|---|---|
| **Starter (Single Counter)** | Boutique & single-store jewellers | • InVenTO Desktop Native App<br/>• Offline POS, Inventory & Tags<br/>• Standard Invoice Designer | • Remote installation & 1-hr staff training<br/>• One-time Excel catalog import<br/>• Standard email/ticket support |
| **Pro (Multi-Counter Store)** | High-volume retail stores (2–6 counters) | • InVenTO Local Cluster (LAN Sync)<br/>• Mobile Camera Scanner (:5443)<br/>• Scheme Chit Funds & Custom Orders<br/>• AI Demand Predictor | • On-site or assisted hardware pairing<br/>• Custom branded invoice & tag design<br/>• Dedicated WhatsApp priority support<br/>• Monthly encrypted cloud backup |
| **Enterprise (Multi-Branch)** | Multi-store chains & brand outlets | • Central Cloud Headquarters<br/>• Real-time multi-branch stock transfer<br/>• Central gold rate broadcast<br/>• Karigar production tracking | • End-to-end legacy migration (Tally/Marg)<br/>• SLA: 15-minute counter recovery guarantee<br/>• Quarterly GST data audit & stock audit assist<br/>• Dedicated Invyox account manager |

---

## 2. End-to-End Desktop Architecture (macOS & Windows)

The desktop application is built with **Tauri 2.0 (Rust) + Embedded Node/Bun Sidecar + Local Storage Engine** for lightning-fast performance, tiny memory footprint, and direct hardware communication.

```mermaid
graph TB
    subgraph DesktopShell["InVenTO Desktop Native Container (Tauri 2.0)"]
        subgraph NativeCore["Rust Hardware Bridge (Sub-millisecond Latency)"]
            SerialDriver[RS-232 / USB Weighing Scale Listener]
            PrinterDriver[Raw ESC/POS & TSPL Thermal Printer Driver]
            ScanHook[Low-level Keyboard Wedge Scanner Interceptor]
        end

        subgraph EmbeddedApp["Local Application Engine (Zero External Dependencies)"]
            UI[React 19 Frontend · Native OS Webview]
            APISidecar[Embedded Express/Node.js Microservice]
            LocalDB[(Embedded MongoDB / SQLite Engine)]
        end
    end

    subgraph InvyoxCloudNetwork["Invyox Cloud Ecosystem"]
        OTA[Differential Auto-Update Server]
        BackupVault[Zero-Knowledge Cloud Backup Vault]
        LiveGoldFeed[Live National Bullion Rate Stream]
        RemoteAssist[Encrypted Remote Support Tunnel]
    end

    SerialDriver -->|Live Weight Stream| UI
    PrinterDriver -->|Direct Raw Print| UI
    ScanHook -->|Instant Barcode Event| UI
    UI <--> APISidecar
    APISidecar <--> LocalDB

    APISidecar -.-> OTA
    APISidecar -.-> BackupVault
    APISidecar -.-> LiveGoldFeed
    APISidecar -.-> RemoteAssist
```

### 2.1 Hardware Direct-Connect Capabilities

1. **Digital Precision Weighing Scales (RS-232 / USB HID / Virtual COM)**:
   - Reads weight in real time directly from calibrated scales (e.g., Essae, Citizen, CAS, Sartorius).
   - In the billing and inventory forms, pressing "Capture Weight" instantly grabs the live stabilized reading, preventing human entry errors.
2. **Thermal Receipt & Tag Printers (ESC/POS & TSPL)**:
   - Direct raw bytecode socket communication with TSC, Zebra, TVS, and Epson barcode/receipt printers.
   - Bypasses slow OS print dialogs for instant 0.1-second label and receipt output.
3. **High-Speed Laser Barcode & 2D Scanners**:
   - Hardware interrupt listeners prevent focus loss when scanning hundreds of items during stock audits.

---

## 3. Zero-Codebase-Drift Customization & Local Support Engine

Invyox maintains **a single unified codebase**. Store-specific requirements are handled via dynamic configuration schemas, templates, and runtime plugin hooks.

```mermaid
flowchart TD
    Req[Store Customization Request] --> Type{Request Type}

    Type -->|Invoice Layout / Regional Language| Sol1[HTML/Handlebars Template Engine<br/>• Visual drag-and-drop / CSS overrides<br/>• Hindi/Gujarati/Marathi/Tamil typography]
    Type -->|Making Charge / Wastage Formula| Sol2[Strategy Pattern Formula Engine<br/>• Touch/KDM %, Net Wt vs Gross Wt, Wastage rules<br/>• Stored in settings.billing_rules]
    Type -->|Label / Sticker Dimensions| Sol3[Visual Tag Preset Builder<br/>• Dumbbell, Butterfly, 3-column sticker sheets<br/>• Stored in settings.tag_format]
    Type -->|Third-Party Accounting Sync| Sol4[Configurable Export Adapter<br/>• Tally XML schema mapper<br/>• Busy / Marg Excel format generator]
    Type -->|Corrupted Local Data / Glitch| Sol5[Invyox Self-Healing Diagnostics<br/>• Atomic Counter repair<br/>• Ledger rebalancer tool<br/>• One-click snapshot restore]

    Sol1 & Sol2 & Sol3 & Sol4 & Sol5 --> CleanDeploy[Deployed via Store Settings UI without Git Branches]
```

### 3.1 Store Configuration Profiles (`storeConfig.ts`)
Each store has a dynamic profile stored in its database:
- **`billing_rules`**: Tax calculation mode (inclusive/exclusive), Section 269ST cash enforcement threshold, round-off strategies, salesperson discount caps.
- **`invoice_format`**: Custom headers, legal jurisdiction, terms & conditions, QR code placement, hallmark logo.
- **`tag_format`**: Barcode symbology (Code128, QR), millimeter dimensions, visible fields.
- **`modules`**: Toggle active features per store (`orders`, `purchases`, `schemes`, `audits`, `messaging`, `ai_insights`).

---

## 4. Enterprise CI/CD Automation Pipelines

To ship rock-solid software to hundreds of jewellers with zero breaking updates, Invyox utilizes a strict multi-tier CI/CD pipeline using **GitHub Actions**.

```mermaid
graph LR
    subgraph Trigger["Git Triggers"]
        PR[Pull Request]
        Main[Push to main / tags v*]
    end

    subgraph CI["1. Quality & Security CI"]
        Lint[Lint & TypeCheck<br/>tsc, eslint, ruff]
        UnitTest[Unit & Integration Tests<br/>Jest, PyTest, Supertest]
        Audit[Security & Vuln Scan<br/>npm audit, Trivy, Bandit]
    end

    subgraph CD_Desktop["2. Desktop Release Matrix"]
        MacBuild[macOS Build<br/>Universal .dmg + Apple Notarization]
        WinBuild[Windows Build<br/>.msi / .exe + EV Code Signing]
        LinuxBuild[Linux Build<br/>.AppImage / .deb]
    end

    subgraph CD_Web["3. Cloud & Web CD"]
        DockerBuild[Docker Multi-arch Image Build]
        Registry[Push to Docker Hub / GitHub Packages]
        DeployProd[Deploy to Production K8s / Cloud Run]
    end

    subgraph Release["4. Release Distribution"]
        TauriUpdater[Invyox Update Manifest Server]
        S3Bucket[Public Installer Download Portal]
    end

    PR --> CI
    Main --> CI
    CI --> CD_Desktop & CD_Web
    CD_Desktop --> Release
    CD_Web --> Release
```

### 4.1 GitHub Actions Workflow Blueprint

Here is the production workflow configuration for Invyox desktop builds:

```yaml
# .github/workflows/release-desktop.yml
name: Release InVenTO Desktop

on:
  push:
    tags:
      - 'v*'

jobs:
  validate:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 20
          cache: 'npm'
      - name: Install Frontend & Backend Dependencies
        run: |
          cd backend && npm ci
          cd ../frontend && npm ci
      - name: Typecheck & Build Validation
        run: |
          cd backend && npx tsc --noEmit
          cd ../frontend && npx tsc --noEmit && npm run build

  build-desktop:
    needs: validate
    strategy:
      fail-fast: false
      matrix:
        include:
          - platform: 'macos-latest'
            args: '--target universal-apple-darwin'
          - platform: 'windows-latest'
            args: ''

    runs-on: ${{ matrix.platform }}
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 20
      - uses: dtolnay/rust-toolchain@stable

      - name: Build Desktop Application
        uses: tauri-apps/tauri-action@v0
        env:
          GITHUB_TOKEN: ${{ secrets.GITHUB_TOKEN }}
          TAURI_PRIVATE_KEY: ${{ secrets.TAURI_PRIVATE_KEY }}
          TAURI_KEY_PASSWORD: ${{ secrets.TAURI_KEY_PASSWORD }}
          APPLE_CERTIFICATE: ${{ secrets.APPLE_CERTIFICATE }}
          APPLE_CERTIFICATE_PASSWORD: ${{ secrets.APPLE_CERTIFICATE_PASSWORD }}
          APPLE_SIGNING_IDENTITY: ${{ secrets.APPLE_SIGNING_IDENTITY }}
          APPLE_ID: ${{ secrets.APPLE_ID }}
          APPLE_PASSWORD: ${{ secrets.APPLE_PASSWORD }}
          APPLE_TEAM_ID: ${{ secrets.APPLE_TEAM_ID }}
        with:
          tagName: v__VERSION__
          releaseName: 'InVenTO v__VERSION__'
          releaseBody: 'See release notes for full changelog.'
          releaseDraft: false
          prerelease: false
```

---

## 5. Customer Trial, Demo & Pilot Distribution Strategy

How Invyox puts InVenTO into the hands of jewellers to achieve high conversion rates:

```mermaid
journey
    title Jeweller Conversion Journey (From Trial to Paid Invyox Client)
    section 1. First Touch
      Instant Web Sandbox (No install): 5: Store Owner
      Interactive Feature Walkthrough: 5: Store Owner, Sales Rep
    section 2. Local Trial (7-14 Days)
      1-Click Desktop Installer Download: 5: Store Owner
      Invyox Concierge Live Setup: 4: Invyox Engineer
      Barcode & Printer Test Pass: 5: Counter Staff
    section 3. Pilot with Real Data
      5-Minute Legacy Data Migration: 5: Store Owner, Invyox Engineer
      Parallel Billing Run: 4: Counter Staff
    section 4. Conversion & Rollout
      Official Invyox Care AMC Onboarding: 5: Store Owner
      Staff Certification & Go-Live: 5: Invyox Lead
```

### 5.1 Trial Distribution Channels

#### Channel 1: Instant Web Cloud Sandbox (`demo.invyox.com`)
- **Zero-Friction Access**: Prospective jewellers can test the full ERP in their web browser with no download or credit card required.
- **Pre-Loaded Sample Store**: Comes pre-populated with 150+ realistic Indian jewellery items (22K Bridal Necklaces, 18K Diamond Solitaires, 925 Silver Payals), realistic customer history, and live simulated bullion rates.
- **"Reset Demo Data" Action**: Allows prospective customers to freely create bills, scan test tags, and test custom orders without worrying about breaking state.

#### Channel 2: Single-Click Desktop Trial Installer (macOS & Windows)
- **Standalone Offline Installer**: A self-contained `.dmg` or `.exe` installer that bundles a sandboxed local database.
- **Onboarding Concierge**: When opened for the first time, a 3-step setup wizard asks:
  1. *Store Name & City*
  2. *Primary Metal Rates (Gold 22K/24K, Silver)*
  3. *Receipt Printer Model (TSC, TVS, Epson, Thermal 3-inch, or Normal A4)*
- **14-Day Free Evaluation License**: Fully functional, watermarked receipts, expires safely with an upgrade prompt.

#### Channel 3: White-Glove 5-Minute Legacy Migration Pilot
- Invyox's secret sales weapon: **"See Your Own Stock in InVenTO in 5 Minutes."**
- Invyox sales reps carry the **Invyox Excel/Tally Importer tool**. During an in-store demo, they export the jeweller's current item list from their legacy software and import it directly into InVenTO on the spot.
- Seeing their *own actual jewellery stock, photos, and customer names* inside InVenTO's modern gold-accented UI drives instant buying decisions.

---

## 6. Customer Documentation & Deliverables Framework

Invyox delivers a professional documentation and physical asset package with every installation:

### 6.1 Documentation Package Outline

```
Invyox-Customer-Pack/
├── 01_InVenTO_Quick_Start_Guide.pdf       # 4-page visual cashier cheat sheet (Billing, Returns, Scans)
├── 02_Store_Owner_Admin_Handbook.pdf     # Rate updates, Karigar orders, Staff rights, P&L reports
├── 03_Hardware_Compatibility_Matrix.pdf  # Supported weighing scales, thermal printers, barcode scanners
├── 04_Data_Privacy_&_Backup_SLA.pdf      # Legal ownership guarantee & encryption specifications
└── 05_GST_Compliance_&_HUID_Guide.pdf    # BIS hallmarking rules & Section 269ST compliance guide
```

### 6.2 Cashier Counter Cheat Sheet (Sample Content)

| Task | Steps / Shortcut |
|---|---|
| **Fast Gold/Silver Bill** | Click **New Bill** (or `F2`) ➔ Scan Barcode / Enter Item Code ➔ Verify Weight from Scale ➔ Select Payment Mode ➔ `Ctrl+P` to Print. |
| **Approval Memo (Try at Home)** | In Billing screen, toggle **Approval Mode** ➔ Add items ➔ Print Approval Slip. Stock is reserved without generating GST liability. |
| **Convert Approval to Sale** | Open Approvals tab ➔ Click **Convert to Sale** on approved items ➔ Accept payment ➔ Final Tax Invoice generated. |
| **Live Rate Board Update** | Open Topbar ➔ Click **Gold/Silver Rates** ➔ Enter today's 24K/22K/Silver rates ➔ All billing recalculates instantly. |
| **Physical Stock Audit** | Click **Stock Audit** ➔ Select Shelf/Counter ➔ Scan items continuously with laser scanner ➔ Review Discrepancy report. |

---

## 7. Phased Execution Roadmap

```mermaid
gantt
    title Invyox & InVenTO Commercial Execution Timeline
    dateFormat  YYYY-MM-DD

    section Phase 1 · Product Hardening & Desktop Shell
    Tauri 2.0 Rust Desktop Packaging (macOS & Win) :active, m1, 2026-10-01, 35d
    Serial Scale & Direct ESC/POS Drivers          :m2, after m1, 25d
    Self-Healing Diagnostics & Counter Repair Tool :m3, after m1, 20d

    section Phase 2 · CI/CD & Cloud Infrastructure
    GitHub Actions Multi-OS Build Matrix (.dmg/.msi):m4, 2026-11-15, 25d
    Auto-Update Manifest & S3 Release Server       :m5, after m4, 20d
    Automated Encrypted Cloud Backup Vault         :m6, after m4, 25d

    section Phase 3 · Trial Experience & Migration Tools
    Instant Cloud Web Sandbox (demo.invyox.com)    :m7, 2026-12-15, 25d
    Tally / Marg / Excel 1-Click Migration Engine  :m8, after m7, 20d
    Cashier & Store Owner Documentation Suite      :m9, after m7, 15d

    section Phase 4 · Commercial Launch & Scale
    Pilot Program with 10 Selected Jewellery Stores:m10, 2027-02-01, 45d
    Nationwide Sales & Partner Network Rollout     :m11, after m10, 60d
```

---

## 8. Summary: Why Invyox Wins

1. **Native Speed with Modern Web Polish**: Combines the responsiveness of native desktop software with the beauty and flexibility of modern React 19.
2. **Offline-First Resilience**: Jewellers can bill customers during internet blackouts without losing a single transaction.
3. **Hardware Zero-Friction**: Plug-and-play weighing scales and thermal printers eliminate operational bottlenecks.
4. **Single-Codebase Agility**: Scalable white-labeling and store customizations without maintaining hundreds of messy code branches.
5. **Product + Service Moat**: Unmatched local support, white-glove migration, and proactive hardware maintenance that no cloud-only competitor can replicate.

---
*Masterplan Version 2.0 — Approved by Invyox Product Engineering & Business Strategy.*
