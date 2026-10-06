# InVenTO — Complete Project Walkthrough

> **AI-Powered ERP & Inventory System** for *Jewellery Stores & Multi-Metal Retailers*

---

## 1. System Architecture Overview

### 1.1 Runtime architecture (one store)

InVenTO runs on one PC per store. Every counter, phone and tablet on the shop Wi-Fi opens it in a
browser through a single address: Nginx serves the app and forwards `/api`, `/api/ai` and
`/socket.io`, so no other port has to be reachable. The only connection that leaves the store is the
outbound HTTPS link to InvyoX Cloud.

```mermaid
graph TB
    subgraph Browser["Browsers on the shop Wi-Fi · counters, phones, tablets · React 19 + Vite SPA"]
        Scanner["USB / Bluetooth /<br/>camera scanning"]
        Voice["Voice Assistant<br/>(browser speech recognition)"]
        Pages["Pages: Billing, Inventory, Orders, Schemes,<br/>Accounting, Reports, Settings, Support, Add-ons"]
        Redux["Redux Toolkit store"]
        Axios["Axios client"]
        SockC["Socket.IO client"]
        Scanner --> Pages
        Voice --> Pages
        Pages --> Redux --> Axios
        Pages --> SockC
    end

    Nginx["Nginx web server · :5173 HTTP · :5443 HTTPS (local CA)<br/>serves the SPA · proxies /api, /api/ai, /socket.io"]

    subgraph Backend["Backend API · Express + TypeScript · :5001"]
        Gate["JWT auth · role permissions ·<br/>feature switches · licence gate"]
        Routes["REST routes"]
        Services["Ledger · GST · pricing · schemes"]
        Assistant["Assistant:<br/>NLU rules + tools"]
        Plugins["Add-ons in<br/>QuickJS sandbox"]
        SockS["Socket.IO server<br/>(live sync)"]
        Connector["InvyoX connector: licence,<br/>signed commands, diagnostics"]
        Gate --> Routes
        Routes --> Services
        Routes --> Assistant
        Routes --> Plugins
        Routes --> SockS
        Routes --> Connector
    end

    subgraph AI["AI Service · FastAPI · :8000"]
        Intent["Intent classifier<br/>(NumPy, self-trained)"]
        Analytics["Trends · forecasts · seasonal demand ·<br/>customer insights · recommendations"]
    end

    Mongo[("MongoDB 7.0<br/>invento database")]
    Twilio["Twilio<br/>SMS / WhatsApp"]

    subgraph Cloud["InvyoX Cloud · hosted by InvyoX · :7001"]
        Bridge["Connector API: Software IDs,<br/>licences, tickets, commands"]
        Console["Support Console: stores, inbox,<br/>CRM, releases"]
        CloudDB[("invyox_cloud<br/>database")]
        Bridge --> CloudDB
        Console --> CloudDB
    end

    Agents["InvyoX support staff"]
    Claude["Claude API<br/>(optional ticket classifier)"]

    Axios -->|/api · /api/ai| Nginx
    SockC <-->|/socket.io| Nginx
    Nginx -->|/api · /socket.io| Gate
    Nginx -->|/api/ai| Analytics
    Assistant -->|/api/ai/intent| Intent
    Services --> Mongo
    Analytics --> Mongo
    Intent -.->|staff feedback for retraining| Mongo
    Routes -->|campaigns| Twilio
    Connector -->|outbound HTTPS only: heartbeats,<br/>licence, tickets, commands| Bridge
    Agents --> Console
    Console -.-> Claude
```

| Service | Port / Protocol | Tech Stack |
|---------|-----------------|-----------|
| **Web server** | `5173` (HTTP)<br>`5443` (HTTPS) | Nginx serving the built SPA; proxies `/api`, `/api/ai`, `/socket.io`; local certificate authority for phones (`frontend/tls/`, `scripts/setup-https.sh`) |
| **Frontend** | via the web server (Vite dev server `5173` in development) | React 19, Vite 8, TypeScript, Redux Toolkit, React Router, Recharts, Lucide icons, ZXing camera scanning, Socket.IO client |
| **Backend** | `5001` | Node.js 20, Express 4, TypeScript, Mongoose 8, JWT + bcryptjs, Socket.IO, bwip-js (barcodes), Twilio, SheetJS (Excel), Multer, QuickJS (add-on sandbox) |
| **AI Service** | `8000` | Python 3.11, FastAPI, PyMongo, NumPy (intent classifier written from scratch, trained at build time) |
| **Database** | `27017` | MongoDB 7.0 (`invento`; InvyoX Cloud uses its own `invyox_cloud`) |
| **InvyoX Cloud** | `7001` | Node.js 20, Express, TypeScript, Mongoose, Zod; Ed25519-signed commands; optional Claude classifier. Hosted by InvyoX (compose profile `support-cloud` for local development) |

