# InVenTO — Complete Project Walkthrough

> **AI-Powered ERP & Inventory System** for *Shree Gopaldas Vallabhdas Jewellers*

---

## 1. System Architecture Overview

```mermaid
graph TB
    subgraph Client["Frontend · React 19 + Vite 8"]
        UI[Pages & Components]
        Redux[Redux Toolkit Store]
        API[Axios API Layer]
        Socket[Socket.IO Client]
    end

    subgraph Backend["Backend · Node/Express + TypeScript"]
        Routes[REST API Routes]
        Middleware[Auth & Error Middleware]
        Models[Mongoose Models]
        SocketSrv[Socket.IO Server]
    end

    subgraph AI["AI Service · Python FastAPI"]
        Trends[Sales Trends]
        Insights[Inventory Insights]
        Forecast[Revenue Forecast]
        Seasonal[Seasonal Demand]
        Recs[Recommendations]
    end

    subgraph Data["Data Layer"]
        Mongo[(MongoDB 7.0)]
    end

    UI --> Redux --> API
    API -->|REST :5000| Routes
    Socket <-->|WebSocket| SocketSrv
    Routes --> Models --> Mongo
    AI --> Mongo
    API -->|REST :8000| AI
```

| Service | Port | Tech Stack |
|---------|------|-----------|
| **Frontend** | `5173` | React 19, Vite 8, TypeScript, Redux Toolkit, Recharts, Lucide React, Socket.IO Client |
| **Backend** | `5000` | Express 4, TypeScript, Mongoose 8, JWT, bcrypt, Socket.IO, bwip-js (barcodes), Twilio, XLSX |
| **AI Service** | `8000` | FastAPI, PyMongo, scikit-learn, NumPy |
| **Database** | `27017` | MongoDB 7.0 (Docker) |

---

## 2. Project File Structure

