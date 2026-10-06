# InVenTO: AI-Powered Inventory & ERP System

**InVenTO** is an ERP and inventory system for jewellery stores and multi-metal retailers: counter
billing by weight and today's rate, HUID-tagged stock, automatic double-entry accounting, GST returns,
gold savings schemes, custom orders, live stock counts with barcode and camera scanning, and a voice
assistant that runs on its own self-trained model. It runs on one PC per store (Docker Desktop on
Windows or Mac); every other counter, tablet and phone on the shop Wi-Fi uses it in a browser.

## 🚀 Key Features

- **🛍️ Counter billing (POS)**: weight × today's rate, wastage/VA, making charges, stones, split
  payments, old-gold exchange, credit (udhaar) and approval notes, printed or thermal invoices.
- **📦 Inventory & tags**: HUID, purity and stone weights; barcode tag printing; scan by USB/Bluetooth
  scanner or phone camera; multi-counter live stock counts.
- **📒 Accounting & GST**: every transaction posts a balanced voucher (day book, cash/bank books, trial
  balance, P&L); CGST+SGST / IGST, GSTR-1 and GSTR-3B; Indian compliance guards (269ST, PAN, HUID).
- **🪙 Schemes, orders & purchases**: monthly gold savings schemes, repair and custom orders with
  karigar tracking, supplier bills with ITC and URD old-gold purchases.
- **👥 Customers & messaging**: CRM with loyalty and statements, Excel import/export, SMS / WhatsApp
  campaigns (Twilio).
- **🔮 AI**: sales trends, revenue forecasts and seasonal (Indian festival) demand; a voice/text
  assistant in English, Hinglish and Hindi, with no external AI service or API key.
- **🔐 Roles & live sync**: Owner / Manager / Salesperson permissions you can tune; every counter
  updates live (Socket.IO).
- **🛟 InvyoX support & licensing**: owner-approved support sessions, signed remote changes, add-ons
  in a sandbox, licence check-in with InvyoX Cloud.
- **🏪 One-click store installers**: Windows and Mac packages published as GitHub Releases, with
  HTTPS for phones, firewall setup and daily backups.

## 🛠️ Tech Stack

| Part | Technology |
|------|------------|
| **Frontend** | React 19, Vite 8, TypeScript, Redux Toolkit, React Router, Recharts, Lucide icons, ZXing (camera scanning), Socket.IO client; served by Nginx with a local CA for HTTPS |
| **Backend** | Node.js 20, Express 4, TypeScript, Mongoose 8, Socket.IO, JWT + bcrypt, bwip-js (barcodes), Twilio, SheetJS (Excel), QuickJS sandbox for add-ons |
| **AI service** | Python 3.11, FastAPI, PyMongo, NumPy (intent classifier written from scratch, trained at build time) |
| **InvyoX Cloud** | Node.js 20, Express, TypeScript, Mongoose, Zod; Ed25519-signed commands; optional Claude ticket classifier |
| **Database** | MongoDB 7.0 |
| **Delivery** | Docker Compose, GitHub Actions (CI, security scans, CD to GitHub Container Registry, Releases), Windows/Mac installers, Kubernetes manifests |

## 📋 Prerequisites

