# InVenTO: AI-Powered Inventory & ERP System

**InVenTO** is a comprehensive Enterprise Resource Planning (ERP) system built with Next.js, Tailwind CSS, and MongoDB. It provides robust tools for inventory management, sales tracking, purchases, customer relationship management (CRM), and intelligent analytics powered by Gemini AI.

## 🚀 Key Features

- **🛍️ POS Billing**: Fast, real-time point-of-sale interface for generating invoices.
- **📦 Inventory Management**:
  - Add, edit, and delete products.
  - Track stock levels with real-time updates.
  - Product categorization and search.
- **📊 Financial Reports**:
  - Daily, monthly, and yearly sales reports.
  - Profit and loss (P&L) analysis.
  - Expense tracking.
- **👥 Customer & Supplier Management**:
  - Maintain customer and supplier databases.
  - Track outstanding balances.
- **🔮 AI Insights**:
  - Use Gemini AI to generate business insights and analysis on your data.
- **🔐 Authentication**:
  - Secure login system with role-based access (Admin/Staff).

## 🛠️ Tech Stack

- **Frontend**: Next.js 14 (App Router), React 18
- **Styling**: Tailwind CSS, Lucide Icons
- **Database**: MongoDB (Local/Atlas)
- **Backend**: Node.js, Express, TypeScript, Mongoose
- **AI Integration**: Self Trained AI Model
- **Authentication**: JSON Web Tokens (JWT)

## 📋 Prerequisites

- **Node.js**: >= 20.x
- **MongoDB**: Local installation or MongoDB Atlas account

## 🏪 Installing at a store (Windows / Mac)

Stores don't build anything: `installer/package.sh` turns a published CD build into
`InVenTO-<version>-windows.zip` / `-mac.zip`; on the store's main PC unzip it and double-click
**Install InVenTO**. It installs Docker Desktop if needed, gives the store its own secrets, starts
InVenTO, sets up HTTPS for phones and the firewall, and schedules daily backups (with restore and
update built in). Guide: [installer/README.md](installer/README.md).

## 🐳 Run with Docker (recommended)

