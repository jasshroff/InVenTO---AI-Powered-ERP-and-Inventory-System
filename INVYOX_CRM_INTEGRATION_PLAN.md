# InvyoX CRM Integration Plan And InVenTO Connection Audit

Date: 2026-10-05. Audience: InvyoX founders, support, sales, engineering, and Claude implementing the work.

## 1. Product Decision

Build CRM inside the existing InvyoX Support Console and cloud service. InvyoX's customers are the businesses using InVenTO. This CRM manages those relationships; InVenTO's retail customer, invoice, inventory, and accounting databases remain store-local.

Use the existing cloud Express/Mongoose stack and reuse store registration, Software IDs, tickets, signed commands, owner consent, diagnostics retention, and audit infrastructure. External CRM providers are optional adapters after the internal foundation works. Do not make an external CRM mandatory for activation or offline operation.

Deliver these workflows:

1. Lead -> qualification -> demonstration -> proposal -> won/lost.
2. Won deal -> account -> issued Software ID -> activation -> onboarding -> active customer.
3. Customer -> ticket -> assigned agent -> resolution -> follow-up.
4. Customer -> renewal reminder -> verified commercial change -> existing plan-code workflow.
5. At-risk customer -> success task -> contact -> tracked outcome.
6. Repeated support problem -> linked engineering issue -> release -> customer notification.

## 2. Current Implementation And Connection Audit

Source inspection covered `cloud/public/index.html`, `cloud/src/app.ts`, both cloud routers, the store connector, local support router, frontend API client and Support page, Docker Compose, and existing cloud integration tests.

| Connection | Source result | Implication |
| --- | --- | --- |
| Cloud root -> `/console/` | Redirect and static mount exist | Entry point is wired |
| Console UI -> `/v1/console/*` | Inspected UI calls have matching router methods | No missing endpoint identified in these calls |
| InVenTO `/support` -> local `/api/support/*` | Frontend methods match local support routes and backend mount | Main Support page is wired |
| Local connector -> `/v1/connector/register` | Matching POST route | Activation path exists |
| Connector -> heartbeat, enrollment, tickets, sessions, revoke, command results | Matching cloud routes exist | Main protocol paths are present |
| Software ID search -> store | GET accepts internal store ID or normalized Software ID | Search links resolve at source level |
| `/support?tab=licence` | Support reads the query parameter; licence pane is owner-only | Documented owner activation link exists |
| Console store -> tickets/diagnostics | In-page navigation functions exist | Records can be opened within the console |
| Console record URL -> refresh/share/back | `show()` selects an in-memory view; no persistent record route | Missing navigation capability; record links cannot be reliably shared |
| Console -> customer's live InVenTO installation | No verified installation URL/deep-link mechanism found in inspected flow | Missing capability, not evidence of a broken existing URL |
| Docker backend -> cloud | Compose passes configurable `INVYOX_CLOUD_URL`; cloud profile is optional | Deployment must enable/configure the cloud explicitly |
| Production domain, certificate, proxy routes | No deployed target supplied or tested | Live connectivity remains unverified |

The example `INVYOX_CLOUD_URL` is blank. This is an intentional unconfigured state, not a dead link. For Compose, the backend uses `http://invyox-cloud:7001`; a browser on the host uses `http://localhost:7001/console/`. These addresses are not interchangeable. Store configuration must point at the cloud origin, without `/console` or `/v1/connector`, because the connector appends protocol paths itself.

### Confirmed gaps and fixes to schedule

