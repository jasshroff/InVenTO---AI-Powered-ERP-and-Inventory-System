# InvyoX Console — Support Inbox, CRM, Product, Releases and Operations

The InvyoX Support Console (`cloud/`, served at `/console/`) is InvyoX's internal operating system:
support inbox, customer success and sales CRM, product intelligence, engineering feedback, release
operations and observability, on top of the remote-support foundation described in
[`INVYOX_SUPPORT.md`](INVYOX_SUPPORT.md). It implements
[`CLAUDE_SUPPORT_CONSOLE_ACTION_PLAN.md`](../CLAUDE_SUPPORT_CONSOLE_ACTION_PLAN.md) and
[`INVYOX_CRM_INTEGRATION_PLAN.md`](../INVYOX_CRM_INTEGRATION_PLAN.md).

The trust model is unchanged: no hidden developer mode, no InvyoX credentials in customer apps, no
business data leaving a store without consent, and every remote change owner-approved, scoped, signed,
audited and reversible where possible. **A CRM role never grants remote access, and a won deal never
issues a Software ID or changes a licence.**

## Identity and access

| Concern | How it works | Code |
|---|---|---|
| Sessions | Opaque random tokens, only `sha256` stored (`ConsoleSession`). Browser: `HttpOnly; SameSite=Lax; Path=/v1/console` cookie (`Secure` over HTTPS or in production). API clients: `POST /login {client:"api"}` returns a bearer token. Idle (default 60 min) and absolute (12 h) lifetimes | `console-kit.ts` |
| CSRF | Cookie-authenticated mutations need `X-CSRF-Token` (from `/login` or `/me`) and a same-origin `Origin` / `Sec-Fetch-Site` | `console-kit.ts` `authenticate` |
| MFA | TOTP (RFC 6238, any authenticator app). Seeds sealed with AES-256-GCM. Codes are single-use (last step stored atomically). Admins can require MFA per agent; until enrolled the agent can reach only MFA setup | `routes/staff.ts`, `secrets.ts` |
| Revocation | Logout, per-session revoke (own or `agent.manage`), and automatic revocation on disable, role change, password change or MFA enable/reset | `revokeSessions` |
| Roles | `support_agent`, `support_lead`, `sales`, `customer_success`, `finance`, `developer`, `admin`, `owner_admin`, `integration_service` (legacy `agent` = `support_agent`). Permission matrix in `permissions.ts`; `GET /agents` shows it | `permissions.ts` |
| Deny by default | Every route is declared with `op(method, path, permission, summary)`. One gate matches the request to a declared operation; anything undeclared is 404/405. `GET /v1/console/openapi.json` is generated from the same registry | `createRegistry`, `consoleGate`, `openapi.ts` |
| Object access | Accounts: owner or team unless `account.read_all`. Tickets: assigned to you, your team, or unassigned unless `ticket.read_all`. Applied in queries — invisible records are 404, never 403 | `crm/policy.ts` |
| Dual control | `CONSOLE_DUAL_CONTROL` actions (default: creating/granting admin roles, resetting MFA) become a pending `AdminApproval`; a *different* admin approves; an `owner_admin` acts directly | `needsApproval`, `/approvals` |
| Service identities | `integration_service` cannot sign in; admins issue scoped 90-day tokens (`POST /agents/:id/tokens`) | `routes/staff.ts` |
| CSP | `/console` is served with `script-src 'self'; style-src 'self'; frame-ancestors 'none'` (no inline code), `X-Frame-Options: DENY`, `no-referrer` | `app.ts` |
| Audit | Every console action records actor, request id, console session, IP and user agent. `GET /audit` (cursor) and `GET /audit/export?agent_id&action&from&to&format=csv|json` (≤ 10 000 rows, itself audited) | `auditFor` |
| Rate limits | Login (10/15 min per IP+email, 50 per IP), MFA (5 per challenge), session codes, webhooks, attachments — in memory per process (see Known gaps) | `createLimiter` |

Create the first account as an owner admin:

```bash
cd cloud && CONSOLE_AGENT_PASSWORD='<12+ chars>' npm run create-agent -- you@invyox.in "Your Name" owner_admin
```