```
InVenTO---AI-Powered-ERP-and-Inventory-System/
├── .antigravity/rules.md          # Antigravity agent rules
├── .env                           # Root environment variables
├── AGENTS.md                      # Multi-agent collaboration framework
├── GEMINI.md                      # Gemini-specific agent config
├── skills.md                      # Agent skill definitions
├── docker-compose.yml             # Full-stack Docker orchestration
├── README.md                      # Project description (minimal)
│
├── frontend/                      # React SPA
│   ├── Dockerfile
│   ├── package.json               # React 19, Vite 8, Redux Toolkit, Recharts
│   ├── vite.config.ts
│   ├── index.html
│   ├── tsconfig*.json
│   └── src/
│       ├── main.tsx                # ReactDOM entry
│       ├── App.tsx                 # Router + Auth guards + Layout
│       ├── App.css                 # App-level styles
│       ├── index.css               # 40KB design system (dark theme, gold accents)
│       ├── components/Layout/
│       │   ├── Sidebar.tsx         # Collapsible sidebar with sections
│       │   └── Topbar.tsx          # Top navigation bar
│       ├── pages/
│       │   ├── Login.tsx           # Auth + demo fallback
│       │   ├── Dashboard.tsx       # KPI cards + Recharts
│       │   ├── Inventory.tsx       # CRUD with search/filter
│       │   ├── Customers.tsx       # CRM + import/export
│       │   ├── Billing.tsx         # Invoice creation + approval flow
│       │   ├── Tags.tsx            # Barcode tag generation
│       │   ├── Analytics.tsx       # AI-powered analytics dashboard
│       │   ├── Accounting.tsx      # Daybook, cashbook, P&L
│       │   ├── Messaging.tsx       # SMS/WhatsApp campaigns
│       │   ├── Staff.tsx           # Staff management
│       │   └── InvoicePrint.tsx    # Print-optimized invoice view
│       ├── services/
│       │   └── api.ts              # Axios client + all API modules
│       └── store/
│           ├── index.ts            # Redux store config
│           └── slices/             # 6 Redux slices
│               ├── authSlice.ts
│               ├── inventorySlice.ts
│               ├── customerSlice.ts
│               ├── billingSlice.ts
│               ├── staffSlice.ts
│               └── dashboardSlice.ts
│
├── backend/                        # Express API
│   ├── Dockerfile
│   ├── package.json
│   ├── tsconfig.json
│   ├── scripts/
│   │   ├── seedAdmin.ts            # Seed admin user
│   │   ├── seedAdmin.js            # JS version
│   │   └── clearDB.js              # Database reset utility
│   └── src/
│       ├── index.ts                # Server entry + Socket.IO setup
│       ├── config/db.ts            # Mongoose connection
│       ├── middleware/
│       │   ├── auth.ts             # JWT authenticate + role authorize
│       │   └── errorHandler.ts     # Global error handler
│       ├── models/
│       │   ├── User.ts             # Staff/users (admin, manager, salesperson)
│       │   ├── Inventory.ts        # Jewellery items (gold, silver, diamond, platinum)
│       │   ├── Customer.ts         # Customer CRM
│       │   ├── Invoice.ts          # Sales + Approval invoices
│       │   ├── Account.ts          # Double-entry accounting
│       │   ├── Tag.ts              # Barcode tags
│       │   ├── Activity.ts         # Audit log
│       │   └── Message.ts          # SMS/WhatsApp campaigns
│       └── routes/
│           ├── auth.ts             # Login, register, me
│           ├── inventory.ts        # CRUD + barcode gen + stock alerts
│           ├── customers.ts        # CRUD + import/export Excel
│           ├── billing.ts          # Invoice CRUD + approval→sale conversion
│           ├── tags.ts             # Tag generation + print tracking
│           ├── dashboard.ts        # Aggregated stats + monthly sales
│           ├── accounting.ts       # Daybook + cashbook + P&L
│           ├── messaging.ts        # Campaign CRUD + Twilio integration
│           └── staff.ts            # Staff CRUD + password reset
│
├── ai-service/                     # Python AI microservice
│   ├── Dockerfile
│   ├── requirements.txt            # FastAPI, PyMongo, scikit-learn
│   └── main.py                     # 6 AI endpoints + demo fallbacks
│
└── database/
    └── init.sql                    # Reference SQL schema (PostgreSQL DDL)
```

---

## 3. Data Models (MongoDB / Mongoose)

### 3.1 User
| Field | Type | Notes |
|-------|------|-------|
| `employee_id` | String (unique) | e.g. `EMP001` |
| `full_name` | String | |
| `email` | String (unique) | |
| `password_hash` | String | bcrypt hashed |
| `role` | Enum | `admin` · `manager` · `salesperson` |
| `firebase_uid` | String | Optional Firebase auth integration |
| `is_active` | Boolean | Soft delete flag |

### 3.2 Inventory
| Field | Type | Notes |
|-------|------|-------|
| `item_code` | String (unique) | Auto-generated code |
| `barcode` | String | For tag/label printing |
| `category` | Enum | `gold` · `silver` · `diamond` · `platinum` |
| `sub_category` | String | ring, necklace, bangle, etc. |
| `huid` | String | Hallmark Unique ID (BIS India) |
| `purity` | String | 24K, 22K, 18K, 999, 925 |
| `gross_weight` / `net_weight` | Number | grams |
| `stone_weight` / `stone_value` | Number | |
| `making_charge_type` | Enum | `per_gram` · `fixed` · `percentage` |
| `making_charge` | Number | |
| `metal_rate` | Number | Rate per gram at entry |
| `cost_price` / `selling_price` | Number | |
| `is_sold` | Boolean | Marked on invoice creation |
| `sold_invoice` | ObjectId ref | Links to Invoice |