- Add persistent console record navigation, preferably `/console/#/accounts/:id`, `/console/#/stores/:id`, `/console/#/tickets/:id`, and `/console/#/diagnostics/:id` initially. Hash routing works with the current static mount without a server fallback. Authenticate before loading the target and preserve the target through login.
- Add explicit not-found, forbidden, expired diagnostic, offline store, and loading states; support browser back/forward and refresh.
- Validate `INVYOX_CLOUD_URL` as an origin at startup. Require HTTPS outside explicit development configuration. Reject embedded credentials, query strings, fragments, and accidental console/API suffixes with an actionable configuration error.
- Whitelist valid Support tabs and synchronize tab state with URL changes. Current initialization accepts an arbitrary owner `tab` string, which can produce an empty pane, and only initializes state once. Test invalid tabs and navigation while the page is mounted.
- Add account links to store, ticket, diagnostic metadata, and onboarding records once CRM exists. Resolve canonical IDs server-side.
- An optional "Open InVenTO" link must use a verified deployment URL or registered app scheme. Never assume a customer's localhost address is reachable from an agent computer. Never include credentials, PINs, or session codes in links. Prefer instructions the owner can open when the installation is LAN-only.
- A console agent's permission to view CRM never grants remote access. Continue using an owner-started, scoped, expiring session for every remote command.

### Validation scope

Source matching is not proof that a deployed service is reachable. The existing cloud suite checks registration, Software IDs, enrollment, tickets, sessions, commands, store isolation, and diagnostics. Record its actual result in the audit verification addendum below. Add browser navigation tests and a store-to-cloud end-to-end harness because the cloud suite alone does not verify every browser/client interaction.

## 3. Console Experience

Add navigation for Overview, Inbox, Accounts, Contacts, Leads, Deals, Tasks, Onboarding, Renewals, Reports, and Settings. Keep existing Stores, Sessions, Diagnostics, Add-ons, Plan Codes, and Audit accessible according to permissions.

Account detail is the central workspace: business profile, relationship owner, contacts, lifecycle stage, stores/Software IDs, plan summary, onboarding progress, open tickets, tasks, opportunities, renewals, and activity timeline. Use tabs and dense tables; preserve list filters when returning from a record.

The ticket panel shows account context and permits assigning an agent, adding internal notes, creating a follow-up task, and linking a deal or engineering issue. Internal content must never enter the store-visible message projection.

Overview shows unassigned tickets, overdue follow-ups, onboarding blockers, renewals due, and stale pipeline. Show metric freshness and drill-down links. Do not label a customer at risk solely because an offline-first installation has not checked in.

## 4. Data Model

All mutable CRM entities have a generated ID, timestamps, creator/updater, integer `version`, archive state, and explicit ownership/access fields. Use existing immutable `store_id` as the installation link; Software ID is a lookup/display key. One account may own multiple stores. Preserve prospect accounts without installations.

| Entity | Required fields and rules |
| --- | --- |
| CrmAccount | name, lifecycle, business_type, city/state, account_owner_id, team_id, source, tags; lifecycle: prospect/trial/onboarding/active/at_risk/churned; stage changes record reason |
| CrmStoreLink | account_id, store_id, linked_by, linked_at; unique store_id; historical relinking recorded and privileged |
| CrmContact | account_id, name, role/title, bounded email/phone, preferred channel, verified fields, communication preferences, provenance; contacts are business representatives |
| CrmLead | account_id/contact_id, source, owner_id, status, qualification, next_action_at; deduplicate with explicit review rather than automatic merges |
| CrmDeal | account_id, pipeline_id, stage_id, owner_id, amount_minor, currency, expected_close_at, lost_reason, product/plan intent; stage transition history |
| CrmPipeline | ordered stages, terminal won/lost flags, allowed transition policy; archive stages rather than deleting used stages |
| CrmActivity | account_id, optional contact/deal/ticket/store links, kind, occurred_at, actor, visibility, summary; kinds: note/call/meeting/email/support/system; store call outcomes without recording calls by default |
| CrmTask | account_id, assignee_id, team_id, due_at, status, priority, related entity, reminder policy; pending/in_progress/done/cancelled |
| CrmOnboarding | account_id, store_id, template_version, checklist items, owners, due dates, blockers; completion requires explicit evidence |
| CrmRenewal | account_id, optional store_id, due_at, commercial reference, amount_minor/currency, owner_id, status; reminders do not change licences |
| CrmConsent | contact_id, channel, purpose, status, source, recorded_at, evidence reference; separate outreach preferences from diagnostic/add-on consent |
| CrmIntegration | provider, encrypted secret reference, scopes, status, mapping version, last_success_at; never return secret values |
| CrmExternalLink | provider, external_id, entity_type, entity_id; compound unique external identity |
| CrmSyncEvent | event_id, source, event_type, payload_version, target_id, attempts, next_attempt_at, processing status; bounded retention |

