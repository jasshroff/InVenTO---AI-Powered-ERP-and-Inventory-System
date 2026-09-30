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
| **AI Service** | `8000` | FastAPI, PyMongo, scikit-learn, NumPy, Intent Classification pipeline |
| **Database** | `27017` | MongoDB 7.0 (Docker / Local) |
| **HTTPS Bridge** | `5443` | Nginx + Local CA (`scripts/setup-https.sh`) for mobile camera scanning |

---

## 2. Project File Structure

```
InVenTO---AI-Powered-ERP-and-Inventory-System/
├── .antigravity/
│   ├── rules.md                   # Antigravity agent rules
│   └── walkthrough.md             # This comprehensive architecture walkthrough
├── .env.example                   # Environment variable template
├── AGENTS.md                      # Multi-agent collaboration framework
├── GEMINI.md                      # Gemini-specific agent instructions
├── docker-compose.yml             # Full-stack Docker orchestration
├── scripts/
│   └── setup-https.sh             # Generates local SSL certs for phone/tablet camera scanning
├── bridge/                        # Kubernetes & Kustomize manifests
│
├── frontend/                      # React 19 SPA
│   ├── Dockerfile
│   ├── nginx.conf                 # Nginx production reverse proxy
│   ├── invento-locations.conf     # API reverse proxy routes
│   ├── tls/10-invento-tls.sh      # Container HTTPS certificate initializer
│   ├── package.json
│   ├── vite.config.ts
│   └── src/
│       ├── main.tsx               # Application entry point
│       ├── App.tsx                # Dynamic routing, setup guards, layout wrapper
│       ├── index.css              # 40KB luxury dark-gold design system & tokens
│       ├── components/
│       │   ├── Layout/            # Topbar, Sidebar (role-aware, badge indicators)
│       │   ├── settings/          # Modular settings tab editors
│       │   ├── CameraScanner.tsx  # In-browser live camera barcode/HUID scanner
│       │   ├── VoiceAssistant.tsx # Hands-free voice commands & ERP natural language queries
│       │   ├── InvoiceDocument.tsx# Clean printable invoice layout
│       │   ├── PaymentsEditor.tsx # Multi-mode split payment editor (Cash, Card, UPI, Udhaar)
│       │   ├── UpiQr.tsx          # Dynamic payment UPI QR generator
│       │   ├── TagCard.tsx        # Physical jewellery tag preview with barcode
│       │   └── PageSize.tsx       # Thermal & A4/A5 print format controllers
│       ├── hooks/
│       │   ├── useBarcodeScanner.ts# Hardware USB/Bluetooth laser scanner listener
│       │   ├── useSettings.ts     # Store branding & configuration loader
│       │   └── useLive.ts         # Real-time WebSocket event broadcaster
│       ├── pages/
│       │   ├── Login.tsx          # Authentication with role redirect & demo bypass
│       │   ├── SetupWizard.tsx    # First-run onboarding wizard
│       │   ├── Dashboard.tsx      # Real-time KPIs, gold rates, quick actions, charts
│       │   ├── Inventory.tsx      # Stock management with HUID, purity, stone weights
│       │   ├── Billing.tsx        # POS counter billing (Gold, Silver, Mixed, Approval)
│       │   ├── Orders.tsx         # Custom customer jewellery orders & karigar tracking
│       │   ├── Purchases.tsx      # Supplier invoices & raw metal purchases
│       │   ├── Schemes.tsx        # Gold chit fund / savings installment plans
│       │   ├── StockAudit.tsx     # Physical scan reconciliation & discrepancy audits
│       │   ├── Customers.tsx      # CRM, loyalty points, purchase history, Excel I/O
│       │   ├── Tags.tsx           # Batch barcode label printing
│       │   ├── Accounting.tsx     # Double-entry daybook, cashbook, P&L
│       │   ├── Reports.tsx        # GSTR-1, stock valuation, salesperson analytics
│       │   ├── Analytics.tsx      # AI predictive trends, seasonal demand forecasts
│       │   ├── Messaging.tsx      # SMS / WhatsApp marketing campaigns
│       │   ├── Staff.tsx          # Employee management & access control
│       │   ├── Settings.tsx       # Store branding, rates, policies, print formats
│       │   ├── InvoicePrint.tsx   # Print view for sales & approvals
│       │   └── OrderPrint.tsx     # Customer order confirmation receipt
│       └── store/
│           ├── index.ts           # Redux Toolkit store
│           └── slices/            # Slices (auth, inventory, billing, settings, live, etc.)
│
├── backend/                       # Express + TypeScript API
│   ├── Dockerfile
│   ├── package.json
│   ├── scripts/
│   │   ├── freshStart.js          # Nuclear database wipe & admin re-seeder
│   │   └── seedAdmin.ts           # Admin user seeder
│   └── src/
│       ├── index.ts               # Server entry point + Socket.IO server
│       ├── assistant/
│       │   ├── nlu.ts             # Natural language parser & intent dispatcher
│       │   └── tools.ts           # Tool registry (query stock, create invoice, get rates)
│       ├── services/
│       │   ├── ledger.ts          # Double-entry general ledger posting
│       │   └── schemes.ts         # Chit fund savings plan logic
│       ├── models/
│       │   ├── User.ts            # Staff accounts & token versioning
│       │   ├── Settings.ts        # Store config, branding, policies & setup status
│       │   ├── Counter.ts         # Atomic sequence generators for invoices & tags
│       │   ├── Inventory.ts       # Stock items, weights, metal rates, HUID, pricing
│       │   ├── Customer.ts        # CRM profiles, PAN, Aadhaar, loyalty
│       │   ├── Invoice.ts         # Sale, Approval & Job-work invoices
│       │   ├── Order.ts           # Custom customer jewellery orders
│       │   ├── Purchase.ts        # Supplier purchases & raw metal additions
│       │   ├── Scheme.ts          # Savings schemes & customer enrollments
│       │   ├── StockAudit.ts      # Audit sessions & barcode scan discrepancies
│       │   ├── Journal.ts         # Double-entry ledger entries
│       │   ├── Tag.ts             # Printable barcode tags
│       │   ├── Activity.ts        # Immutable audit trail
│       │   └── Message.ts         # WhatsApp / SMS campaign logs
│       ├── routes/
│       │   ├── auth.ts, inventory.ts, billing.ts, orders.ts, purchases.ts,
│       │   ├── schemes.ts, audits.ts, customers.ts, tags.ts, accounting.ts,
│       │   ├── reports.ts, dashboard.ts, messaging.ts, staff.ts, settings.ts,
│       │   └── assistant.ts       # Voice/text AI assistant endpoint
│       └── utils/
│           ├── pricing.ts         # Weight, purity, stone, making charge calculations
│           ├── gst.ts             # Indian GST rate rules & tax splits
│           ├── scan.ts            # Barcode parsing & normalization
│           ├── realtime.ts        # WebSocket event dispatch helper
│           └── storeConfig.ts     # Default store configurations & feature toggles
│
└── ai-service/                    # Python FastAPI microservice
    ├── Dockerfile
    ├── requirements.txt
    ├── main.py                    # Predictive AI analytics endpoints
    └── intent/                    # NLU model & training pipeline
        ├── dataset.py             # Intent training corpus for jewellery queries
        ├── model.py               # Scikit-learn intent classification model
        └── train.py               # Model training script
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
- **Multi-metal Support**: Gold, Silver, Diamond, Platinum, Gemstones.
- **Detailed Weight Accounting**: Gross weight, stone deduction, net weight, hallmark unique ID (HUID).
- **Flexible Making Charges**: Calculated per gram, fixed amount, or percentage.
- **Barcode & Tag Printing**: Integrated Code128 generation via `bwip-js` with thermal label previews.

### 3.3 POS Billing & Approvals
- **Billing Types**: Gold, Silver, Mixed metals, or Try-at-Home **Approval Memo**.
- **Split Payments**: Simultaneous payment via Cash, Card, UPI, Bank Transfer, Cheque, and Customer Udhaar (Credit).
- **Approval Workflow**: Items sent on approval can be converted into a final tax invoice or returned to inventory with one click.
- **Printing**: Clean printable tax invoices with GST breakups, terms & conditions, and UPI QR code.

### 3.4 Custom Orders & Karigar Workflow
- **Order Lifecycle**: `draft` → `confirmed` → `in_production` → `ready` → `delivered`.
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

### Backend REST API (`:5001`)

| Module | Route | Methods | Auth / Role | Description |
|--------|-------|---------|-------------|-------------|
| **Auth** | `/api/auth/login` | POST | Public | Authenticates user; returns JWT |
| | `/api/auth/me` | GET | Authenticated | Fetches current user profile |
| **Settings** | `/api/settings/public` | GET | Public | Public store identity & rates |
| | `/api/settings` | GET, PUT | Admin / Manager | Fetch or update store configuration |
| | `/api/settings/setup` | POST | Admin | Completes first-run onboarding |
| **Inventory** | `/api/inventory` | GET, POST | Authenticated | List items / Add new stock item |
| | `/api/inventory/:id` | GET, PUT, DELETE | Admin / Manager | View, update, or remove inventory |
| | `/api/inventory/:id/barcode`| GET | Authenticated | Generates Code128 barcode image |
| | `/api/inventory/alerts/active`| GET | Authenticated | Low stock alerts |
| **Billing** | `/api/billing` | GET, POST | Authenticated | Invoices list / Create tax invoice |
| | `/api/billing/:id` | GET | Authenticated | Single invoice detail |
| | `/api/billing/:id/convert` | PUT | Authenticated | Convert Approval memo to Sale |
| | `/api/billing/:id/return` | PUT | Authenticated | Return items from Approval |
| **Orders** | `/api/orders` | GET, POST | Authenticated | List / Create custom jewellery orders |
| | `/api/orders/:id` | GET, PUT | Authenticated | Update order status / payments |
| **Purchases**| `/api/purchases` | GET, POST | Admin / Manager | Supplier raw metal purchases |
| **Schemes** | `/api/schemes` | GET, POST | Authenticated | Savings plans & customer enrollments |
| | `/api/schemes/:id/pay` | POST | Authenticated | Record monthly installment |
| **Audits** | `/api/audits` | GET, POST | Admin / Manager | Start or view stock audit sessions |
| | `/api/audits/:id/scan` | POST | Authenticated | Record scanned barcode in audit |
| **Assistant**| `/api/assistant/chat` | POST | Authenticated | Natural language voice/text query |
| **Accounting**| `/api/accounting/daybook`| GET | Admin / Manager | Daily transaction register |
| | `/api/accounting/cashbook`| GET | Admin / Manager | Cash flow receipts & payments |
| | `/api/accounting/pnl` | GET | Admin | Profit & Loss statement |
| **Customers** | `/api/customers` | GET, POST | Authenticated | Customer CRM CRUD |
| | `/api/customers/export` | GET | Authenticated | Export customer list to Excel |
| | `/api/customers/import` | POST | Admin / Manager | Import customer list from Excel |
| **Tags** | `/api/tags` | GET, POST | Authenticated | Tag generation & print queue |
| **Messaging** | `/api/messaging` | GET, POST | Admin / Manager | SMS / WhatsApp campaigns |
| **Staff** | `/api/staff` | GET, POST, PUT | Admin | Manage employees & credentials |

### AI Microservice REST API (`:8000`)

| Route | Method | Description |
|-------|--------|-------------|
| `/api/ai/intent` | POST | NLU intent classification for ERP queries |
| `/api/ai/sales-trends` | GET | Sales velocity and top-performing categories |
| `/api/ai/inventory-insights` | GET | Dead stock and fast-moving item analysis |
| `/api/ai/revenue-forecast` | GET | 3-month predictive revenue projection |
| `/api/ai/seasonal-demand` | GET | Festival and wedding calendar demand curves |
| `/api/ai/recommendations` | GET | Smart reordering & metal allocation suggestions |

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
# 1. MongoDB (Port 27017)
# Ensure MongoDB 7.0 is running locally

# 2. Backend (Port 5001)
cd backend
npm install
npm run dev

# 3. Frontend (Port 5173 / HTTPS 5443)
cd frontend
npm install
npm run dev

# 4. AI Service (Port 8000)
cd ai-service
pip install -r requirements.txt
uvicorn main:app --host 0.0.0.0 --port 8000 --reload
```

### Option C: Mobile Camera Scanning over HTTPS
To enable mobile phone/tablet camera barcode scanning on your local network:
```bash
# Auto-detects local IP, configures SSL certificates, and binds port 5443
./scripts/setup-https.sh
```

---

## 6. Database Reset & Maintenance

### Nuclear Reset (Fresh Start)
To completely drop all collections and re-seed a single clean admin user:
```bash
node backend/scripts/freshStart.js
```

### Default Login Credentials
- **Email**: `admin@invento.com`
- **Password**: `admin123`
- **Role**: `admin`

---

*Walkthrough maintained for InVenTO codebase. Keep this document updated whenever new models, routes, or services are introduced.*