### 3.3 Invoice
| Field | Type | Notes |
|-------|------|-------|
| `invoice_number` | String | `SGVJ/DDMM/0001` (sale) or `APR/DDMM/0001` (approval) |
| `billing_type` | Enum | `sale` · `approval` |
| `items` | Embedded array | Snapshot of each item's details |
| `gold_subtotal` / `silver_subtotal` | Number | Category-wise totals |
| `cgst_rate` / `sgst_rate` | Number | Default 1.5% each (3% GST total) |
| `payment_mode` | Enum | cash · card · upi · bank_transfer · cheque · mixed |
| `payment_status` | Enum | paid · partial · unpaid · approval |
| `approval_status` | Enum | pending · approved · returned · converted |

### 3.4 Customer
Full CRM with `gst_number`, `pan_number`, `aadhar_number`, `date_of_birth`, `anniversary`, `loyalty_points`, `total_purchases`.

### 3.5 Account (Double-Entry)
Tracks `debit`/`credit` with `type` (sale, purchase, expense, receipt, payment, adjustment) and references back to invoices.

### 3.6 Tag
Barcode tag metadata linked to inventory items, with `printed` status tracking.

### 3.7 Message
Campaign management with per-recipient delivery tracking (`pending` → `sent` → `delivered` / `failed`).

### 3.8 Activity
Audit log with `action`, `entity_type`, `entity_id`, `description`, and optional `metadata` (JSONB in SQL schema).

---

## 4. API Surface

### Backend REST API (`:5000`)

| Route | Methods | Auth | Description |
|-------|---------|------|-------------|
| `/api/auth/login` | POST | — | JWT login |
| `/api/auth/register` | POST | — | Create user (admin use) |
| `/api/auth/me` | GET | ✅ | Current user info |
| `/api/inventory` | GET, POST | ✅ (POST: admin/manager) | List/Create inventory |
| `/api/inventory/:id` | GET, PUT, DELETE | ✅ (PUT/DEL: admin/manager) | Single item CRUD |
| `/api/inventory/:id/barcode` | GET | ✅ | Code128 barcode PNG |
| `/api/inventory/alerts/active` | GET | ✅ | Low/out-of-stock alerts |
| `/api/customers` | GET, POST | ✅ | List/Create customers |
| `/api/customers/:id` | GET, PUT, DELETE | ✅ | Single customer CRUD |
| `/api/customers/export` | GET | ✅ | Excel export (blob) |
| `/api/customers/import` | POST | ✅ | Excel import (multipart) |
| `/api/billing` | GET, POST | ✅ | List/Create invoices |
| `/api/billing/:id` | GET | ✅ | Single invoice |
| `/api/billing/:id/convert` | PUT | ✅ | Approval → Sale |
| `/api/billing/:id/return` | PUT | ✅ | Return approval items |
| `/api/tags` | GET, POST | ✅ | List/Generate tags |
| `/api/tags/:id/print` | PUT | ✅ | Mark tag as printed |
| `/api/dashboard/stats` | GET | ✅ | Aggregated KPIs |
| `/api/dashboard/monthly-sales` | GET | ✅ | Monthly revenue data |
| `/api/accounting` | GET, POST, DELETE | ✅ | Accounting entries |
| `/api/accounting/daybook` | GET | ✅ | Daily ledger |
| `/api/accounting/cashbook` | GET | ✅ | Cash flow report |
| `/api/accounting/pnl` | GET | ✅ | Profit & Loss |
| `/api/messaging` | GET, POST | ✅ | Campaigns |
| `/api/messaging/segments/list` | GET | ✅ | Customer segments |
| `/api/messaging/templates/list` | GET | ✅ | Message templates |
| `/api/staff` | GET | ✅ | List staff |
| `/api/staff/:id` | GET, PUT, DELETE | ✅ | Staff CRUD |
| `/api/staff/:id/password` | PUT | ✅ | Password reset |
| `/api/health` | GET | — | Health check |

### AI Service REST API (`:8000`)