Avoid copying full ticket threads and diagnostics into activity records. Store event references and short permitted summaries; evaluate access when resolving references. Existing retention can delete tickets/diagnostics, so timeline links must tolerate deletion and show an unavailable state.

Indexes: account owner/team/lifecycle; contact account and normalized lookup fields; deal pipeline/stage/owner; task assignee/status/due_at; timeline account/occurred_at/id; onboarding store; renewal due/status. Use compound cursor indexes rather than unlimited collection scans. Decide retention per entity before adding TTL indexes; do not apply diagnostic TTL to commercial CRM data.

## 5. Secure API Contract

New internal routes live under `/v1/console/crm`. They require console identity and server-side permission checks. Connector credentials and InVenTO user tokens are never accepted as console credentials.

| Methods and path | Permission | Behavior |
| --- | --- | --- |
| GET, POST `/accounts` | account.read / account.create | Bounded search/list or create |
| GET, PATCH `/accounts/:id` | account.read / account.update | Object access check; optimistic concurrency |
| POST `/accounts/:id/archive` | account.archive | Require reason; retain references |
| POST `/accounts/:id/store-links` | account.link_store | Validate store and existing link; audited |
| GET `/accounts/:id/timeline` | activity.read | Filtered projections with cursor |
| GET, POST `/contacts` | contact.read / contact.create | Account-scoped access |
| GET, PATCH `/contacts/:id` | contact.read / contact.update | Explicit writable fields |
| POST `/contacts/:id/preferences` | contact.preferences | Record source/evidence and actor |
| GET, POST `/leads` | lead.read / lead.create | Scoped pipeline intake |
| GET, PATCH `/leads/:id` | lead.read / lead.update | Qualification and next action |
| POST `/leads/:id/convert` | lead.convert | Idempotent account/deal creation; no automatic licence issuance |
| GET, POST `/deals` | deal.read / deal.create | Currency and amount validation |
| GET, PATCH `/deals/:id` | deal.read / deal.update | No arbitrary stage mutation |
| POST `/deals/:id/transitions` | deal.transition | Validate stage and terminal fields; version check |
| GET, POST `/activities` | activity.read / activity.create | Internal by default; append-only corrections |
| GET, POST `/tasks` | task.read / task.create | Owned/team tasks |
| PATCH `/tasks/:id` | task.update | Assignee access and status validation |
| GET, POST `/onboarding` | onboarding.read / onboarding.create | Template snapshot per installation |
| PATCH `/onboarding/:id/items/:itemId` | onboarding.update | Update allowed item fields only |
| GET, POST `/renewals` | renewal.read / renewal.create | Commercial records only |
| PATCH `/renewals/:id` | renewal.update | Audited status changes |
| GET `/reports/:reportKey` | report.read | Allow-listed reports; field restrictions |
| POST `/exports` | crm.export | Queued bounded export, audited and expiring |
| GET `/exports/:id` | crm.export | Same access scope; download authorization rechecked |
| GET, POST `/integrations` | integration.read / integration.manage | Masked configuration; provider allow-list |
| POST `/integrations/:id/sync` | integration.manage | Queue job, return 202 |
| POST `/integrations/:id/disconnect` | integration.manage | Revoke access; stop jobs; remove secrets |

Extend existing ticket routes with assignment, team, SLA, internal notes, and related account/task/deal IDs. Use separate internal-note storage/projection and permissions rather than adding internal messages to an array currently serialized for the owner.

List contract: `limit` defaults to 25 and caps at 100; signed/validated cursor; allow-listed sort/filter fields; `items`, `next_cursor`, `request_id`. Object contract: explicit DTO fields and `version`. Reject unknown writable fields and Mongo operators. PATCH requires matching version and returns 409 on conflict. Create/convert/transition/sync accept an `Idempotency-Key` scoped to actor and operation, with payload digest and bounded retention.