In development (`docker-compose.yml`) the API, AI service and MongoDB ports are also published on the
host. In a store install (`installer/docker-compose.yml`) only the web server is reachable.

### 1.2 Delivery pipeline

```mermaid
graph LR
    Dev["Developer branch"] -->|push| CI["CI: typecheck, build,<br/>tests, Docker builds"]
    Dev -->|push| Sec["Security: secret scan,<br/>dependency audit, Semgrep"]
    CI & Sec --> PR["Pull request → main"]
    PR -->|green CI on main| CD["CD: build images<br/>linux/amd64 + linux/arm64"]
    CD --> GHCR[("GitHub Container Registry<br/>ghcr.io/jasshroff/invento-*")]
    CD --> Rel["Release workflow:<br/>Windows & Mac packages"]
    Rel --> GHRel["GitHub Release<br/>v&lt;date&gt;-&lt;sha&gt;"]
    GHRel -->|technician downloads| Store["Store PC: Install InVenTO<br/>(Docker Desktop)"]
    GHCR -->|pulls images, token with read:packages| Store
```

Offline packages bundle the images so the store PC needs no registry access. Kubernetes manifests
generated by Docker Compose Bridge live in `bridge/`.

---

## 2. Project File Structure

```
InVenTO---AI-Powered-ERP-and-Inventory-System/
├── README.md                      # Project overview, Docker quick start, feature guide
├── SECURITY.md                    # Security policy & how to report vulnerabilities
├── .env.example                   # Environment variable template (copy to .env)
├── .gitattributes                 # Line endings: CRLF for Windows .cmd, LF for shell scripts
├── docker-compose.yml             # Full-stack development orchestration (profile support-cloud adds InvyoX Cloud)
├── futureplan.md                  # Roadmap notes
├── CLAUDE_SUPPORT_CONSOLE_ACTION_PLAN.md, INVYOX_CRM_INTEGRATION_PLAN.md,
├── GAP_ANALYSIS_PROMPT.md, INVYOX_SUPPORT_CONSOLE_LOOP_PROMPT.md   # Planning documents
│
├── .antigravity/
│   ├── AGENTS.md                  # Multi-agent collaboration framework
│   ├── GEMINI.md                  # Gemini-specific agent instructions
│   ├── rules.md                   # Antigravity agent rules
│   ├── skills.md                  # Agent skills
│   └── walkthrough.md             # This architecture walkthrough
│
├── .github/
│   ├── workflows/
│   │   ├── ci.yml                 # Lint, type-check, tests and Docker builds for every service
│   │   ├── security.yml           # Secret scan, dependency audit, Semgrep code scan
│   │   ├── cd.yml                 # On green CI on main: publish multi-arch images to ghcr.io, then release
│   │   └── release.yml            # Windows / Mac installer packages attached to a GitHub Release
│   ├── rulesets/                  # Branch rules as code (main-protection.json, all-branches.json)
│   ├── dependabot.yml             # Dependency update schedule
│   └── pull_request_template.md
│
├── docs/
│   ├── CI_CD.md                   # Pipelines, published images, releases, branch rules
│   ├── INVYOX_SUPPORT.md          # Store ↔ InvyoX support connector
│   └── INVYOX_CONSOLE.md          # InvyoX Support Console platform
│
├── scripts/
│   ├── setup-https.sh             # Local SSL certificates for phone/tablet camera scanning
│   └── apply-branch-rules.sh      # Applies .github/rulesets to the GitHub repository
│
├── installer/                     # Store installers (run published images; no source shipped)
│   ├── README.md                  # Technician guide: requirements, install, update, backup, restore
│   ├── package.sh                 # Builds InVenTO-<sha>-windows.zip / -mac.zip (optionally offline)
│   ├── docker-compose.yml         # Store stack using ghcr.io images; only the web server is exposed
│   ├── windows/
│   │   ├── Install InVenTO.cmd, Backup now.cmd, Restore a backup.cmd, Update HTTPS address.cmd
│   │   └── scripts/               # install.ps1, backup.ps1, restore.ps1, setup-https.ps1,
│   │                              # admin-tasks.ps1 (Docker Desktop + firewall, UAC), common.ps1
│   └── mac/
│       ├── Install InVenTO.command, Backup now.command, Restore a backup.command, Update HTTPS address.command
│       └── scripts/               # install.sh, backup.sh, restore.sh, setup-https.sh, common.sh
│
├── bridge/                        # Kubernetes manifests generated by Docker Compose Bridge
│   ├── base/                      # Deployments, Services, PVCs, network policy, kustomization
│   └── overlays/desktop/          # Docker Desktop overrides (LoadBalancer, hostpath storage)
│
├── database/
│   └── init.sql                   # Legacy SQL schema (not used: the app runs on MongoDB)
├── test-support/
│   └── mongod.ts                  # Throwaway mongod for backend and cloud tests
│
├── frontend/                      # React 19 SPA (Vite)
│   ├── Dockerfile                 # Build with Node, serve with Nginx
│   ├── nginx.conf                 # HTTP :80 and HTTPS :443 servers
│   ├── invento-locations.conf     # Proxies /api, /api/ai, /socket.io; SPA fallback; CA download
│   ├── tls/10-invento-tls.sh      # Container start: creates the local CA and server certificate
│   ├── index.html, vite.config.ts, eslint.config.js, tsconfig*.json, package.json
│   ├── public/
│   │   ├── secure.html            # Phone setup page: install the store's CA certificate
│   │   └── favicon.svg, icons.svg
│   ├── test/
│   │   └── supportTabs.test.ts
│   └── src/
│       ├── main.tsx               # Application entry point
│       ├── App.tsx                # Routing, setup guards, layout wrapper
│       ├── index.css, App.css     # Dark-gold design system & tokens
│       ├── assets/                # hero.png, logos
│       ├── services/
│       │   └── api.ts             # Axios client for the API (/api) and AI service (/api/ai)
│       ├── components/
│       │   ├── Layout/            # Topbar, Sidebar (role-aware, badge indicators)
│       │   ├── settings/
│       │   │   └── CustomizeSections.tsx # Modular settings tab editors
│       │   ├── CameraScanner.tsx  # In-browser live camera barcode/HUID scanner
│       │   ├── VoiceAssistant.tsx # Voice commands & natural-language ERP queries
│       │   ├── InvoiceDocument.tsx# Printable invoice layout
│       │   ├── PaymentsEditor.tsx # Split payments (Cash, Card, UPI, Udhaar)
│       │   ├── UpiQr.tsx          # Dynamic UPI payment QR
│       │   ├── TagCard.tsx        # Jewellery tag preview with barcode
│       │   ├── PageSize.tsx       # Thermal & A4/A5 print formats
│       │   ├── StoreForm.tsx      # Store details form (setup wizard & settings)
│       │   └── storeFormUtils.ts
│       ├── hooks/
│       │   ├── useBarcodeScanner.ts# USB/Bluetooth laser scanner listener
│       │   ├── useSettings.ts     # Store branding & configuration loader
│       │   └── useLive.ts         # Socket.IO live updates between counters
│       ├── pages/
│       │   ├── Login.tsx          # Sign-in with role redirect
│       │   ├── SetupWizard.tsx    # First-run onboarding (InvyoX Software ID, store, owner)
│       │   ├── Dashboard.tsx      # KPIs, metal rates, quick actions, charts
│       │   ├── Inventory.tsx      # Stock with HUID, purity, stone weights
│       │   ├── Billing.tsx        # POS counter billing (Gold, Silver, Mixed, Approval)
│       │   ├── Orders.tsx         # Custom orders & karigar tracking
│       │   ├── Purchases.tsx      # Supplier invoices & raw metal purchases
│       │   ├── Schemes.tsx        # Gold savings / chit fund plans
│       │   ├── StockAudit.tsx     # Physical scan reconciliation
│       │   ├── Customers.tsx      # CRM, loyalty, purchase history, Excel import/export
│       │   ├── Tags.tsx           # Batch barcode label printing
│       │   ├── Accounting.tsx     # Daybook, cashbook, P&L
│       │   ├── Reports.tsx        # GSTR-1, stock valuation, salesperson analytics
│       │   ├── Analytics.tsx      # AI trends & seasonal demand forecasts
│       │   ├── Messaging.tsx      # SMS / WhatsApp campaigns
│       │   ├── Staff.tsx          # Employees & access control
│       │   ├── Settings.tsx       # Branding, rates, policies, print formats
│       │   ├── Support.tsx        # InvyoX support: chat/tickets, support sessions
│       │   ├── AddOns.tsx         # Store-specific add-ons (sandboxed)
│       │   ├── InvoicePrint.tsx   # Print view for sales & approvals
│       │   └── OrderPrint.tsx     # Order confirmation receipt
│       ├── store/
│       │   ├── index.ts           # Redux Toolkit store
│       │   └── slices/            # auth, billing, customer, dashboard, inventory, live, settings, staff
│       └── utils/
│           ├── invoice.ts, payments.ts, upi.ts   # Billing helpers
│           ├── business.ts        # Client-side format checks (GSTIN, PAN…)
│           ├── scanFeedback.ts    # Scan beeps & haptics
│           ├── deviceReport.ts    # Per-device facts for support diagnostics
│           ├── supportTabs.ts     # Safe ?tab= parsing for the Support page
│           └── theme.ts
│
├── backend/                       # Express + TypeScript API (port 5001)
│   ├── Dockerfile, package.json, tsconfig.json
│   ├── scripts/
│   │   ├── freshStart.js          # Full database wipe & admin re-seed
│   │   ├── seedAdmin.ts, seedAdmin.js # Admin user seeder
│   │   ├── clearDB.js             # Clear collections
│   │   └── diagnoseAuth.js        # Sign-in troubleshooting
│   ├── test/                      # e2e-support, item-types, plugins, repair, support tests
│   └── src/
│       ├── index.ts               # Server entry point, /api/health, Socket.IO server
│       ├── config/db.ts           # MongoDB connection
│       ├── middleware/
│       │   ├── auth.ts            # JWT authentication & role checks
│       │   └── errorHandler.ts
│       ├── assistant/
│       │   ├── nlu.ts             # Natural-language parser & intent dispatcher
│       │   └── tools.ts           # Tool registry (stock queries, invoices, rates)
│       ├── services/
│       │   ├── ledger.ts          # Double-entry ledger posting
│       │   └── schemes.ts         # Savings scheme logic
│       ├── models/                # Activity, Counter, Customer, Inventory, Invoice, Journal, Message,
│       │                          # Order, Purchase, Scheme, Settings, StockAudit, Tag, User
│       ├── routes/
│       │   ├── auth.ts, inventory.ts, billing.ts, orders.ts, purchases.ts,
│       │   ├── schemes.ts, audits.ts, customers.ts, tags.ts, accounting.ts,
│       │   ├── reports.ts, dashboard.ts, messaging.ts, staff.ts, settings.ts,
│       │   ├── assistant.ts       # Voice/text assistant endpoint
│       │   ├── support.ts         # InvyoX support as the owner sees it (tickets, sessions)
│       │   └── plugins.ts         # Installed add-ons: list, run reports & dashboard figures
│       ├── support/               # InvyoX Cloud connector (outbound only)
│       │   ├── connector.ts       # The store's link to InvyoX Cloud
│       │   ├── protocol.ts        # Protocol shared with cloud/src/protocol.ts
│       │   ├── licence.ts         # Licence enforcement
│       │   ├── commands.ts        # Remote command engine (signed, owner-approved)
│       │   ├── diagnostics.ts     # Software diagnostic reports
│       │   ├── repair.ts          # Read-only repair checks (incl. backup.verify)
│       │   ├── crypto.ts          # AES-256-GCM sealing of connector secrets
│       │   ├── outbox.ts          # Queued messages to the cloud
│       │   └── models.ts          # Local support records
│       ├── plugins/               # Store add-ons
│       │   ├── sandbox.ts         # QuickJS (WebAssembly) sandbox
│       │   ├── handlers.ts        # Add-on lifecycle as remote commands / owner actions
│       │   ├── datasets.ts        # Read-only data projections given to add-ons
│       │   └── models.ts
│       └── utils/
│           ├── pricing.ts         # Weight, purity, stone, making charge calculations
│           ├── gst.ts             # Indian GST rules & tax splits
│           ├── validation.ts      # GSTIN / state code validation
│           ├── scan.ts            # Barcode parsing & normalisation
│           ├── realtime.ts        # WebSocket event dispatch
│           ├── settings.ts        # Settings access helpers
│           └── storeConfig.ts     # Default store configuration & feature toggles
│
├── ai-service/                    # Python FastAPI microservice (port 8000)
│   ├── Dockerfile                 # Trains the intent model at build time
│   ├── requirements.txt
│   ├── main.py                    # Analytics endpoints: trends, insights, forecasts, recommendations
│   ├── jewellery_service.py       # Live metal prices & rate prediction (standalone module)
│   └── intent/                    # Self-trained intent classifier (no external AI)
│       ├── dataset.py             # Training corpus for jewellery-store queries
│       ├── model.py               # Small NumPy neural network written from scratch
│       └── train.py               # Training script
│
└── cloud/                         # InvyoX Cloud: support bridge + Support Console (port 7001)
    ├── Dockerfile, package.json, tsconfig.json
    ├── public/                    # Support Console web app
    │   ├── index.html, css/console.css
    │   └── js/                    # app.mjs, core.mjs, router.mjs,
    │                              # views/ (admin, crm, inbox, product, stores)
    ├── scripts/
    │   ├── createAgent.ts         # Create / reset a console account
    │   ├── resetMfa.ts            # Break-glass: turn off two-step sign-in
    │   └── db.ts                  # Maintenance-script DB connection
    ├── test/                      # classify, cloud, console, router tests
    └── src/
        ├── index.ts, app.ts       # Server entry point & Express app
        ├── context.ts, http.ts, console-kit.ts # Shared context, errors, console middleware
        ├── protocol.ts            # Connector protocol (shared with the store)
        ├── signing.ts             # Ed25519 key that signs remote commands
        ├── softwareId.ts          # Unique Software IDs (e.g. IX48213)
        ├── secrets.ts             # AES-256-GCM sealing of secrets at rest
        ├── permissions.ts         # Console roles → permissions
        ├── openapi.ts             # OpenAPI 3.1 for the console API
        ├── models.ts, models-ops.ts, models-crm.ts # Stores/licences, operations, CRM data
        ├── classify.ts            # Support message → ticket fields (keywords)
        ├── classify-claude.ts     # Optional Claude-backed classifier (TICKET_CLASSIFIER=claude)
        ├── copilot.ts             # Agent assist: suggested replies citing KB articles
        ├── sla.ts                 # Support SLAs
        ├── attachments.ts         # Ticket attachments
        ├── crm/                   # events.ts (outbox), health.ts (account health),
        │                          # integrations.ts (external CRMs), policy.ts (object-level access)
        └── routes/
            ├── connector.ts       # API for store connectors
            ├── console.ts         # Stores, Software IDs, plan codes
            ├── staff.ts           # Console sign-in, TOTP, sessions, staff accounts
            ├── inbox.ts           # Support inbox: queues, SLAs, notes, macros
            ├── crm.ts             # CRM inside the console
            ├── product.ts         # Product intelligence & knowledge base
            ├── ops.ts             # Metrics, alerts, command-failure analytics
            └── releases.ts        # Versioned releases on internal / beta / stable channels
```