| Route | Method | Description |
|-------|--------|-------------|
| `/api/ai/sales-trends` | GET | Monthly sales + top categories (live or demo) |
| `/api/ai/inventory-insights` | GET | Slow/fast moving items |
| `/api/ai/revenue-forecast` | GET | 3-month revenue prediction |
| `/api/ai/customer-insights` | GET | Customer analytics |
| `/api/ai/seasonal-demand` | GET | Indian wedding/festival season predictions |
| `/api/ai/recommendations` | GET | Stocking recommendations |
| `/api/ai/health` | GET | Health check |

### Socket.IO Events

| Event | Direction | Description |
|-------|-----------|-------------|
| `inventory_update` → `inventory_changed` | Client → Server → All | Real-time inventory sync |
| `new_invoice` → `invoice_created` | Client → Server → All | New invoice notification |
| `stock_alert` → `stock_alert_notification` | Client → Server → All | Low stock alerts |
| `accounting_update` → `accounting_changed` | Client → Server → All | Accounting updates |
| `join_room` | Client → Server | Room-based subscriptions |

---

## 5. Frontend Architecture

### Routing & Auth Flow

```mermaid
flowchart TD
    A["/login"] --> B{Authenticated?}
    B -->|No| A
    B -->|Yes| C[AppLayoutWrapper]
    C --> D[Sidebar + Main Content]
    D --> E["/ Dashboard"]
    D --> F["/inventory"]
    D --> G["/customers"]
    D --> H["/billing"]
    D --> I["/tags"]
    D --> J{Role: admin/manager?}
    J -->|Yes| K["/staff"]
    J -->|Yes| L["/analytics"]
    J -->|Yes| M["/accounting"]
    J -->|Yes| N["/messaging"]
    J -->|Yes| O["/settings (placeholder)"]
    
    P["/invoice/:id"] -->|No sidebar| Q[InvoicePrint]
```

### Redux Store Slices

| Slice | State Fields | Purpose |
|-------|-------------|---------|
| `auth` | `user`, `token`, `isAuthenticated`, `loading` | JWT auth state |
| `inventory` | `items`, `total`, `loading`, `selectedItem` | Inventory CRUD state |
| `customers` | `customers`, `total`, `loading`, `selectedCustomer` | Customer CRM state |
| `billing` | `invoices`, `loading` | Invoice list state |
| `staff` | `staff`, `loading` | Staff management state |
| `dashboard` | `stats`, `loading` | Dashboard KPI state |

### Design System

The `index.css` (40KB) implements a **premium dark theme** with:
- **Color palette**: Dark backgrounds (`#05050A`, `#0A0A0E`, `#111117`) with gold accents (`#F4BA26`, `#D4A017`)
- **CSS custom properties**: 100+ design tokens for colors, spacing, borders, shadows
- **Components**: Cards, buttons, forms, tables, modals, tooltips, KPI cards, charts
- **Responsive**: Media queries for sidebar collapse and mobile layouts
- **Animations**: Skeleton loading, shimmer effects, smooth transitions
- **Typography**: Inter font family via Google Fonts

---

## 6. Business Domain Details

This is a jewellery-store ERP tailored for **Indian jewellers**, with:

- **GST Compliance**: 3% GST (1.5% CGST + 1.5% SGST) auto-calculated on invoices
- **HUID Tracking**: Hallmark Unique Identification (BIS India mandated)
- **Purity System**: 24K/22K/18K gold, 999/925 silver
- **Weight-Based Pricing**: Gross weight, net weight, stone deduction, making charges (per gram / fixed / percentage)
- **Approval System**: Items can be sent on "approval" (try-at-home) and later converted to sale or returned
- **Indian Currency Formatting**: Lakhs (L) and Crores (Cr)
- **Seasonal AI**: Predictions for Akshaya Tritiya, Dhanteras/Diwali, Navratri, Wedding Season
- **Twilio Integration**: SMS/WhatsApp campaigns for customer engagement
- **Loyalty Points**: 1 point per ₹1,000 spent