Errors: 400 invalid request, 401 unauthenticated, 403 denied, 404 unavailable object, 409 conflict, 413 oversized payload, 429 limited, 503 temporarily unavailable. Return stable `code`, human-readable `message`, safe field errors, and `request_id`; never stack traces or secret values. Declare every operation and permission in OpenAPI.

## 6. Authentication And Authorization

Current console uses a 12-hour JWT held in sessionStorage and two roles (`agent`, `admin`). Add revocable server-managed sessions in Secure, HttpOnly cookies for console web access, MFA for staff, bounded idle/absolute lifetimes, logout, session listing/revocation, and forced revocation on account disable or credential changes. Migrate the UI and API together; retire web bearer tokens after a defined compatibility window.

Cookie-authenticated mutations require CSRF token validation and trusted Origin checks. Set explicit JWT issuer/audience/algorithm if JWTs remain for service identities. Apply shared rate limits to login, MFA challenges, exports, and integration actions. Set CSP after externalizing inline console scripts/styles or adopting tested nonces. Configure trusted reverse proxies explicitly.

Recommended roles: support_agent, support_lead, sales, customer_success, finance, admin, and scoped integration_service. Map roles to granular permissions, then apply account/team/object policies. Existing remote-command authorization remains a separate permission family. Sales cannot rotate credentials, disable stores, read diagnostics, install add-ons, or issue commands merely by accessing an account.

| Role | Default access |
| --- | --- |
| Support agent | Assigned/team accounts and tickets; limited contact fields; tasks and internal notes |
| Support lead | Support queues, assignment, SLA configuration, team reporting |
| Sales | Assigned leads/deals/accounts; commercial fields; no diagnostics or remote control |
| Customer success | Assigned onboarding, tasks, contacts, renewals and customer context |
| Finance | Commercial/renewal fields and verified payment references; no remote control |
| Admin | Configuration and privileged operations; sensitive actions still audited |
| Integration service | Specific provider operations and entity fields; no interactive staff powers |

Enforce object permissions in database queries and field permissions in DTOs; list, detail, search, export, and background jobs follow the same policy. Mask contact details where appropriate. Encrypt secrets with a managed key or secret store; audit access and rotation without logging secret material.

Do not ship payments or licence automation driven only by a deal marked won. Any commercial entitlement change must reuse the existing authorized licensing/enrollment flow and record a verified source and actor.

## 7. InVenTO Synchronization

Cloud owns CRM accounts, internal notes, sales stages, assignments, tasks, and renewals. Store owns its configuration, business records, diagnostic/add-on consent, and local session revocation. Cloud Store remains the source of installation identity and licence status.

On first activation, create/link an account using immutable store identity, not a fuzzy name match. Backfill existing stores with a review report and unique link constraints. Allow reviewed grouping of multiple stores under one customer. An issued-but-unclaimed Software ID is an onboarding event, not proof of an active customer.

Map existing cloud events to CRM timeline events: ID issued, store registered, heartbeat status transition, ticket created/replied/resolved, diagnostic metadata created, plan code applied, and session started/ended. Do not create one timeline row per heartbeat. Coalesce health transitions and use unique event IDs.

Add connector CRM profile sync only if needed: an allow-listed business/contact projection, explicit owner selection, schema version, store-bound identity, and contact-preference provenance. Do not silently import owner email/phone into marketing tools. Store tokens can write only their own approved profile; they cannot access CRM lists or internal notes.

Use a durable event/outbox mechanism, idempotent consumers, retries with jitter/backoff, a dead-letter queue, and replay tools. Commit domain changes and outbox records atomically using supported Mongo transactions, or implement a documented reconciliation fallback for deployments without transactions. Never emit a successful sync event before its domain write is durable.

Keep ticket messaging compatible with offline retries and existing client_message_id deduplication. CRM outages must not break activation, support messaging, heartbeat, signed licence renewal, or local business operation.

## 8. Optional External CRM And Communication Tools

Build a provider interface for contact/account/deal mapping, OAuth connect/disconnect, incremental sync, webhook verification, and conflict handling. Choose the first provider after confirming the team's actual tool; do not implement several speculative adapters.