---

## 3. Core Modules & Functionality

### 3.1 Setup Wizard & Store Customization
- **First-Run Guard**: a database with no users and `setup_completed` false sends everyone to the
  wizard (`/setup`); on an existing install the wizard opens for an admin (without the account step).
- **Wizard steps**: InvyoX **Software ID + PIN** (verified with InvyoX Cloud; skipped only with
  `INVYOX_LICENCE_REQUIRED=false`) → edition → store identity → metals, rates & numbering → bank/UPI
  & invoice terms → permissions (InvyoX connection and licence terms, diagnostics, add-ons,
  camera/microphone) → owner account.
- **Store Configuration (`/settings`)**:
  - **Identity**: business name, tagline, logo, BIS registration, owner info.
  - **Taxation**: GSTIN, state code, jewellery GST (default 3%), repair GST (default 18%).
  - **Metal Rates**: daily rate board (Gold 24K/22K/18K/14K, Silver, Platinum), also editable from the dashboard.
  - **Numbering Prefixes**: invoices (`INV`), approvals (`APR`), optional silver invoice/approval
    prefixes (default `<gold prefix>-S`), tags (`TAG`), item codes (`IT`), customer codes (`CUST`).
  - **Banking & UPI**: account number, IFSC, branch, dynamic UPI QR.
  - **Invoice design, billing rules, roles & permissions, features, tags, messages, appearance**
    (see README → *Make it yours*). Changes reach every counter within seconds.