## API conventions (all `/v1/console/*`)

- **Errors:** `{ code, message, error, fields?, request_id }` — `400` invalid, `401` unauthenticated, `403` denied,
  `404` unavailable, `409` conflict, `413` too large, `429` limited, `503` feature off. Every response has `X-Request-Id`.
- **Input:** explicit field lists; unknown fields and keys starting with `$` or containing `.` are rejected with per-field messages.
- **Lists:** `limit` (default 25, max 100; inbox default 50), HMAC-signed `cursor`, allow-listed `sort`; response `{ items | tickets | …, next_cursor }`.
- **Concurrency:** PATCH requires the record's `version` (`rev` for releases); a stale version is `409 version_conflict`.
- **Idempotency:** create / convert / transition / sync accept `Idempotency-Key`; same key + same body replays the first
  response (`Idempotent-Replay: true`), a different body is `409 idempotency_conflict`.

## Support inbox

Ticket fields (console only — the store's view is a fixed allow-list in `connector.ownerTicket`): `assignee`, `team`,
`tags`, `internal_priority` (p1–p4), `sla_policy_id`, `first_response_due_at`, `resolution_due_at`, `first_response_at`
(first **human** reply — the AI acknowledgement never counts), `first_response_breached`, `resolved_at`, `sla_state`
(`ok | at_risk | breached | met`), `reopen_count`, `reopen_reason`, `escalation_reason`, `last_owner_message_at`,
`last_agent_reply_at`, `follow_up_at`, `duplicate_of`, `app_version`, `device_id`, `affected_device_ids`, `account_id`,
`channel`, and `related.{task_ids, deal_ids, engineering_issue_ids, insight_ids, known_issue_ids}`.

- **SLA (calendar time):** urgent 15 min / 4 h, high 1 h / 24 h, normal 4 h / 3 days, low 1 day / 7 days. A plan-specific
  `SlaPolicy` (or `*`) overrides; severity changes recompute due dates. Business-hours calendars are stored in
  support settings for a later policy option.
- **Lifecycle:** owner message → SLA clocks start. Agent reply → `first_response_at` once, `last_agent_reply_at`, status
  `waiting_on_owner` by default. Owner reply on a resolved/closed ticket → reopens, `reopen_count + 1`, retention cleared.
- **Views:** `mine`, `unassigned`, `urgent`, `breaching_soon`, `breached`, `waiting_on_owner`, `stale` (no activity for
  `stale_after_hours`), `follow_up`, `open`, `all`; filters `assignee_id` (`me` / `none` / id), `team`, `tag`, `sla_state`,
  `app_version`, `account_id`, `software_id`, `number`, `q`, plus status/category/severity/module/plan.
- **Internal notes** (`TicketInternalNote`, separate collection): notes, handoffs, escalations, call logs, `@mentions`.
- **Attachments** (`TicketAttachment`): PNG/JPEG/WebP/PDF/text ≤ 2.5 MB, magic bytes checked, 20 per ticket, 180-day TTL.
  Owners upload from InVenTO only after ticking a consent box (recorded with who and when); agent files are internal
  unless shared; downloads are `attachment` + `sandbox` CSP and audited.
- **Omnichannel:** `POST /tickets` logs a ticket from a phone call / WhatsApp / email / visit (the owner sees it);
  `POST /tickets/:id/calls` logs calls (also on the account timeline).
- **Teams, macros (saved replies), saved views, SLA policies, desk settings, notifications** (`GET /notifications`:
  urgent/breaching/stale tickets, mentions, overdue tasks, pending approvals).

## Customer success and sales CRM (`/v1/console/crm/*`)

Entities (`models-crm.ts`): `CrmAccount` (lifecycle `prospect → trial → onboarding → active → at_risk → churned`, every
change with a reason), `CrmStoreLink` (immutable `store_id` → account; moving a store is privileged and kept in history),
`CrmContact` (+ `CrmConsent` outreach preferences per channel and purpose, with source/evidence), `CrmLead`,
`CrmPipeline` / `CrmDeal` (amounts in minor units with currency; stage changes only through transitions), `CrmActivity`
(append-only timeline; corrections reference the original), `CrmTask`, `CrmOnboarding` (template snapshot; completing a
step needs evidence), `CrmRenewal` (commercial only), `CrmIntegration`, `CrmOAuthState`, `CrmExternalLink`,
`CrmSyncEvent` (outbox), `CrmAutomationRun`, `CrmExport`.

- **Activation → account.** The first activation of an installation creates (or keeps) its account link by `store_id`,
  never by fuzzy name. `POST /crm/accounts/backfill` maps existing stores: dry run by default, resumable with `after`,
  exact-name matches listed for review (never merged).
- **Timeline events** (one row per event, keyed by a deterministic `event_id`, never per heartbeat): Software ID issued,
  store activated, health transitions, back online after 24 h, plan code applied, ticket opened / reopened / first reply /
  resolved, report collected, session opened / joined / ended / revoked, deal won / lost, lead converted, onboarding
  completed. Timeline links to deleted tickets/reports show "no longer available".
- **Explainable health (0–100):** base 70 ± named factors — open urgent/high tickets, repeated incidents, onboarding
  blockers, overdue renewal, licence/setup state, recent human contact, recorded customer sentiment. **Offline status is
  never a factor.** Overrides need a reason and can expire. A score under 40 *suggests* at-risk; lifecycle stays a human decision.
- **Automation (allow-listed, once per trigger):** ticket resolved → follow-up task; deal won → onboarding draft; renewal
  due within 30 days → reminder task; onboarding step blocked > 3 days → escalation task; trial ending within 7 days →
  task. Automation never sends outreach or runs remote commands.
- **Contact masking:** roles without `contact.read_sensitive` see `n***@domain` / `******1234`. Outbound calls/emails
  against a denied or withdrawn preference are refused unless an override reason is recorded.
- **Reports** (`GET /crm/reports/:key`): `lead_conversion`, `pipeline_value` (per currency — never summed across
  currencies), `onboarding`, `first_response` (human replies only), `resolution_time`, `sla`, `overdue_tasks`,
  `renewals_due`, `account_activity`, `health`. Each returns its definition.
- **Exports:** `POST /crm/exports` → queued → `GET /crm/exports/:id/download` (same access rules as lists, ≤ 5 000 rows,
  24 h expiry, requester or admin only, audited).

### Event outbox

Domain write first, then `ctx.events.emit()` with a deterministic id. Consumers are idempotent; failures retry with
exponential backoff + jitter and dead-letter after 5 attempts (`GET /crm/events?status=dead`,
`POST /crm/events/:id/replay`). MongoDB transactions are not assumed (the test and default deployments are standalone),
so `POST /crm/reconcile` re-derives activations and ticket events from source data. CRM failures never break
activation, heartbeats, support messaging or licence renewal; with `CRM_ENABLED=false` the CRM API returns
`503 feature_disabled`, workers stop and data is kept.

### External CRM integrations (optional, off by default)

Provider interface in `crm/integrations.ts`; only allow-listed providers can be connected. Until the team picks its real
tool the only provider is `mock`, which talks to nothing. OAuth uses a one-time `state` bound to the staff session and an
exact registered redirect URI; tokens and webhook secrets are sealed and never returned. Webhooks arrive at
`POST /v1/integrations/:provider/webhooks/:connectionId` (raw body ≤ 256 KB, HMAC signature + 5-minute timestamp window,
provider event id deduplicated, durable before 200). Disconnect revokes, deletes secrets and stops queued jobs.
`assertSafeDestination` (HTTPS, approved hosts, no credentials, no private/loopback/link-local/metadata addresses after
DNS resolution) guards any future outbound call.

## Product intelligence and engineering

- **Insights** (`ProductInsight`: bug, feature, vertical, training, compliance, hardware, upgrade; new → accepted →
  planned → shipped/rejected) hold ticket ids, affected stores, plan impact and counts — never the conversation.
  Convert or link from a ticket; `GET /insights/clusters` suggests repeated pain across stores (category + module +
  similar wording); `GET /insights/dashboard` ranks modules, feature asks, vertical demand, upgrade opportunities and
  AI-triage quality; `GET /insights/export` is a roadmap CSV.
- **Engineering issues** (`EngineeringIssue`): internal severity vs customer urgency, reproducibility and steps, impacted
  versions (from tickets), linked tickets/reports/commands/insights/releases, issue-tracker/PR links (http(s) only),
  owner-visible summary, and a fix-verification checklist that must be complete before `verified`.

## Knowledge base and copilot

`KbArticle` (owner help, internal, runbook; draft/published). Published owner articles are searchable from InVenTO
(`GET /v1/connector/help`). `GET /tickets/:id/copilot` returns an extractive summary, KB-cited reply drafts, next best
actions (e.g. run `printer.test` for hardware, `reconciliation.check` for wrong totals), possible duplicates and plain-
language explanations of linked reports. Agents rate AI triage (`/tickets/:id/ai-feedback`).

**Optional Claude classifier** (`classify-claude.ts`): `TICKET_CLASSIFIER=claude` plus Anthropic credentials
(`ANTHROPIC_API_KEY`) classifies owner messages with `claude-opus-5-5` (override with `TICKET_CLASSIFIER_MODEL`) using
structured output at low effort. Any error, timeout (`TICKET_CLASSIFIER_TIMEOUT_MS`, default 8000), refusal or empty
output falls back to the keyword classifier. Off by default because it sends the owner's message text to Anthropic.

## Read-only repair tools (store side)

New report commands (both `protocol.ts` copies; `report: true`, not sensitive, owner scope still required):

| Command | Scope | What it reports (counts and checks only) |
|---|---|---|
| `reconciliation.check` | repair | Bills marked paid with a balance, balance ≠ total − paid − old gold, payment lines ≠ amount paid, negative balances, unbalanced vouchers, bills not posted, stock sold on cancelled bills |
| `printer.test` | diagnostics | Paper/template compatibility, copies, tag layout, logo size, printers/scanners counters reported — nothing is printed |
| `settings.diff` | config.view | Which settings differ from defaults; free text reported as `[changed]` |
| `backup.verify` | backup_restore | Backups in `INVENTO_BACKUP_DIR`, age, gzip integrity of the newest three |
| `migration.status` | diagnostics | Declared vs actual indexes per collection (`diffIndexes`), setup state |
| `licence.refresh` | diagnostics | Licence before/after re-evaluation |
| `cache.clear` | repair | Drops the in-memory settings cache and reloads it |

The cloud stores every report as an expiring `DiagnosticBundle` (`kind` = command); the owner's History holds the exact
report. Sensitive write commands (`feature_flag.set`, `module.toggle`, `template.apply`, `role_permission.update`,
`reconciliation.repair`) remain deliberately unbuilt until these read-only tools are proven in the field, per the plan.

## Multi-device

Each signed-in browser (counter, phone, tablet) reports device facts to its own store (`POST /api/support/device`: kind,
label, browser, capabilities, camera/microphone permission state, last user's display name and role). The heartbeat
forwards them; the console store page lists them, and tickets record the `device_id` they came from. Uncaught browser
errors are captured (redacted, ≤ 10 per page load) into the store's diagnostics.

## Releases

`AppRelease` (semver, internal/beta/stable, notes, `min_from_version`, platforms, HTTPS download URL + sha256, rollout
percent / plans / business types / pilot stores, signed as `kind: invento-release`). Draft → rolling_out ⇄ paused →
completed / withdrawn. Eligible stores receive a signed offer in the heartbeat reply (stable per-store percentage bucket,
so widening a rollout never reshuffles); stores report `update: {version, state, error}` and their version. Console
shows adoption by version/channel, failed updates and release health (tickets per store per week since release, by
category). `KnownIssue` links versions and tickets. The store-side updater itself is not built; current connectors ignore offers.

## Observability

Structured JSON logs (`LOG_LEVEL`), request ids, per-route metrics (`GET /ops/metrics`, routes as patterns never raw ids),
command outcome analytics (`/ops/command-failures`) and alert rules (`/ops/alerts`: SLA breaches, urgent unassigned,
unhealthy stores, command failure spikes, dead CRM events, queue lag, failed updates, auth/forbidden spikes).

## Console UI

`public/index.html` + `css/console.css` + ES modules in `public/js/` (no inline script or style). Hash routes survive
refresh and back/forward and can be shared: `#/tickets/:id`, `#/stores/:id` (internal id or Software ID),
`#/accounts/:id`, `#/diagnostics/:id`, `#/leads/:id`, `#/deals/:id`, `#/onboarding/:id`, `#/insights/:id`,
`#/engineering/:id`, `#/kb/:id`, `#/releases/:id`, `#/settings/:section`, and list filters live in the query string.
Not found, forbidden, expired report, switched-off module and offline store states are explicit. `/` focuses search
(Software ID or `#ticket`), `j`/`k` move through lists, Enter opens. Navigation shows only what the role can use.

## Configuration (cloud)

| Variable | Default | Meaning |
|---|---|---|
| `CONSOLE_JWT_SECRET` | required in production | Console secret: signs cursors; derives the secret-box key if `CONSOLE_SECRET_KEY` is unset |
| `CONSOLE_SECRET_KEY` | — | Key material for sealing MFA seeds and integration secrets (set from a secret manager) |
| `CONSOLE_IDLE_MINUTES`, `CONSOLE_SESSION_HOURS` | 60, 12 | Session lifetimes |
| `CONSOLE_COOKIE_SECURE` | auto | `true`/`false` to force the cookie's Secure flag (auto: HTTPS or production) |
| `CONSOLE_ALLOWED_ORIGINS` | — | Extra origins allowed for cookie mutations (comma separated) |
| `CONSOLE_DUAL_CONTROL` | `agent.create_privileged,agent.grant_privileged,agent.reset_mfa` | Actions needing a second admin |
| `CRM_ENABLED`, `CRM_AUTOMATION_ENABLED` | true, true | Feature flags (data kept when off) |
| `CRM_INTEGRATIONS_ENABLED` | false | External CRM providers (mock only until one is chosen) |
| `RELEASES_ENABLED` | true | Release offers in heartbeats |
| `ATTACHMENT_RETENTION_DAYS` | 180 | Ticket attachment TTL |
| `TICKET_CLASSIFIER`, `TICKET_CLASSIFIER_MODEL`, `TICKET_CLASSIFIER_TIMEOUT_MS` | keywords | `claude` to enable the Claude classifier |
| `LOG_LEVEL` | info (silent in tests) | debug / info / warn / error / silent |

Store backend additions: `INVYOX_ALLOW_INSECURE_CLOUD_URL` (http cloud only for a local docker cloud) and
`INVENTO_BACKUP_DIR` (read-only backups for `backup.verify`; compose mounts `./backups:/backups:ro`).

## Migration and rollout

1. Back up the cloud database. 2. Deploy — new indexes build at start-up; old console accounts with role `agent` keep
working as `support_agent`. 3. Existing console users sign in again (JWTs are replaced by revocable sessions); require
MFA for admins (`PATCH /agents/:id {mfa_required:true}`). 4. Run `POST /crm/accounts/backfill` as a dry run, review the
`review` rows, then apply in batches. 5. Enable for an internal pilot with `CRM_ENABLED=true`; keep
`CRM_INTEGRATIONS_ENABLED=false` until a provider is chosen. Rollback: set the flags off (workers stop, data stays);
support and licence routes are unchanged throughout.

## Known gaps

- Rate limits and the dual-control store are per process; use Redis/MongoDB-backed limits before running several cloud instances.
- SLAs are calendar time; the business-hours calendar is stored but not yet applied.
- The store-side full-app updater (applying signed release offers) is not built.
- Sensitive repair write commands are intentionally deferred (see above).
- Only the `mock` CRM provider exists; pick the real provider and agree a field-ownership matrix before two-way sync.
- Live production URL, certificate and proxy behaviour were not tested (no deployed target was supplied).