Use provider-specific OAuth endpoints, exact registered redirect URIs, one-time state bound to the initiating staff session, minimal scopes, encrypted refresh tokens, rotation, and connection revocation. Map external IDs using unique records, never by email alone. Define a field ownership matrix before enabling two-way sync. External CRM must not own InVenTO licence state or store identity.

Inbound webhooks live outside the console-session router at a provider-specific `/v1/integrations/:provider/webhooks/:connectionId`. Verify the provider's exact raw-body signature scheme before parsing/processing, check timestamp/replay protection where supported, deduplicate event IDs, and enqueue durable work before returning success. A URL connection ID is not authentication. Rate-limit body size and intake.

Outbound destinations are configured from approved providers; prevent requests to loopback/private/link-local/metadata networks, recheck resolved destinations, and constrain redirects. Do not offer a generic unrestricted "fetch this CRM URL" endpoint. Strip secret headers across redirects.

Email/WhatsApp sending is a later opt-in feature with contact preferences, provider approval/configuration, template review, delivery status, deduplication, and unsubscribe handling. Drafting an activity or task does not send a message. Keep internal notes out of outbound templates and provider payloads.

## 9. Reporting And Automation

Reports: lead conversion by source, pipeline value by currency, onboarding completion/blockers, first human response, resolution time, overdue tasks, renewals due, and account activity. Use documented definitions and drill-down queries. Do not count AI acknowledgments as human responses. Do not combine unlike currencies without explicit conversion sources and dates.

Start with explainable account health: unresolved severity, repeated incidents, onboarding blockers, overdue renewal, recent human contact, and confirmed customer feedback. Show factor contributions and freshness; allow reasoned overrides. Offline status alone is not churn.

Automation rules use allow-listed triggers/actions: ticket resolved -> follow-up task; deal won -> onboarding draft; renewal due -> assigned reminder; prolonged unresolved blocker -> escalation. Persist run IDs and outcomes. Rate-limit loops and batch runs. Require previews for bulk changes. Automated actions do not run remote commands or send outreach without separately authorized workflows.

## 10. Implementation Sequence

| Phase | Deliverable | Exit criteria |
| --- | --- | --- |
| 0: Connection baseline | URL/tab validation, persistent console links, protocol and browser tests, deployment checklist | Valid record links survive refresh; wrong targets show clear states; existing support suite passes |
| 1: Security foundation | Sessions/MFA/CSRF, granular permissions, scoped DTOs, OpenAPI and audit conventions | Unauthorized identities and cross-account requests denied; revocation effective |
| 2: Accounts and contacts | Models, safe backfill, store links, account view, contact preferences | Every existing store mapped or listed for review; prospect and multi-store flows work |
| 3: Support CRM | Assignment, notes, tasks, timeline, SLA, account context | Owner never receives internal fields; queue and follow-up work end to end |
| 4: Sales CRM | Leads, deals, pipelines, conversion and reports | Idempotent conversion; audited transitions; no implicit licence change |
| 5: Success and renewals | Onboarding, blockers, renewal records, explainable health | Reminders assigned; commercial changes use existing privileged flow |
| 6: External integration | One selected provider, encrypted OAuth, webhooks, retries/reconciliation | Duplicate/replayed events safe; disconnect stops jobs; no secret leaks |
| 7: Operational rollout | Monitoring, exports, backup/restore exercise, pilot and training | Pilot workflows pass; rollback and runbooks exercised |

Use feature flags per module and integration. Estimate dates after Phase 0 verifies runtime and Phase 1 clarifies authentication migration; treat these as dependency phases, not promised week-long milestones.

## 11. Tests And Operational Acceptance

Required tests include unauthenticated/expired/revoked sessions; CSRF; every role-operation combination; another account/team's identifiers; unauthorized list/search/export fields; unknown payload fields; optimistic concurrency; idempotency collisions; duplicate conversion; store relinking; internal-note isolation; timeline source deletion; contact preferences; provider signature/replay failures; SSRF cases; retries and dead-letter replay.

