# InVenTO Gap Analysis And Implementation Prompt

## Current Product Direction

InVenTO is intended to be a configurable Indian business-management and ERP platform for many types of businesses. The setup flow should let an owner choose their business type, then enable the workflows, rules, documents, compliance checks, and terminology needed for that vertical.

The current implementation is the first vertical: jewellery retail. Because of that, much of the code and documentation currently centers on jewellery workflows such as metal rates, HUID, GST jewellery invoices, old-gold exchange, schemes, tags, stock audits, and counter billing. The product gap is not just to harden the jewellery app, but to keep the architecture ready for additional business types without forking the codebase.

## Current Project Shape

The current codebase includes:

- React 19 + Vite frontend
- Express + TypeScript + Mongoose backend
- FastAPI AI/analytics service
- MongoDB persistence
- Docker Compose and generated Kubernetes manifests
- Features for billing, inventory, customers, staff, reports, accounting, schemes, orders, stock audits, messaging, and assistant queries

The app builds successfully:

- `backend`: `npm run build` passed
- `frontend`: `npm run build` passed
- `backend`: `npm run lint` passed because it runs `tsc --noEmit`
- `npm audit --omit=dev --audit-level=high` found 0 vulnerabilities in backend and frontend

## Priority Gaps

### 1. Platform Architecture Is Still Too Jewellery-coupled

The long-term product is multi-business ERP, but the current implementation is heavily coupled to jewellery terminology and workflows across routes, settings, billing, inventory, reports, assistant prompts, UI copy, and docs. That is acceptable for the first vertical, but it should be made intentional before adding a second vertical.

Acceptance target:

- Define a clear business-type/vertical contract for setup, modules, permissions, invoice formats, inventory attributes, pricing engines, tax/compliance rules, reports, assistant intents, and navigation.
- Keep jewellery as the first vertical implementation behind that contract.
- Avoid hardcoding jewellery-specific assumptions into shared ERP primitives where future verticals will need different behavior.
- Add a documented path for adding the next business type without branching or duplicating the app.
- Audit existing UI/API copy so shared platform areas say "business/store/company" where appropriate, and jewellery language appears only inside the jewellery vertical.

### 2. No Automated Test Coverage

There are no app-level test files, no test scripts in `backend/package.json` or `frontend/package.json`, and no CI workflow. This is the biggest delivery risk because the app handles stock movement, invoice numbering, GST, customer dues, scheme redemptions, and ledger posting.

Acceptance target:

- Add backend unit/integration tests for pricing, GST split, bill creation, stock reservation, payment receipt, invoice cancellation, role permissions, settings sanitization, and imports.
- Add frontend tests for login/setup gates, billing flows, protected routes, scanner entry behavior, and critical settings screens.
- Add AI service tests for auth enforcement, analytics endpoints, and intent model fallback behavior.
- Add a CI workflow that runs backend typecheck/tests, frontend lint/build/tests, AI tests, and vulnerability checks.

### 3. Store-personalization Experience Is Not Yet A First-class Product Layer

The goal is for each owner to feel InVenTO is their own store's software, not a traditional one-size-fits-all company ERP with a few settings. The current setup/customization flow has important jewellery-specific controls, but personalization should become a product layer that adapts terminology, forms, documents, workflows, dashboard priorities, role names, numbering, print formats, language, and module visibility around the owner's business.

Acceptance target:

- Treat setup as a guided store-personalization journey, not only configuration capture.
- Support owner-defined terminology, document labels, item attributes, customer/supplier language, staff role labels, number prefixes, dashboard KPIs, invoice/tag/receipt formats, message templates, and enabled workflows.
- Make the UI consistently reflect the owner's chosen business identity, business type, region, language preferences, and working style.
- Add a preview/review step so owners can see how their store software will look before completing setup.
- Keep personalization data structured so it can power future verticals without hardcoded UI branches.
- Document the difference between shared platform settings, vertical defaults, and per-store personalization overrides.

### 4. Multi-document Business Operations Are Not Transactional

Billing uses atomic stock reservation guards, but invoice creation still performs many separate writes: stock reservation, scheme/advance claims, customer PAN update, invoice creation, old-metal insert, ledger posting, customer totals, scheme/order updates, and activity logging. If one write fails after another succeeds, the system can leave stock, invoices, ledgers, and customer balances inconsistent.

Acceptance target:

- Wrap critical workflows in MongoDB sessions/transactions where MongoDB deployment supports it.
- Cover invoice creation, approval conversion, payment receipt, sale cancellation, purchases, scheme installments/redemptions, order delivery, and accounting vouchers.
- Add idempotency keys or retry-safe guards for user-triggered financial operations.
- Add reconciliation checks to detect and repair existing drift between invoices, inventory, journals, customers, schemes, orders, and old-metal stock.

### 5. Security Hardening Is Incomplete

There are good basics: JWT auth, role checks, login throttling, active-account revalidation, and CORS controls. Remaining gaps:

- `JWT_SECRET` falls back to a hardcoded default.
- The backend lacks standard HTTP hardening middleware such as `helmet`.
- There is no broad rate limiting for API routes beyond login.
- Socket authentication verifies token signature but does not re-check active account/token version like HTTP auth does.
- AI service allows `allow_origins=["*"]`; JWT limits data access, but origin policy is looser than the main API.
- Runtime secrets in generated Kubernetes manifests are literal values rather than Kubernetes Secret references.

Acceptance target:

- Fail startup in production if `JWT_SECRET` is missing or a known default.
- Add `helmet`, request-size rules per route, API rate limits, and clear CORS tests.
- Reuse current account/token-version validation for socket connections.
- Tighten AI CORS to configured origins or same-origin proxy use.
- Move Kubernetes sensitive env vars into Secret/ConfigMap templates.

### 6. Frontend Lint Is Failing

`npm run lint` in `frontend` fails with 304 problems: mostly `@typescript-eslint/no-explicit-any`, several hook dependency warnings, and at least one React hook rule issue in `frontend/src/pages/Analytics.tsx` where `loadData` is referenced before its declaration.

Acceptance target:

- Introduce shared API DTO/domain types instead of `any` across services, pages, and store slices.
- Fix React hook dependency and declaration-order issues.
- Decide whether strict no-explicit-any is realistic immediately. If not, tune ESLint intentionally and create a typed migration plan.
- Make frontend lint pass in CI.

### 7. Documentation Is Stale And Contradictory

README claims Next.js, Tailwind CSS, and Gemini AI, while the actual project uses Vite/React/CSS and a local AI/intent service. The README also contains placeholder login credentials and old structure references.

Acceptance target:

- Rewrite README around the current stack and current first-run setup flow.
- Add accurate local development instructions for all three services.
- Document production hardening, backups, restore, migrations, tests, and support runbooks.
- Split future product roadmap from current product documentation.

### 8. Backup, Restore, Migration, And Recovery Workflows Are Missing

The product roadmap mentions encrypted backups, restore, migration, and self-healing diagnostics, but the repo has no operational scripts or runbooks for these. This is a serious gap for a store system with customer data, tax invoices, stock counts, ledgers, and local MongoDB volumes.

Acceptance target:

- Add `scripts/backup`, `scripts/restore`, and `scripts/verify-backup` workflows for Docker Compose deployments.
- Add documented restore drills and retention guidance.
- Add migration/versioning strategy for MongoDB schema changes.
- Add a reconciliation command for invoices, stock, ledgers, customer totals, schemes, orders, and old-metal stock.

### 9. Deployment Manifests Need Productization

Docker Compose is usable, but Kubernetes manifests look generated and include placeholder/default secrets, no probes, no resource requests/limits, and no production storage/security conventions.

Acceptance target:

- Add readiness/liveness probes for backend, frontend, AI service, and MongoDB.
- Add resource requests/limits and non-root container policies where possible.
- Replace literal secret env values with Secret references.
- Add backup/restore storage guidance for MongoDB and TLS CA volumes.
- Add a production deployment checklist.

### 10. Observability And Support Diagnostics Are Thin

The app logs to console and has basic health endpoints, but there is no structured logging, request IDs, audit export, metrics, alerting, or support bundle.

Acceptance target:

- Add request IDs and structured JSON logs.
- Add error reporting hooks and operational metrics.
- Add support-bundle export that redacts secrets and can include app version, health, logs, environment summary, settings summary, and recent failed operations.
- Add admin-facing reconciliation/diagnostic screens or CLI commands.

### 11. AI/Analytics Service Needs Evaluation And Operational Guardrails

The local classifier and analytics design is promising, but there are no automated evals, model report checks, feedback-data governance, or service-level monitoring.

Acceptance target:

- Add pytest coverage for auth, endpoint behavior, empty-data behavior, and role restrictions.
- Add model training/evaluation checks that fail when accuracy drops below a threshold.
- Document feedback retention and retraining behavior.
- Add health/readiness checks that cover MongoDB and model availability.

## Implementation Prompt

For the InvyoX remote support console, support-mode, store connector, dynamic personalization, remote commands, and product-intelligence plan, also read `INVYOX_SUPPORT_CONSOLE_LOOP_PROMPT.md`. That file is the loop-engineered implementation prompt for building the owner-support and remote-assistance architecture without store-specific code forks or hidden developer backdoors.

The support-console prompt now explicitly includes these concrete follow-up gaps:

- enrollment/license code gate and per-IP rate limiting at `/register`
- `request_diagnostics` command with `diagnostics` scope
- `DiagnosticBundle` model with TTL retention
- retention policies for tickets, cloud audit, and failed `support_outbox` items
- LLM-backed `TicketClassifier` with keyword fallback
- outbound WebSocket push channel from connector to cloud
- console MFA, httpOnly cookie auth, CSP, and per-agent audit export
- personalization handlers, sensitive feature/module toggles, and `VerticalPackage` extraction for jewellery defaults
- multi-device tracking beyond only the backend host
- shared protocol package once npm workspaces are introduced

Use this prompt in a follow-up coding session:

