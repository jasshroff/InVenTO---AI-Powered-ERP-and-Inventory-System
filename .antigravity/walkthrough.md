# InVenTO — Complete Project Walkthrough

> **AI-Powered ERP & Inventory System** for *Jewellery Stores & Multi-Metal Retailers*

---

## 1. System Architecture Overview

```mermaid
graph TB
    subgraph Client["Frontend · React 19 + Vite 8"]
        UI[Pages & Modals]
        StoreWiz[Setup Wizard & Settings]
        VoiceUI[Voice Assistant]
        Scanner[Camera & Barcode Scanner]
        Redux[Redux Toolkit Store]
        API[Axios API Layer]
        Socket[Socket.IO Client & Live Sync]
    end

    subgraph Backend["Backend · Node/Express + TypeScript"]
        Routes[REST API Routes]
        Assistant[NLU Assistant & Tool Registry]
        Services[Ledger, Schemes, Realtime Services]
        Middleware[Auth, Role & Error Middleware]
        Models[Mongoose Models & Atomic Counters]
        SocketSrv[Socket.IO Server]
    end

    subgraph AI["AI Service · Python FastAPI"]
        Intent[Intent Classifier & Dataset]
        Trends[Sales Trends & Insights]
        Forecast[Revenue Forecast]
        Seasonal[Seasonal Demand & Indian Festivals]
        Recs[Smart Recommendations]
    end

    subgraph Data["Data Layer"]
        Mongo[(MongoDB 7.0)]
    end

    UI --> Redux --> API
    Scanner --> UI
    VoiceUI --> Assistant
    API -->|REST :5001| Routes
    Socket <-->|WebSocket| SocketSrv
    Routes --> Services --> Models --> Mongo
    Assistant -->|REST :8000| Intent
    API -->|REST :8000| AI
    AI --> Mongo
```

| Service | Port / Protocol | Tech Stack |
|---------|-----------------|-----------|
| **Frontend** | `5173` (HTTP)<br>`5443` (HTTPS) | React 19, Vite 8, TypeScript, Redux Toolkit, Recharts, Lucide React, Socket.IO Client, HTML5 Camera Scanner |
| **Backend** | `5001` | Express 4, TypeScript, Mongoose 8, JWT, bcryptjs, Socket.IO, bwip-js (barcodes), Twilio, XLSX |
| **AI Service** | `8000` | FastAPI, PyMongo, NumPy (intent classifier written from scratch, trained at build time) |
| **Database** | `27017` | MongoDB 7.0 (Docker / Local) |
| **HTTPS Bridge** | `5443` | Nginx + Local CA (`scripts/setup-https.sh`) for mobile camera scanning |
| **InvyoX Cloud** | `7001` | Express, TypeScript, Mongoose, Zod — support bridge, Support Console, CRM, Software IDs & licences (hosted by InvyoX; compose profile `support-cloud` locally) |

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

### 3.1 Setup Wizard & Multi-Store Customization
- **First-Run Guard**: If `settings.setup_completed` is false, the application automatically redirects authenticated admins to the onboarding wizard (`/setup`).
- **Store Configuration (`/settings`)**:
  - **Identity**: Business name, tagline, logo, BIS hallmark mark, owner info.
  - **Taxation**: GSTIN, state code, jewellery GST (3%), repair GST (18%).
  - **Metal Rates**: Live daily rate board (Gold 24K/22K/18K/14K, Silver, Platinum).
  - **Counter Policies**: Max salesperson/manager discounts, Section 269ST cash limits (₹2 Lakh rule), credit sales toggle.
  - **Numbering Prefixes**: Customizable prefixes for Invoices (`INV`), Approvals (`APR`), Silver Invoices, Tags (`TAG`), Item Codes (`IT`), and Customer Codes (`CUST`).
  - **Banking & UPI**: Account number, IFSC, Branch, dynamic UPI QR generation.

### 3.2 Inventory & Barcode Tracking
- **Item Categories**: Gold, Silver, Diamond, Platinum (stones recorded per piece with their weights).
- **Detailed Weight Accounting**: Gross weight, stone deduction, net weight, hallmark unique ID (HUID).
- **Flexible Making Charges**: Calculated per gram, fixed amount, or percentage.
- **Barcode & Tag Printing**: Integrated Code128 generation via `bwip-js` with thermal label previews.

### 3.3 POS Billing & Approvals
- **Billing Types**: Gold, Silver, Mixed metals, or Try-at-Home **Approval Memo**.
- **Split Payments**: Simultaneous payment via Cash, Card, UPI, Bank Transfer, Cheque, and Customer Udhaar (Credit).
- **Approval Workflow**: Items sent on approval can be converted into a final tax invoice or returned to inventory with one click.
- **Printing**: Clean printable tax invoices with GST breakups, terms & conditions, and UPI QR code.

### 3.4 Custom Orders & Karigar Workflow
- **Order Types**: `repair` and `custom`.
- **Order Lifecycle**: `received` → `at_karigar` → `in_progress` → `ready` → `delivered` (or `cancelled`).
- **Karigar Tracking**: Assignment of artisan/goldsmith, due dates, advance payments, and customer receipts.

### 3.5 Physical Stock Audit & Camera Scanning
- **Barcode & Camera Scanning**: Scan barcodes via hardware USB/Bluetooth scanners or mobile camera over HTTPS (`:5443`).
- **Instant Reconciliation**: Highlights *Found*, *Missing*, and *Unexpected* items in real time with audio/haptic feedback.

### 3.6 Gold Savings Schemes (Chit Funds)
- **Flexible Plans**: 11+1 month plans, fixed monthly contribution, bonus maturity calculations.
- **Installment Tracking**: Real-time customer payment ledger and redemption at billing.

### 3.7 AI Assistant & Predictive Intelligence
- **Voice & Chat Assistant**: Natural language commands (e.g. *"Show today's gold sales"*, *"Check stock of 22k bangles"*, *"Current gold rate"*).
- **Seasonal Forecasts**: Demand forecasting aligned with Indian buying patterns (Dhanteras, Diwali, Akshaya Tritiya, Wedding seasons).
- **Inventory Insights**: Automated detection of fast-moving vs slow-moving aged stock.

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
# Start all containers in background
docker compose up -d --build

# Open frontend in browser
http://localhost:5173
```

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