End-to-end path: create lead -> convert -> issue Software ID using admin permission -> activate test store -> link account -> send owner ticket -> assign agent -> add internal note -> reply -> reconnect owner -> verify only public reply -> create follow-up -> finish onboarding. Repeat ticket delivery offline, then recover without duplicates. Run existing signed-command and licence tests unchanged.

Browser acceptance: console root, authenticated record deep links, login redirect target, refresh, back/forward, invalid IDs, invalid Support tabs, forbidden manager panes, expired diagnostics, mobile overflow, keyboard forms, empty/error states. Use disposable data and local test instances.

Deployment acceptance: cloud origin HTTPS and certificate, `/v1/meta`, `/console/`, authenticated console API, backend outbound network/DNS, pinned signing key, registration/heartbeat, proxy prefix preservation, static assets, CSP, cookie attributes, and clock skew. Never print credentials in probe logs. Probe known deployed targets only when supplied/configured; do not invent a production domain.

Monitor CRM endpoint latency/errors, forbidden access, queue lag, retries/dead letters, webhook replays, export volume, auth failures, and stale sync. Add request IDs and redacted logs. Keep security audit separate from user-facing timeline; bound retention and record access to exports and sensitive contacts.

Migration: dry-run inventory and mapping report; back up cloud data; create indexes; batch backfill; reconcile counts; enable to internal pilot; expand gradually. Rollback disables CRM flags and stops workers while preserving new data. Preserve existing support and licence routes throughout rollout.

## 12. Claude-Ready Execution Prompt

```text
You are implementing CRM inside InvyoX Support Console for InVenTO.
Read INVYOX_CRM_INTEGRATION_PLAN.md, docs/INVYOX_SUPPORT.md,
CLAUDE_SUPPORT_CONSOLE_ACTION_PLAN.md, and repository instructions first.
Inspect current source and git status; work with existing local changes.

Implement one dependency phase at a time, starting with Phase 0.
For Phase 0, validate Support tab handling and cloud-origin configuration,
add persistent console record navigation compatible with its static mount,
and add focused navigation/contract checks. Reproduce reported gaps first.
Keep production URL reachability explicitly unverified unless a target exists.

Before Phase 1, define an OpenAPI permission contract and implement the
authentication migration with revocation, MFA, CSRF, and policy tests.
Then implement accounts/contacts and a resumable dry-run store-link backfill.
Use existing Express/Mongoose patterns and store_id for installation links.
Every endpoint must authenticate, authorize the object and fields, validate
input, bound list/export work, and audit meaningful changes.

Keep internal notes, CRM contacts, and sales data out of store-visible ticket
DTOs and diagnostic bundles. Preserve owner consent, session expiry/revocation,
signature verification, outbox deduplication, and existing licence flows.
Never grant remote command access through a CRM role or mark a deal won to
change a licence. Do not send outreach or connect real external accounts
while developing; use mocks until a provider is explicitly configured.

Complete implementation and relevant tests for each phase. Report changed
files, actual test outcomes, remaining runtime limitations, migration steps,
and the next phase. Do not claim endpoint or deployment verification from
source inspection alone. Update this plan's verification addendum with evidence.
```

## 13. Security References