### 3.2 Inventory & Barcode Tracking
- **Item Categories**: Gold, Silver, Diamond, Platinum (stones recorded per piece with their weights).
- **Weight Accounting**: gross weight, stone deduction, net weight, purity, hallmark unique ID (HUID).
- **Making Charges**: per gram, fixed amount or percentage, plus wastage / value-addition %.
- **Barcode & Tag Printing**: Code128 via `bwip-js`; tag size, layout and content set in Settings → Tags.
- **Lookup by scan**: barcode, item code, HUID or tag number (`GET /api/inventory/lookup`) — finds the
  piece whether in stock, sold or out on approval.

### 3.3 POS Billing & Approvals
- **Bill types**: tax invoice (`sale`) or try-at-home **approval note** (`approval`), for gold, silver
  or mixed metals, each with its own numbering.
- **Pricing**: weight × today's rate for the purity, wastage/VA, making, stones; salespeople can't
  bill below today's rate or beyond their discount limit.
- **Split Payments**: cash, card, UPI, bank transfer, cheque, scheme redemption, order advance, and
  credit (udhaar) settled later with receipts.
- **Old gold / silver exchange**: by touch % with melting deduction, deducted from the bill.
- **Approval Workflow**: convert an approval note to a sale or return the pieces to stock.
- **Cancellations**: owner only; reverse stock and post a credit note.
- **Printing**: Classic, Modern, Minimal or 80 mm thermal layouts, A4/A5, 1–3 labelled copies, UPI QR.