---

## 7. Agent Collaboration Framework

The project includes a mature multi-agent infrastructure:

| File | Purpose |
|------|---------|
| [AGENTS.md](file:///c:/Users/Neil/InVenTO/InVenTO---AI-Powered-ERP-and-Inventory-System/AGENTS.md) | Multi-agent workflow: git worktrees, coordinator/developer roles, debugging/review/PM agent protocols |
| [GEMINI.md](file:///c:/Users/Neil/InVenTO/InVenTO---AI-Powered-ERP-and-Inventory-System/GEMINI.md) | Gemini-specific directives: use `grep_search`/`list_dir` heavily, report with `.antigravity/rules.md` compliance |
| [.antigravity/rules.md](file:///c:/Users/Neil/InVenTO/InVenTO---AI-Powered-ERP-and-Inventory-System/.antigravity/rules.md) | Global agent rules: check state before refactors, maintain stack, preserve comments, coordinator updates |
| [skills.md](file:///c:/Users/Neil/InVenTO/InVenTO---AI-Powered-ERP-and-Inventory-System/skills.md) | Agent development skills: description patterns, tool access, model selection, self-documentation |

---

## 8. Observations & Notable Patterns

### ✅ Strengths
- **Clean separation of concerns** — Frontend/Backend/AI are fully isolated microservices
- **Comprehensive data model** — Covers the full jewellery business lifecycle
- **Real-time sync** — Socket.IO for live multi-user updates across inventory, billing, accounting
- **Demo fallback** — Login and AI service gracefully fall back to demo data when backend/DB is unavailable
- **Activity logging** — Full audit trail for compliance
- **Barcode generation** — Server-side Code128 barcode rendering via `bwip-js`
- **Role-based access** — Three-tier RBAC (admin > manager > salesperson)
- **Premium UI** — Dark theme with gold accents appropriate for luxury jewellery brand

### ⚠️ Areas to Note
1. **`database/init.sql` is PostgreSQL DDL** — The actual app uses MongoDB (Mongoose). The SQL file appears to be a reference schema that isn't actively used.
2. **AI Service uses mostly static/demo data** — The `revenue_forecast`, `seasonal_demand`, `recommendations`, and `customer_insights` endpoints return hardcoded data. `sales_trends` and `inventory_insights` attempt live MongoDB queries but fall back to demo data.
3. **Login has demo fallback bypass** — If backend is down, login silently succeeds with a mock admin user and `demo-token-123`. This is useful for development but is a security concern for production.
4. **Register endpoint has no auth guard** — `/api/auth/register` doesn't require authentication, meaning anyone could create accounts.
5. **Settings page is a placeholder** — The `/settings` route renders a "under development" message.
6. **Frontend `node_modules` not in frontend/** — Only the backend has `node_modules` committed/present. Frontend may need `npm install`.
7. **No `.env` in `ai-service/`** — The ai-service `.env` file exists but appears empty.
8. **`firebase-admin` is a dependency** — Listed in backend `package.json` and User model has `firebase_uid`, but no Firebase integration code is visible in routes.

---

## 9. How to Run

### Docker (all services)
```bash
docker-compose up --build
```

### Local Development
```bash
# Backend (port 5000)
cd backend
npm install
npm run dev

# Frontend (port 5173)
cd frontend
npm install
npm run dev

# AI Service (port 8000)
cd ai-service
pip install -r requirements.txt
uvicorn main:app --host 0.0.0.0 --port 8000 --reload

# MongoDB (port 27017)
# Ensure MongoDB 7.0 is running locally or via Docker
```

### Default Credentials
- **Email**: `admin@invento.com`
- **Password**: `password123`
- **Roles available**: admin, manager, salesperson

---

*Walkthrough generated after studying all 60+ files across the project. Ready for any task — feature development, debugging, architecture changes, or code review.*