- [OWASP REST Security](https://cheatsheetseries.owasp.org/cheatsheets/REST_Security_Cheat_Sheet.html): endpoint authentication and access control.
- [OWASP Authorization](https://cheatsheetseries.owasp.org/cheatsheets/Authorization_Cheat_Sheet.html): object-level policies and deny-by-default checks.
- [OWASP CSRF Prevention](https://cheatsheetseries.owasp.org/cheatsheets/Cross-Site_Request_Forgery_Prevention_Cheat_Sheet.html): protection for cookie-authenticated mutations.
- [OWASP SSRF Prevention](https://cheatsheetseries.owasp.org/cheatsheets/Server_Side_Request_Forgery_Prevention_Cheat_Sheet.html): destination controls for outbound integrations.

## 14. Verification Addendum

- `cloud`: `npm test` passed all 27 tests with zero failures/skips, using a disposable local test database. The first sandboxed attempt could not bind a local socket (`EPERM`); the authorized rerun completed successfully.
- `cloud`: `npm run lint` passed (`tsc --noEmit`).
- Source inspection found the main API paths present; missing record deep links and Support tab handling gaps are documented above.
- No live production domain, certificate, or deployed installation was tested. Browser navigation and full store-connector end-to-end tests were not run in this planning audit.
- (Planning audit, superseded below.) This deliverable originally added a plan only.

### Implementation addendum — 2026-10-05

Phases 0–6 are implemented; the operating reference is [`docs/INVYOX_CONSOLE.md`](docs/INVYOX_CONSOLE.md). Phase 7 (operational
rollout: pilot, training, backup/restore exercise on real infrastructure) is a process step for the team.

| Phase | Delivered | Where |
| --- | --- | --- |
| 0 Connection baseline | `INVYOX_CLOUD_URL` validated as an origin (HTTPS outside development or `INVYOX_ALLOW_INSECURE_CLOUD_URL`; credentials, query, fragment, `/console`/`/v1` suffixes rejected with the exact fix; connector stays off and Support shows the error). Support `?tab=` whitelisted and kept in sync with the URL while mounted (managers never get owner tabs). Console rebuilt with hash routes for every record type, login that preserves the target, refresh/back/forward, explicit not-found/forbidden/expired/disabled/offline states | `backend/src/support/connector.ts` `validateCloudUrl`, `frontend/src/utils/supportTabs.ts`, `cloud/public/js/router.mjs` |
| 1 Security foundation | Revocable server sessions (HttpOnly cookie + CSRF + origin check; bearer for API/service), idle/absolute lifetimes, logout, session list/revoke, forced revocation on disable/role/password/MFA changes, TOTP MFA (requirable per agent), granular roles, deny-by-default operation registry, generated OpenAPI with permissions, request ids, error contract, strict CSP, dual control | `cloud/src/console-kit.ts`, `routes/staff.ts`, `permissions.ts`, `openapi.ts`, `http.ts` |
| 2 Accounts & contacts | Accounts, store links (unique `store_id`, privileged recorded relinking), contacts with masking and outreach preferences, activation auto-link, resumable dry-run backfill with review list, prospects without installations | `routes/crm.ts`, `crm/policy.ts`, `crm/events.ts` |
| 3 Support CRM | Assignment, teams, internal notes, SLA, macros, saved views, follow-up tasks, timeline, account context on tickets | `routes/inbox.ts`, `sla.ts` |
| 4 Sales CRM | Leads with duplicate review, idempotent conversion, pipelines with transition policy, deals with audited transitions, reports | `routes/crm.ts` |
| 5 Success & renewals | Onboarding templates with evidence, blockers + escalation, renewals (never change licences), explainable health without an offline factor, allow-listed automation | `crm/health.ts`, `crm/events.ts` |
| 6 External integration | Provider interface (mock only), session-bound OAuth state, sealed tokens, signed webhooks with replay window and dedupe, retries/dead letters/replay, disconnect stops jobs, SSRF guard | `crm/integrations.ts`, `app.ts` |

Verification (this machine, Node 22.23, local throwaway `mongod`):

- `cloud`: `npm run lint` passed; `npm test` — **74 passed, 0 failed** (27 original + 41 console platform + 3 classifier + 3 router).
- `backend`: `npm run lint` passed; `npm test` — **62 passed, 0 failed** (48 original incl. updated e2e + 13 repair/URL/device + e2e step 15).
- `frontend`: `tsc -b` passed; `npm test` — **4 passed** (Support tab handling).
- Browser (in-app browser against a local cloud on port 7011 with seeded demo stores): cookie sign-in, overview, inbox views,
  ticket workspace (assign, internal note, copilot), account workspace + timeline, product clusters, settings, a deep link
  surviving refresh, a not-found record, and a 375 px mobile viewport without horizontal scroll. Browser console showed only
  the expected pre-login 401s and the deliberate 404; server logged no errors.
- Not verified: any deployed production domain, certificate, reverse proxy, or real external CRM provider (none supplied).