### 3.4 Custom Orders, Repairs & Karigar Workflow
- **Order Types**: `repair` and `custom`.
- **Order Lifecycle**: `received` → `at_karigar` → `in_progress` → `ready` → `delivered` (or `cancelled`).
- **Karigar Tracking**: artisan assignment and due dates; advances recorded against the order and
  adjusted on delivery; a finished custom piece goes into stock, ready to bill.
- **Printing** (`/order/:id`): repair receipt / job card, order booking slip, repair tax invoice.

### 3.5 Physical Stock Count & Camera Scanning
- **Counts**: a manager starts a count for all stock or one metal / counter; every counter scans
  together and progress updates live.
- **Scan results**: `found`, `duplicate`, `unknown`, `sold`, `on_approval`, `deleted`, `out_of_scope`
  — with sound and vibration feedback. Each piece counts once even if two counters scan it.
- **Completion**: freezes the result; pieces not scanned are reported missing with weight and value at
  today's rate, exportable as CSV. Stock is never changed automatically.
- **Scanning**: USB/Bluetooth scanners anywhere on the page, or the camera on phones/tablets over HTTPS (`:5443`).

### 3.6 Gold Savings Schemes
- **Amount schemes**: fixed monthly instalment; at maturity the store adds a bonus (instalments,
  percent or none — e.g. "pay 11, we pay the 12th").