```text
You are working in the InVenTO repository at /Users/jasshroff/Developer/InVenTO/InVenTO---AI-Powered-ERP-and-Inventory-System.

Your mission is to close the highest-risk project gaps without rewriting the product. Treat InVenTO as a platform-first Indian business ERP, with jewellery retail as the first implemented vertical. Protect invoice, stock, customer, ledger, GST, scheme, order, and old-metal consistency in the current jewellery vertical while keeping shared architecture ready for future business types.

Start by reading GAP_ANALYSIS_PROMPT.md, README.md, backend/package.json, frontend/package.json, docker-compose.yml, backend/src/index.ts, backend/src/middleware/auth.ts, backend/src/routes/billing.ts, backend/src/services/ledger.ts, frontend/src/services/api.ts, frontend/src/pages/Analytics.tsx, ai-service/main.py, and the Docker/Kubernetes files.

Prioritize the work in this order:

1. Clarify the platform/vertical boundary:
   - Define the business-type contract for setup, modules, permissions, inventory fields, pricing, compliance, documents, reports, assistant intents, and navigation.
   - Keep jewellery behavior as the first vertical implementation.
   - Move or mark jewellery-specific assumptions so shared ERP primitives remain reusable.
   - Update docs and copy to describe InVenTO as a multi-business ERP platform, not only a jewellery ERP.

2. Make store personalization a first-class layer:
   - Refactor setup into a guided personalization flow where the owner shapes terminology, workflows, documents, numbering, role labels, dashboard KPIs, language/regional preferences, and enabled modules.
   - Separate shared platform settings, vertical defaults, and per-store overrides.
   - Ensure navigation, forms, invoices, tags/receipts, messages, dashboard cards, and assistant responses use the owner's chosen identity and terminology.
   - Add a setup preview/review step so owners feel the software is becoming their own store system.

3. Add a real quality gate:
   - Backend: add Jest or Vitest plus Supertest and mongodb-memory-server where useful.
   - Frontend: add Vitest + React Testing Library.
   - AI service: add pytest.
   - Add package scripts for test, test:ci, lint, typecheck where missing.
   - Add a GitHub Actions workflow that runs backend install/typecheck/tests/audit, frontend install/lint/build/tests/audit, and AI service tests.

4. Add focused high-value tests before broad refactors:
   - Pricing and GST split utilities.
   - Billing invoice creation and stock reservation under concurrent attempts.
   - Payment receipt cannot over-collect.
   - Invoice cancellation restores stock and posts reversal behavior.
   - Auth and role permission denial paths.
   - Analytics page loading/fallback behavior.
   - AI auth enforcement and empty-data analytics responses.

5. Harden security defaults:
   - Make production startup fail if JWT_SECRET is absent or a known default.
   - Add helmet and sensible API rate limiting.
   - Re-check active account and token_version for Socket.IO connections.
   - Tighten AI CORS to configured origins or same-origin-only deployment.
   - Keep local LAN usability intact.

6. Improve transactional safety:
   - Introduce a transaction helper for MongoDB session workflows.
   - Apply it first to sale invoice creation, approval conversion, invoice cancellation, payment receipt, and ledger posting.
   - Add fallback behavior or explicit documented limitation for standalone MongoDB deployments that cannot support transactions.
   - Add reconciliation scripts/tests to detect invoice-stock-ledger-customer drift.

7. Fix frontend lint strategically:
   - Fix the Analytics hook/declaration issue.
   - Add shared DTO/domain types for the most-used API objects.
   - Reduce no-explicit-any in API services, store slices, and critical billing/inventory/accounting pages.
   - Make npm run lint pass, either by typing the app properly or by intentionally relaxing only the rules that are not realistic yet.

8. Update documentation and operational runbooks:
   - Rewrite README so it accurately says Vite/React, Express/TypeScript, FastAPI, MongoDB, and local AI service.
   - Make README clear that InVenTO is a configurable ERP platform for Indian businesses, with jewellery as the first implemented business type.
   - Add current local dev instructions and Docker instructions.
   - Add backup, restore, migration, and production-hardening sections.
   - Add support/diagnostics guidance.

9. Productize deployment:
   - Add health/readiness endpoints where missing.
   - Add Docker/Kubernetes probes, resource limits, and secret references.
   - Avoid committing real secrets or generated local artifacts.

Definition of done:

- Backend build/typecheck/tests pass.
- Frontend build/lint/tests pass.
- AI service tests pass.
- npm audit high-level checks pass for backend and frontend.
- CI workflow exists and matches the local commands.
- README no longer contradicts the actual stack or product direction.
- Shared architecture clearly separates platform concepts from jewellery-specific vertical behavior.
- Store personalization is modeled as a first-class layer so each owner can make InVenTO feel like their own business software.
- At least one critical billing workflow has transaction coverage or an explicit tested consistency strategy.
- The implementation avoids broad visual redesign and keeps existing user workflows intact.
```

## Verification Commands Used During Analysis

```bash
cd backend && npm run build
cd backend && npm run lint
cd backend && npm audit --omit=dev --audit-level=high

cd frontend && npm run build
cd frontend && npm run lint
cd frontend && npm audit --omit=dev --audit-level=high
```