The only prerequisite is [Docker Desktop](https://www.docker.com/products/docker-desktop/).

```bash
cp .env.example .env              # optional: set JWT_SECRET, time zone, Twilio etc.
docker compose up -d --build      # build and start MongoDB, API, AI service, frontend
```

| Service  | URL                          |
|----------|------------------------------|
| App      | http://localhost:5173        |
| API      | http://localhost:5173/api (also direct on :5001) |
| AI       | http://localhost:5173/api/ai (also direct on :8000) |
| MongoDB  | mongodb://localhost:27017    |

**Other counters, tablets and phones** on the shop Wi-Fi open `http://<this-computer's-IP>:5173` —
the web server forwards the API, AI service and live updates through that one address, so nothing
else needs to be opened or configured. On a phone, the ☰ button opens the menu.

### First-run store setup

Open http://localhost:5173 — a fresh install starts the **setup wizard**:

0. Enter the **Software ID** and **6-digit PIN** InvyoX issued for your store (e.g. `IX48213` + PIN) — setup continues only once they are verified.
1. Choose **InVenTO for Jewellery Store**.
2. Enter the store name, logo, contact details, address, GSTIN/PAN and BIS registration.
3. Pick the metals you sell, today's gold/silver rates and numbering prefixes.
4. Add bank/UPI details and invoice terms (optional).
5. **Permissions** — allow the InvyoX connection and licence terms (required), choose diagnostics/add-ons, and allow camera/microphone on this device.
6. Create the owner's admin account.

InVenTO then customises itself: invoices, tags, the sidebar, login screen, customer
messages, item/invoice/customer numbering and GST (CGST+SGST vs IGST by place of supply)
all use your store's details. Everything can be changed later under **Settings**, and
admins/managers can update daily metal rates from the dashboard.

> Upgrading an install that already has users? Sign in as an admin and the same wizard
> opens (without the account step).

Stop with `docker compose down` (add `-v` to also wipe the database).

### What the Jewellery edition covers

| Area | What happens |
|------|--------------|
| **Counter billing** | Weight × today's rate, wastage/VA %, making (per gram / % / fixed), stones; barcode/HUID scan; split payments (cash + UPI + card + cheque); old gold/silver exchange by touch % and melting deduction; credit (udhaar) with later receipts; approval notes |
| **Automatic accounting** | Every bill, receipt, purchase, old-gold deal, expense, bank deposit and cancellation posts a balanced double-entry voucher — day book, cash & bank books, trial balance, P&L, customer & supplier outstanding |
| **GST** | CGST+SGST or IGST by place of supply, HSN 7113/7114/7118, credit notes on cancellation, GSTR-1 (B2B, B2CL, B2CS, HSN, CDN) with CSV export, GSTR-3B with input-tax-credit set-off |
| **Compliance guards** | Blocks cash ≥ ₹2 lakh per bill (Sec 269ST), requires PAN above ₹2 lakh (Rule 114B), warns on unhallmarked gold (HUID) and cash expenses above ₹10,000 (Sec 40A(3)) |
| **Purchases** | Supplier bills with ITC, supplier payments, URD old-gold purchases with seller identity, old-metal stock (melted / sent to refinery) |
| **Roles** | Owner: everything incl. cancellations & settings · Manager: stock, purchases, books, reports, rates · Salesperson: billing within a discount limit, never below today's rate, no cost prices |
| **Multi-counter** | Stock is reserved atomically (two counters can't sell the same piece), dues can't be collected twice, and every screen updates live with who did what |
| **Reports** | Sales register (CSV), stock valuation at today's rates, staff performance, customer statements |
| **Gold schemes & orders** | Monthly savings schemes with bonus instalment and redemption against a bill; repair and custom orders with advances, job sheets and status tracking |
| **Voice assistant** | Tap the ✨ button, then the mic, and ask — "cash in hand", "aaj ki sale", "kitna 22K stock hai", "Priya ka balance". The mic listens **only while you've clicked it** (one question, then it switches off); typing works too |

### Barcode scanning & stock counts

Any USB or Bluetooth barcode scanner works — plug it in, no setup. It types the tag code and
presses Enter; InVenTO recognises that anywhere on the page (you don't need to click a box first).
Tags can be scanned by barcode, item code, HUID or tag number.

- **Billing** — scan a tag to start a bill, scan more to add pieces. A piece that can't be billed
  says why (already sold on which bill, out on approval with whom, unknown tag) with a warning
  sound. If the cursor was in another field (e.g. making charge), that field is left untouched.
- **Inventory** — scan a tag to find that piece, in stock or sold.
- **Stock Count** (menu → Stock Count) — a manager starts a count for all stock or one metal /
  counter; every counter can then scan together, live. Progress, "not yet scanned", and problems
  (unknown tags, pieces the books say are sold or on approval, pieces from another counter) update
  as you go; each piece counts once even if two counters scan it together. Completing the count
  freezes the result — missing pieces with weight and value at today's rate — exportable as CSV.
  Pieces sold during the count are not reported missing; stock is never changed automatically.
- **Camera scanning** — the scan buttons use a phone, tablet or laptop camera. Browsers only allow
  the camera over HTTPS, so InVenTO also serves **https://<this-computer's-IP>:5443** (see below).

Who can start / finish counts is set under **Settings → Roles** (all staff can scan into a running
count); the whole feature can be switched off under **Settings → Features**.

### HTTPS for phones and tablets

InVenTO creates its own small certificate authority the first time it starts (kept in the
`tls_data` Docker volume) and issues an HTTPS certificate for this computer's network address.

1. On the InVenTO computer run `./scripts/setup-https.sh` — it detects the computer's IP address and
   `.local` name, saves them as `TLS_HOSTS` in `.env` and restarts the web container.
   Run it again whenever the computer's IP address changes (phones don't need setting up again).
2. On each phone / tablet open **http://<IP>:5173/secure.html** and follow the steps for iPhone,
   Android or computer to install *InVenTO Local CA* once. The page shows when the device trusts it.
3. Use **https://<IP>:5443** on that device — no warnings, camera scanning works.

Keep the `tls_data` volume: deleting it (e.g. `docker compose down -v`) creates a new CA, and every
device must be set up again. Giving the computer a fixed IP in your Wi-Fi router avoids address changes.

### Make it yours — Settings (owner)

Everything a store does differently is set in **Settings**, and applies to every counter within seconds:

| Tab | What you control |
|-----|------------------|
| **Invoice design** | Layout (Classic, Modern, Minimal, 80 mm thermal receipt), A4 / A5, colour, fonts, header alignment, a top line (e.g. “Shree Ganeshay Namah”), invoice & approval titles, which columns print (HSN, HUID, purity, weights, VA, rate, making, stone…), which sections print (logo, bank, terms, UPI **QR to pay**, customer signature, tax split…), declaration, signature labels, weight decimals, and 1–3 labelled copies — with a live preview |
| **Billing rules** | Rounding (₹1 / ₹10 / none), discount limits, loyalty, walk-in bill limit, credit on/off, which payment modes are accepted, cash limit and PAN threshold (stricter than the law if you like), block gold without HUID, old-gold purity & deduction defaults |
| **Roles & permissions** | For managers and salespeople: stock edit/delete, see cost, tags, stock counts, change rates, bill below rate, cancel invoices, import/remove customers, messaging, schemes, orders, purchases, books, profit & loss, reports, staff list |
| **Features** | Switch schemes, orders & repairs, purchases, tags, stock count, messaging, reports, AI analytics, the voice assistant or loyalty off — they vanish from the menu and the API |
| **Tags** | Tag size, tags per row, brand (initials / name / logo), which details and barcode print, footer |
| **Messages** | Edit, add or remove the SMS/WhatsApp templates (placeholders like `{name}`, `{store}`, `{gold_rate}`) |
| **Appearance** | App colour theme (Gold, Rose gold, Emerald, Sapphire, Ruby, Platinum) and compact layout |

Plus the store profile, address & GST, metals & numbering, and bank details. Unsaved edits are kept
if another counter changes settings meanwhile.

**Security:** the owner's changes to a staff member (deactivation, role change, password reset) take
effect immediately on their open sessions; changing your own password signs out your other devices;
repeated wrong passwords lock that login for 15 minutes.

### InvyoX support (optional, owner-approved)

Menu → **Support** lets the owner chat with InvyoX (each request becomes a tracked ticket) and,
when they choose, start a **Support Session**: pick exactly what InvyoX may do, read out a one-time
code, end it any time. Every remote change is signed by InvyoX, checked by the store against what the
owner approved, recorded under **Support → History** (who, what, why, old → new) and can be undone.
There is no hidden developer access, and no customer or business records are sent.

**Add-ons** (menu → Add-ons): features InvyoX builds just for one store — extra reports and dashboard
figures — without changing the shared software. The owner approves each one (seeing what data it
reads); it runs in a sandbox and can be switched off, removed or restored at any time.

**Licence:** once a store has connected to InvyoX it needs a licence that renews automatically on
every check-in (valid 30 days). If InvyoX suspends the store, or it can't check in for longer than
that, InVenTO locks — only sign-in and Support keep working — and unlocks at the next successful
check-in. Without `INVYOX_CLOUD_URL` a never-connected install runs fully offline.
Architecture, trust model and APIs: [docs/INVYOX_SUPPORT.md](docs/INVYOX_SUPPORT.md).

### CI/CD and branch rules

Every push to every branch runs CI (typecheck, build, tests, Docker builds) and security checks
(secret scan, dependency audit, Semgrep); `main` only changes through pull requests with those checks
passing, and each green `main` build is published to GitHub Container Registry. Details:
[docs/CI_CD.md](docs/CI_CD.md).

### The assistant's own model (no external AI, no API key)

Questions are understood by an intent classifier **trained from scratch** in `ai-service/intent/`
(a small NumPy neural network over word and character n-grams — no pre-trained weights, no
Anthropic/OpenAI key, nothing leaves your server). It is trained during `docker compose build`
on ~7,000 generated English/Hinglish/Hindi phrasings of 22 intents, and scored on hand-written
phrases it never saw (~90% on the fresh test set). Numbers, dates, names and metals are pulled
out by rules in `backend/src/assistant/nlu.ts`, and answers come straight from your database
with role checks (e.g. only the owner sees profit).

When it isn't sure it offers "Did you mean…" choices, and any answer has a **Not what I asked**
link. Every choice staff make is saved and the model retrains itself in the background, so it
learns the way your counter talks. Retrain by hand with
`docker compose exec ai-service python -m intent.train --feedback`.


## 🏃‍♂️ Quick Start

Follow these steps to get the project running on your local machine.

### 1. Backend Setup

```bash
# Navigate to backend directory
cd backend

# Install dependencies
npm install

# Create a .env file with your MongoDB URL
cp .env.example .env

# Edit .env with your MongoDB connection string
# MONGODB_URI=mongodb+srv://your_user:[EMAIL_ADDRESS]/invento?appName=Cluster0

# Run the server
npm run dev
```

The backend server will start on `http://localhost:5001`.

### 2. Frontend Setup

```bash
# Navigate to frontend directory
cd frontend

# Install dependencies
npm install

# Run the development server
npm run dev
```

The frontend will be available at `http://localhost:5173`.

### 3. Login Credentials

Use these credentials to log in:

- **Email**: `[EMAIL_ADDRESS]`
- **Password**: `password`

## 📂 Project Structure

```
InVenTO---
├── backend/          # Node.js/Express API Server
│   ├── src/          # Source code (Controllers, Models, Routes)
│   ├── middleware/   # Authentication middleware
│   └── .env          # Environment variables
└── frontend/         # Next.js Application
    ├── src/app/      # Pages (Dashboard, POS, Products, etc.)
    ├── src/components/ # Reusable UI components
    ├── src/lib/        # API services and utilities
    └── .env          # Environment variables
```

## 🔧 Configuration

Ensure your MongoDB URI is correctly set in both `.env` files:

**Backend** (`backend/.env`):
```env
MONGODB_URI=your_mongodb_connection_string
PORT=5001
```

**Frontend**: nothing to configure — the app calls `/api` on its own address (Vite's dev server
proxies it to `localhost:5001` / `localhost:8000`). Only if the API lives elsewhere, set
`VITE_API_BASE` (e.g. `https://erp.example.com/api`).

## 🤝 Contributing

1. Fork the repository
2. Create a feature branch (`git checkout -b feature/AmazingFeature`)
3. Commit your changes (`git commit -m 'Add some AmazingFeature'`)
4. Push to the branch (`git push origin feature/AmazingFeature`)
5. Open a Pull Request

## 📄 License

This project is licensed under the MIT License.