- **Weight schemes**: each instalment buys gold grams at that day's 22K rate; the grams are redeemed
  at the current rate.
- **Limits & redemption**: at most 12 months (so they aren't public deposits); instalments are tracked
  per enrolment and the total is redeemed against a bill.

### 3.7 Accounting & GST
- **Double entry**: every bill, receipt, purchase, old-gold deal, expense, bank deposit and
  cancellation posts a balanced voucher (`backend/src/services/ledger.ts`).
- **Books & statements**: day book, ledgers (cash, bank, parties), trial balance, P&L, financial
  position, customer & supplier outstanding; manual expense, contra and capital vouchers.
- **GST**: CGST+SGST or IGST by place of supply, HSN 7113/7114/7118, credit notes on cancellation,
  GSTR-1 (B2B, B2CL, B2CS, HSN, CDN) with CSV export, GSTR-3B with input-tax-credit set-off.
- **Compliance guards**: cash ≥ ₹2 lakh per bill blocked (Sec 269ST), PAN above ₹2 lakh (Rule 114B),
  warnings for gold without HUID and cash expenses above ₹10,000 (Sec 40A(3)).

### 3.8 Purchases & Old Metal
- **Suppliers & bills**: supplier bills with input tax credit and supplier payments.
- **Old metal**: URD old-gold purchases with seller identity; old-metal stock tracked as melted / sent
  to refinery.

### 3.9 Customers, Messaging & Reports
- **Customers**: profiles with PAN/Aadhaar, loyalty points, purchase history and statements; Excel
  import/export.
- **Messaging**: SMS / WhatsApp campaigns to customer segments from editable templates (`{name}`,
  `{store}`, `{gold_rate}`…); sent through Twilio when configured, otherwise simulated.
- **Reports**: sales register (CSV), stock valuation at today's rates, staff performance, customer
  statements.

### 3.10 AI Assistant & Predictive Intelligence
- **Voice & Chat Assistant**: the browser's speech recognition turns speech into text; the backend
  asks the AI service's intent classifier (22 intents, English/Hinglish/Hindi) what is meant, pulls
  numbers, dates, names and metals out with rules (`assistant/nlu.ts`) and answers from the database
  with role checks (e.g. *"cash in hand"*, *"aaj ki sale"*, *"kitna 22K stock hai"*).
- **Self-trained model**: trained from scratch at image build on ~7,000 generated phrasings; uncertain
  answers offer "Did you mean…", and staff choices retrain it in the background.
- **Analytics** (`/analytics`): sales trends, inventory insights (fast-moving vs slow / aged stock),
  customer insights, revenue forecast, seasonal demand around Akshaya Tritiya, wedding seasons,
  Dhanteras & Diwali, and reorder recommendations.

### 3.11 Roles, Security & Multi-Counter Sync
- **Roles**: Owner (everything), Manager, Salesperson; each permission adjustable in Settings → Roles,
  and whole modules can be switched off (they disappear from the menu and the API).
- **Sessions**: JWT sign-in; deactivation, role change or password reset applies to open sessions
  immediately; repeated wrong passwords lock that login for 15 minutes.
- **Multi-counter**: stock is reserved atomically (two counters can't sell the same piece), dues can't
  be collected twice, and every change is broadcast over Socket.IO so other screens refresh and show
  who did what.

### 3.12 InvyoX Support, Licence & Add-ons
- **Connector** (`backend/src/support/`): outbound-only HTTPS link to InvyoX Cloud; heartbeats carry
  software and health facts, never customer or business records.
- **Licence**: the Software ID claimed in setup gives a signed licence lease (30 days) renewed on every
  check-in. Without a valid licence, or when InvyoX suspends the store, the API answers 423 except
  sign-in, settings and Support.
- **Support**: chat that becomes tracked tickets; owner-started **Support Sessions** with a one-time
  code and a chosen scope; every remote command is Ed25519-signed, checked against the owner's
  approval, recorded in Support → History and can be rolled back.
- **Add-ons**: store-specific reports and dashboard figures written by InvyoX, approved by the owner,
  run in a QuickJS sandbox with read-only data projections; can be disabled or removed.
- **InvyoX Cloud** (`cloud/`): issues Software IDs and licences, and runs the Support Console —
  stores, support inbox with SLAs and macros, CRM with account health, product feedback, and release
  channels — with role-based permissions and TOTP sign-in.

### 3.13 Store Installation, Backups & Updates
- **Installer** (`installer/`): Windows and Mac packages from GitHub Releases install Docker Desktop if
  needed, write per-store secrets, pull or load the images, set up HTTPS and the firewall, and add a
  desktop shortcut.
- **Backups**: daily at 21:00 (`backups/`, newest 30 kept, optional copy folder), **Backup now** and
  **Restore a backup** launchers.
- **Updates & rollback**: run a newer package's installer (it backs up first); run the previous one
  to roll back.

---

## 4. API Endpoints Reference

All routes need a signed-in user (JWT) except sign-in and the public settings. What each role may do
is set under **Settings → Roles**; modules switched off under **Settings → Features** answer 403.
While the licence isn't active (or the store is suspended), everything except `/api/health`,
`/api/auth/*`, public settings, setup, reading settings and `/api/support/*` answers 423.

### Backend REST API (`:5001`, also `/api` on the web address)

| Module | Routes |
|--------|--------|
| **Auth** `/api/auth` | `POST /login`, `POST /register`, `GET /me`, `PUT /password` |
| **Settings** `/api/settings` | `GET /public`, `POST /public/recheck`, `GET /`, `PUT /`, `PUT /rates`, `POST /setup/software-id`, `POST /setup` |
| **Dashboard** `/api/dashboard` | `GET /stats`, `GET /monthly-sales` |
| **Inventory** `/api/inventory` | `GET /`, `POST /`, `GET /lookup` (scan), `GET /alerts/active`, `GET /:id`, `PUT /:id`, `DELETE /:id`, `GET /:id/barcode` |
| **Billing** `/api/billing` | `GET /`, `POST /`, `GET /:id`, `POST /:id/payments`, `PUT /:id/convert` (approval → sale), `PUT /:id/return`, `PUT /:id/cancel` |
| **Customers** `/api/customers` | `GET /`, `POST /`, `GET /:id`, `PUT /:id`, `DELETE /:id`, `GET /export`, `POST /import` |
| **Orders** `/api/orders` | `GET /`, `POST /`, `GET /:id`, `POST /:id/advance`, `PUT /:id/status`, `POST /:id/deliver`, `POST /:id/cancel`, `POST /:id/stock` |
| **Purchases** `/api/purchases` | `GET`/`POST /suppliers`, `PUT /suppliers/:id`, `GET`/`POST /bills`, `POST /bills/:id/payments`, `GET`/`POST /old-metal`, `PUT /old-metal/:id/status` |
| **Schemes** `/api/schemes` | `GET`/`POST /plans`, `PUT /plans/:id`, `GET`/`POST /enrollments`, `GET /enrollments/:id`, `POST /enrollments/:id/installments`, `POST /enrollments/:id/close` |
| **Stock audits** `/api/audits` | `GET /`, `POST /`, `GET /:id`, `POST /:id/scan`, `DELETE /:id/scans/:scanId`, `POST /:id/complete`, `POST /:id/cancel`, `GET /:id/export.csv` |
| **Accounting** `/api/accounting` | `GET /meta`, `/daybook`, `/ledger/:account`, `/trial-balance`, `/pnl`, `/position`, `/outstanding`, `/vouchers`; `POST /expense`, `/contra`, `/capital`; `DELETE /vouchers/:id`; GST: `GET /gst/gstr1`, `/gst/gstr1.csv`, `/gst/gstr3b` |
| **Reports** `/api/reports` | `GET /sales-register`, `/stock-valuation`, `/staff-performance`, `/customer-statement/:id` |
| **Tags** `/api/tags` | `GET /`, `POST /generate`, `PUT /print`, `PUT /:id/print`, `DELETE /:id` |
| **Messaging** `/api/messaging` | `GET /`, `POST /`, `GET /:id`, `GET /segments/list`, `GET /templates/list` |
| **Staff** `/api/staff` | `GET /`, `GET /:id`, `PUT /:id`, `PUT /:id/password`, `DELETE /:id` |
| **Assistant** `/api/assistant` | `GET /status`, `POST /query`, `POST /feedback` |
| **Support** `/api/support` | Connection: `GET /status`, `POST /connect`, `POST /enroll`; tickets: `GET /tickets`, `POST /tickets/messages`, `POST /tickets/:id/attachments`, `GET /help`; sessions & commands: `GET`/`POST /sessions`, `POST /sessions/:id/revoke`, `GET /commands`, `POST /commands/:id/approve`, `/reject`; history: `GET /audit`, `POST /audit/:id/rollback`; `PUT /consents`, `PUT /preferences`, `POST /device`, `POST /client-errors` |
| **Add-ons** `/api/plugins` | `GET /`, `GET /widgets`, `POST /:id/reports/:report`, `POST /:id/enabled`, `DELETE /:id` |
| **Health** | `GET /api/health` (database status; used by Docker health checks) |

### AI Microservice REST API (`:8000`, also `/api/ai` on the web address)

| Route | Method | Description |
|-------|--------|-------------|
| `/api/ai/health` | GET | Service and model status |
| `/api/ai/intent` | POST | Intent classification for assistant questions |
| `/api/ai/intent/info` | GET | Model details (intents, accuracy, training time) |
| `/api/ai/intent/feedback` | POST | Staff's "Did you mean…" choices, used for retraining |
| `/api/ai/sales-trends` | GET | Sales velocity and top-performing categories |
| `/api/ai/inventory-insights` | GET | Dead stock and fast-moving item analysis |
| `/api/ai/customer-insights` | GET | Customer buying patterns |
| `/api/ai/revenue-forecast` | GET | Revenue projection |
| `/api/ai/seasonal-demand` | GET | Festival and wedding-season demand curves |
| `/api/ai/recommendations` | GET | Reordering and metal allocation suggestions |

InvyoX Cloud's console API is documented in [docs/INVYOX_CONSOLE.md](../docs/INVYOX_CONSOLE.md) and
the store connector protocol in [docs/INVYOX_SUPPORT.md](../docs/INVYOX_SUPPORT.md).

---

## 5. How to Run & Operate

### Option A: Docker Full-Stack (Recommended)
```bash
cp .env.example .env             # set JWT_SECRET; INVYOX_LICENCE_REQUIRED=false to try it without InvyoX
docker compose up -d --build     # MongoDB, backend, AI service, web server
# add --profile support-cloud to also run a local InvyoX Cloud (console: http://localhost:7001/console/)
```
Open http://localhost:5173 (phones: `https://<IP>:5443` after Option C).

### Option B: Local Development
```bash
# 1. MongoDB 7.0 running locally (port 27017)

# 2. Backend (port 5001) — backend/.env needs MONGO_URI, PORT=5001, JWT_SECRET,
#    and INVYOX_LICENCE_REQUIRED=false unless you also run InvyoX Cloud
cd backend && npm install && npm run dev

# 3. AI Service (port 8000) — same JWT_SECRET as the backend
cd ai-service && pip install -r requirements.txt && python -m intent.train
MONGO_URI=mongodb://localhost:27017/invento JWT_SECRET=<same> uvicorn main:app --port 8000 --reload

# 4. Frontend (port 5173) — Vite proxies /api, /api/ai and /socket.io
cd frontend && npm install && npm run dev
```

### Option C: Mobile Camera Scanning over HTTPS
To enable mobile phone/tablet camera barcode scanning on your local network:
```bash
# Auto-detects local IP, configures SSL certificates, and binds port 5443
./scripts/setup-https.sh
```

### Option D: Store install (Windows / Mac)
Download `InVenTO-<version>-windows.zip` or `-mac.zip` from the repository's GitHub Releases (made
by CD for every `main` build), unzip on the store's main PC and run **Install InVenTO**. See
[installer/README.md](../installer/README.md).

---

## 6. Database Reset & Maintenance

### Nuclear Reset (Fresh Start)
To completely drop all collections and re-seed a single clean admin user:
```bash
node backend/scripts/freshStart.js
```

### Development Login
A new database opens the setup wizard, which creates the owner's account. `freshStart.js` and
`backend/scripts/seedAdmin.ts` instead seed a development admin:
- **Email**: `admin@invento.com`
- **Password**: `admin123` (change it before using the database for anything real)
- **Role**: `admin`

---

*Walkthrough maintained for InVenTO codebase. Keep this document updated whenever new models, routes, or services are introduced.*