- **To run it**: [Docker Desktop](https://www.docker.com/products/docker-desktop/) (nothing else).
- **To develop without Docker**: Node.js 20+, Python 3.11+, MongoDB 7.0 (local or Atlas).

## 🏪 Installing at a store (Windows / Mac)

Stores don't build anything: every build published from `main` becomes a
[GitHub Release](https://github.com/jasshroff/InVenTO---AI-Powered-ERP-and-Inventory-System/releases)
with `InVenTO-<version>-windows.zip` and `-mac.zip` (offline packages with the images bundled can be
added from *Actions → Release*). On the store's main PC unzip it and double-click
**Install InVenTO**. It installs Docker Desktop if needed, gives the store its own secrets, starts
InVenTO, sets up HTTPS for phones and the firewall, and schedules daily backups (with restore and
update built in). Guide: [installer/README.md](installer/README.md).

## 🐳 Run with Docker (recommended)

The only prerequisite is [Docker Desktop](https://www.docker.com/products/docker-desktop/).

```bash
cp .env.example .env              # set JWT_SECRET; optionally time zone, Twilio, InvyoX etc.
docker compose up -d --build      # build and start MongoDB, API, AI service, frontend
```

Setup needs a Software ID from InvyoX Cloud (see *Licence* below). To try InVenTO on your own
machine, either set `INVYOX_LICENCE_REQUIRED=false` in `.env` (development only), or run the local
InvyoX Cloud too: `docker compose --profile support-cloud up -d` with
`INVYOX_CLOUD_URL=http://invyox-cloud:7001` and `INVYOX_ALLOW_INSECURE_CLOUD_URL=true`
(console at http://localhost:7001/console/, see [docs/INVYOX_CONSOLE.md](docs/INVYOX_CONSOLE.md)).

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

### InvyoX support, add-ons and licence

Menu → **Support** lets the owner chat with InvyoX (each request becomes a tracked ticket) and,
when they choose, start a **Support Session**: pick exactly what InvyoX may do, read out a one-time
code, end it any time. Every remote change is signed by InvyoX, checked by the store against what the
owner approved, recorded under **Support → History** (who, what, why, old → new) and can be undone.
There is no hidden developer access, and no customer or business records are sent.

**Add-ons** (menu → Add-ons): features InvyoX builds just for one store — extra reports and dashboard
figures — without changing the shared software. The owner approves each one (seeing what data it
reads); it runs in a sandbox and can be switched off, removed or restored at any time.

**Licence:** every install needs a licence from InvyoX: setup claims the store's Software ID, and the
licence renews automatically on every check-in (valid 30 days). Until it is activated, if InvyoX
suspends the store, or if it can't check in for longer than that, InVenTO locks — only sign-in and
Support keep working — and unlocks at the next successful check-in. `INVYOX_LICENCE_REQUIRED=false`
turns this off for development only.
Architecture, trust model and APIs: [docs/INVYOX_SUPPORT.md](docs/INVYOX_SUPPORT.md).

### CI/CD and branch rules

Every push to every branch runs CI (typecheck, build, tests, Docker builds) and security checks
(secret scan, dependency audit, Semgrep). The rulesets in `.github/rulesets/` require changes to
`main` to come through pull requests with those checks passing; GitHub enforces them only on a public
repository or a GitHub Pro / Team plan, so on this private repository they are a convention. Each green `main` build is published to GitHub Container Registry (linux/amd64 and
linux/arm64) and released as Windows / Mac installer packages. Details:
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


## 🏃‍♂️ Local development (without Docker)

Run MongoDB 7.0 locally (or use Atlas), then start each service in its own terminal.

### 1. Backend (port 5001)

```bash
cd backend
npm install
cat > .env <<'EOF'
MONGO_URI=mongodb://localhost:27017/invento
PORT=5001
JWT_SECRET=dev-secret-change-me
INVYOX_LICENCE_REQUIRED=false
EOF
npm run dev
```

`PORT=5001` matters: without it the API listens on 5000, but the frontend's dev proxy expects 5001.

### 2. AI service (port 8000)

```bash
cd ai-service
python3 -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt
python -m intent.train                       # train the assistant's model (~20 s)
MONGO_URI=mongodb://localhost:27017/invento JWT_SECRET=dev-secret-change-me \
  uvicorn main:app --reload --port 8000
```

`JWT_SECRET` must match the backend's, so the AI service accepts the same sign-in tokens.

### 3. Frontend (port 5173)

```bash
cd frontend
npm install
npm run dev
```

Open http://localhost:5173. Vite proxies `/api`, `/api/ai` and `/socket.io` to the backend and AI
service, just like Nginx does in Docker.

### 4. First sign-in

A new database opens the **setup wizard**, which creates the owner's account (see *First-run store
setup* above). For a quick development login instead, run `npx ts-node scripts/seedAdmin.ts` in
`backend/`: it creates `admin@invento.com` / `admin123` — change that password before using the
database for anything real.

### Tests

`npm test` in `backend/`, `cloud/` and `frontend/` (backend and cloud tests need a `mongod` binary on
`PATH`; they start a throwaway one).

## 📂 Project Structure

```
InVenTO---AI-Powered-ERP-and-Inventory-System/
├── frontend/                 # React 19 + Vite SPA, served by Nginx (HTTP 5173 / HTTPS 5443)
│   ├── src/pages/            # Dashboard, Billing (POS), Inventory, Orders, Schemes, Stock audit, Support, Add-ons…
│   ├── src/components/       # Layout, camera scanner, voice assistant, invoice/tag/UPI components
│   ├── src/store/            # Redux Toolkit store and slices
│   ├── src/services/api.ts   # Axios API client (/api, /api/ai)
│   ├── nginx.conf            # Web server; proxies /api, /api/ai and /socket.io
│   └── tls/                  # Local CA + certificate for HTTPS on phones
├── backend/                  # Express + TypeScript API (port 5001) and Socket.IO
│   ├── src/routes/           # REST endpoints (auth, billing, inventory, accounting, reports, support…)
│   ├── src/models/           # Mongoose models
│   ├── src/assistant/        # Natural-language assistant and its tools
│   ├── src/support/          # InvyoX connector: licence, remote commands, diagnostics, repair
│   ├── src/plugins/          # Store add-ons running in a QuickJS sandbox
│   ├── scripts/              # Seed admin, fresh start, DB maintenance
│   └── test/
├── ai-service/               # Python FastAPI (port 8000): analytics, forecasts, intent model
│   └── intent/               # Self-trained intent classifier (dataset, model, training)
├── cloud/                    # InvyoX Cloud: support bridge, Support Console, CRM, licences (port 7001)
│   ├── src/                  # API, routes, CRM, signing, SLAs, ticket classification
│   ├── public/               # Support Console web app
│   └── scripts/              # Console account / MFA maintenance
├── installer/                # Store installers: Windows (.cmd + PowerShell), Mac (.command + sh), package.sh
├── docs/                     # CI/CD, InvyoX support and console guides
├── scripts/                  # setup-https.sh, apply-branch-rules.sh
├── bridge/                   # Kubernetes manifests generated by Docker Compose Bridge
├── test-support/             # Throwaway mongod for backend / cloud tests
├── .github/                  # CI, Security, CD and Release workflows; rulesets; Dependabot
├── docker-compose.yml        # Full stack for development
└── .env.example              # Environment variable template
```

Every file, with what it does: [.antigravity/walkthrough.md](.antigravity/walkthrough.md#2-project-file-structure).

## 🔧 Configuration

With Docker, all settings live in the root `.env` (template: [.env.example](.env.example)):

| Variable | Purpose |
|----------|---------|
| `JWT_SECRET`, `JWT_EXPIRES_IN` | Sign-in token secret (set a long random value) and lifetime |
| `CORS_ORIGIN`, `TZ` | Allowed browser origins for direct API access; store time zone (default `Asia/Kolkata`) |
| `TLS_HOSTS` | Addresses the HTTPS certificate covers (written by `scripts/setup-https.sh`) |
| `TWILIO_*` | Real SMS / WhatsApp delivery for campaigns (otherwise simulated) |
| `INVYOX_CLOUD_URL`, `INVYOX_CLOUD_PUBLIC_KEY` | InvyoX Cloud address and its command-signing public key |
| `INVYOX_LICENCE_REQUIRED` | `true` (default); `false` only for development |
| `CONNECTOR_SECRET_KEY` | Key that seals the store's connector secrets |
| `CONSOLE_JWT_SECRET`, `INVYOX_*`, `CRM_*`, `TICKET_CLASSIFIER` | InvyoX Cloud / Support Console (profile `support-cloud`) |

Without Docker, the backend reads `backend/.env` (`MONGO_URI`, `PORT`, plus the variables above) and
the AI service reads `MONGO_URI`, `JWT_SECRET` and `TZ` from its environment.

**Frontend**: nothing to configure — the app calls `/api` on its own address. Only if the API lives
elsewhere, set `VITE_API_BASE` (e.g. `https://erp.example.com/api`), `VITE_AI_BASE` and
`VITE_SOCKET_URL`.

## 🤝 Contributing

1. Create a branch from `main` (`git checkout -b feature/my-change`)
2. Commit and push it; CI and the security checks run on every push
3. Open a pull request into `main` and merge it once all checks pass
   (see [docs/CI_CD.md](docs/CI_CD.md) and [.github/pull_request_template.md](.github/pull_request_template.md))

## 📄 License

This project is licensed under the MIT License.
