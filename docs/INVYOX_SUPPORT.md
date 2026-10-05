# InvyoX Remote Support — Architecture, Trust Model and Handoff

This is the reference for the InvyoX support foundation: how an owner's InVenTO install connects to
InvyoX Cloud, how InvyoX support helps remotely **only with the owner's approval**, and what the next
engineer (or coding agent) should build next. The brief this implements is
[`INVYOX_SUPPORT_CONSOLE_LOOP_PROMPT.md`](../INVYOX_SUPPORT_CONSOLE_LOOP_PROMPT.md).

## Status

First milestone is done and tested end to end:

```text
store registration → heartbeat → support chat creates ticket → console lists store and ticket
→ owner-approved support session → one harmless remote command → audit log (+ rollback)
```

| Loop | State | Notes |
|---|---|---|
| 1 Store registration | ✅ | **Software ID issued in the console first; setup can't continue without claiming it**; device-key proof, rotate + disable, per-IP limits |
| 2 Heartbeat & health | ✅ | Outbound only, allow-listed health, backoff when offline, fast poll during sessions |
| 3 Chat → ticket | ✅ (rule-based AI) | Keyword classifier behind `TicketClassifier`; offline queue; console filters |
| 4 Support session | ✅ | One-time code, scopes, expiry, owner revoke, local enforcement, history |
| 5 Remote commands | ✅ (1 command) | Ed25519-signed, pinned key, idempotent, structured failures, sensitive-approval path |
| 6 Personalization | ◑ modelled | `support_preferences` is the first remotely managed setting; rest still owner-only |
| 8 Diagnostics | ✅ (report) | `diagnostics.request`: redacted report, owner sees what was shared, 30-day TTL in cloud. Repair tools not yet |
| Retention | ✅ | TTL on tickets (after resolve), audit, commands, sessions, reports, failed outbox items |
| Licence & suspension | ✅ | Signed 30-day lease renewed on every check-in; disabled or lapsed stores lock (sign-in + Support stay open) |
| 10 Plugins / add-ons | ✅ (reports + figures) | Signed per-store add-ons, owner-approved, QuickJS sandbox, read-only datasets, rollback |
| 8 Repair tools | ✅ (read-only) | `reconciliation.check`, `printer.test`, `settings.diff`, `backup.verify`, `migration.status`, `licence.refresh`, `cache.clear`; write repairs deferred |
| 9 Product intelligence | ✅ | Insights, clusters, dashboard, engineering issues — see [`INVYOX_CONSOLE.md`](INVYOX_CONSOLE.md) |
| Console platform | ✅ | Support inbox (SLA, assignment, internal notes, attachments), CRM, releases, KB/copilot, ops, cookie+CSRF+MFA sessions, RBAC — see [`INVYOX_CONSOLE.md`](INVYOX_CONSOLE.md) |
| 7 | ⬜ | Vertical packages (the store-side full-app updater is also not built) |

## Architecture

```text
 Shop (local-first)                                         InvyoX
 ┌──────────────────────────────────────────┐              ┌──────────────────────────────────────┐
 │ React app (Support page)                 │              │ InvyoX Cloud  (cloud/)               │
 │   │ /api/support/*                       │              │  /v1/connector/*  ← stores           │
 │   ▼                                      │  outbound    │  /v1/console/*    ← support staff    │
 │ InVenTO backend                          │  HTTPS only  │  /console/        Support Console UI │
 │   └ Store Connector (backend/src/support)├─────────────►│  Ed25519 command-signing key         │
 │       identity · heartbeat · outbox      │  heartbeat   │  own MongoDB (stores, tickets,       │
 │       verify + run signed commands       │◄─────────────┤   sessions, commands, audit)         │
 │       local sessions · audit · rollback  │  replies     └──────────────────────────────────────┘
 │ Local MongoDB (ERP data never leaves)    │
 └──────────────────────────────────────────┘
```

- **The cloud never connects into a shop.** The connector polls: every 60 s normally, every 5 s while
  a support agent is in an active session (`next_heartbeat_s` in the heartbeat reply). Commands and
  session changes ride back on the heartbeat reply. WebSocket push is a later optimisation (see Gaps).
- **Daily ERP work does not need the cloud to be up.** A store keeps working while offline for as long
  as its licence lease lasts (30 days by default). A never-connected install without
  `INVYOX_CLOUD_URL` cannot be set up at all (strict); only `INVYOX_LICENCE_REQUIRED=false` (development) skips this.

## Trust model

| Rule from the brief | How it is enforced | Where |
|---|---|---|
| No hidden developer mode / backdoor | There is no code path that changes store data except the owner's own API and signed commands that pass every local check below | `support/commands.ts` `receiveCommand` |
| No InvyoX credentials in customer apps | Console accounts exist only in the cloud DB. The store holds only *its own* connector token and device key, plus InvyoX's **public** key | `cloud/src/models.ts` `ConsoleAgent` |
| Owner-initiated, scoped, time-limited | Owner (admin role) starts a session, picks scopes, 5 min – 4 h. Code ≈ 40 bits, single-use, hashed everywhere, cloud rate-limits wrong guesses (10 / 15 min / agent) | `connector.ts` `startSession`, `console.ts` `/sessions/redeem` |
| Signed commands only | Cloud signs a canonical-JSON envelope with Ed25519. Store verifies against the **pinned** key: `INVYOX_CLOUD_PUBLIC_KEY`, otherwise the key seen at first registration (TOFU) — later key changes are ignored | `protocol.ts` `canonicalJson`, `crypto.ts` |
| Cloud cannot widen what the owner approved | Store re-checks **its own** session record (active, not expired, not revoked) and scope for every command. A compromised cloud still cannot run an out-of-scope command | `receiveCommand` |
| Revocation is immediate | Owner revoke flips the local session at once (works offline); the cloud is told via the outbox and cancels queued commands | `revokeSession` |
| Sensitive actions need explicit approval | `sensitive: true` commands stop at `awaiting_approval`; the owner approves/declines that command; approval re-checks session + payload | `decideCommand` |
| Everything audited | Local `support_audit_events`: actor, action, target, session, command, ticket, reason, old/new value, approval source, rollback state. Cloud `CloudAudit` logs every console action | both sides |
| Reversible where possible | Owner can undo the **latest** change to a target (older ones are blocked so later changes are never silently overwritten) | `rollback` |
| No business data leaves without approval | Heartbeat, ticket context and registration profile are allow-listed on **both** sides (store sends only app facts; cloud drops unknown fields). Profile = name, type, city, state | `safeHealth`, `safeContext` |
| Only stores InvyoX issued can be set up | A new installation must claim a Software ID **with its 6-digit PIN** issued in the console (one installation, within its setup window; generic constant-time error; 10 wrong tries per IP per hour; 5 wrong PINs lock the ID; PIN stored as bcrypt, single-use). Setup refuses to finish without it. Known installs re-register with their device key. Reinstalls need *Allow setup on a new computer*, which cuts off the old installation | `connector.ts` `/register`, `console.ts` `/software-ids`, `routes/settings.ts` |
| Diagnostics contain no business data | Report sections are fixed (app, database health, modules, print-layout choices, connector, recent errors, failed commands). Free text is redacted *in the store* (emails, phone/account/Aadhaar numbers, GSTIN/PAN/IFSC, tokens, DB credentials, duplicate-key values). The full report is saved in the owner's History; viewing it in the console is audited | `support/diagnostics.ts` |
| Data is not kept forever | MongoDB TTL indexes on a per-document `purge_at` / `expires_at` (see Retention) | models on both sides |
| InvyoX can stop a store using the software | Disable in the console → the store's next check-in (≤ 60 s, or 5 min if already offline-retrying) gets `403 store_disabled` with the reason → every API except sign-in, `/settings/public`, `GET /settings` and Support returns `423 store_suspended`; the AI service honours the same flag. "Disabled" stays set until InvyoX answers otherwise — going offline does not unlock | `support/licence.ts` `licenceGate` |
| Going offline / blocking InvyoX doesn't escape it | Signed licence lease (`kind: invento-licence`, store_id, `valid_until`), renewed on every check-in. Expired, edited, foreign or missing licence ⇒ locked. Clock set back > 24 h below the last time seen ⇒ locked. Enforcement latches on once a store has held a licence | `licence.ts` `evaluate` |
| Per-store features without forking the code | Add-ons: manifest + JavaScript, validated and signed by the cloud (`kind: invento-plugin`), installed only through a session with the `plugins` scope **and** the owner's approval (sensitive), signature re-verified on every write and rollback. Agents choose a registered version; they cannot send code | `plugins/`, `console.ts` `/plugins` |
| Add-on code cannot reach the store | Runs in QuickJS (WebAssembly) — no `require`, files, network, timers or database; 64 MB memory, 3 s per run; gets JSON in, returns JSON out. Data is a fixed read-only projection of only the datasets the owner approved (no contact details, IDs, addresses or purchase costs; customer names are flagged as personal). Output is reduced to a table or a single figure and rendered by InVenTO (no add-on HTML/JS in the browser) | `plugins/sandbox.ts`, `plugins/datasets.ts` |
| Credentials stored securely | Device private key + connector token sealed with AES-256-GCM (`CONNECTOR_SECRET_KEY`, falls back to `JWT_SECRET`) so DB dumps and `backups/` archives don't leak them. Cloud stores only `sha256(token)` | `crypto.ts` `seal` |

**Replay / idempotency:** each command has a unique `command_id` and `expires_at` (≤ 10 min, ≤ session
end). The store records every command id it has accepted and returns the earlier outcome on
redelivery. Commands whose signature fails are *not* recorded by id, so a forged envelope cannot
"use up" a real command's id.

## Domain model

**Store side** (`backend/src/support/models.ts`, local MongoDB)

| Model (collection) | Purpose |
|---|---|
| `SupportConnector` (`support_connector`) | Single doc: `install_id`, `device_id`, sealed device key + token, `store_id`, pinned `cloud_public_key`, status, heartbeat counters |
| `SupportSession` (`support_sessions`) | Owner-approved session: `code_hash`, scopes, expiry, status, agent name. **Authoritative** for enforcement |
| `RemoteCommand` (`support_commands`) | Every verified command with envelope, signature, status, failure, owner decision |
| `SupportAuditEvent` (`support_audit_events`) | The audit trail and rollback source |
| `SupportOutbox` (`support_outbox`) | Ordered queue for the cloud: `ticket.message`, `command.result`, `session.revoke` |
| `PluginInstallation` (`support_plugins`) | Installed add-ons: signed package + the owner's on/off switch |
| `SupportTicketCache` (`support_ticket_cache`) | Last copy of tickets for offline viewing; mirrors the cloud (tickets the cloud deleted are dropped) |
| `Settings.support_preferences` | First remotely manageable setting (`contact_channel`, `contact_hours`, `language`) |

**Cloud side** (`cloud/src/models.ts`, separate DB): `Store`, `StoreDevice`, `SupportTicket` (with
messages), `SupportSession`, `RemoteCommand`, `ConsoleAgent`, `CloudAudit`, `EnrollmentCode`,
`DiagnosticBundle`, `PluginPackage` (immutable signed versions), `StorePlugin` (what each store reports
installed), `Counter`, `SigningKey` (dev fallback only). `SupportConnector` also holds the latest
licence, the enforcement latch, the clock high-water mark and the evaluated `suspended` flag.

`PluginInstallation` is built; names from the brief **not built yet**: `FeatureFlag`, `VerticalPackage`,
`StorePersonalization` (beyond `support_preferences`), `TemplateVersion`, `RuleVersion`,
`AppRelease`, `CommandApproval` (folded into `RemoteCommand.decided_by`).

## Flows

0. **Issue → setup (strict).** Every store starts in the console: *Stores → Issue a Software ID*
   (admin; store name, city, plan, setup window 1–90 days) → the **Software ID** (e.g. `IX48213`) and a
   **6-digit PIN** are shown once to give to the owner, and the store appears as **waiting for setup**.
   After installing InVenTO, the **first setup step asks for both**; setup cannot continue until the
   store claims the ID (`POST /api/settings/setup/software-id {software_id, pin}` → cloud `/register`
   with `software_id` + `software_pin`). The claim works for **one installation only**, before the setup
   window ends. Wrong ID/PIN pairs all get one generic error (and take the same time — a bcrypt compare
   always runs), at most 10 per IP per hour, and **5 wrong PINs lock that ID** until an admin presses
   *Reset PIN*. The cloud stores only a bcrypt hash of the PIN and deletes it once the ID is claimed;
   PINs never appear in audit logs.
   Setup then pre-fills the store name/city InvyoX entered, and finishing setup
   (`POST /api/settings/setup`) is refused without a claimed ID and the required permissions.
   - *Reinstall / new computer:* store page → **Allow setup on a new computer** (7 days, **new PIN**).
     The old installation's credentials stop working and it cannot re-claim the ID; the owner enters the
     same Software ID with the new PIN on the new computer — same store, history kept.
   - *Lost or locked PIN:* **Reset PIN** / **Generate new PIN** (IDs issued before PINs existed show this).
   - *Setup window ran out:* **Reopen / extend setup window** (new PIN). *Never used:* **Cancel this Software ID**.
   - *Older installs* that were set up before Software IDs: they lock (`not_activated`) until the owner
     enters an issued Software ID in **Support → Licence & activation** (`/support?tab=licence`).
   - *Plan changes* for set-up stores use **Plan codes** (console tab; owner enters it in the same
     Licence & activation tab → `POST /v1/connector/enrollment`).

**Permissions (asked once, in setup).** A *Permissions* step before the admin account:
- Required to continue: **InvyoX connection** (licence checks, updates, support — app health only,
  never customers, stock, bills or money) and the **licence terms** (locks after 30 days without a
  check-in or when InvyoX suspends the store; sign-in and Support stay available).
- The owner's choice, **enforced**: *diagnostic reports* and *add-ons*. Switched off ⇒ those scopes
  can't be granted in a support session and InvyoX commands needing them are refused
  (`out_of_scope`). Changeable later in Support → Licence & activation (audited, undoable).
- Device: **camera** (barcode scanning) and **microphone** (voice assistant) — the only device
  features InVenTO uses — requested from the browser right there; the result is recorded. Browsers
  grant per device, so other counters are asked on first use.
- Stored in `Settings.consents` with `accepted_at` and `accepted_by`.

1. **Registration.** After setup completes (`POST /api/settings/setup` kicks the connector), the store
   signs `register:<install_id>:<timestamp>` with its device key. Cloud verifies, creates or finds the
   store by `install_id`, returns `store_id`, a new connector token and its public key. Same key ⇒
   same `store_id` (idempotent). Different key for a known `install_id` ⇒ `409 identity_conflict`.
   A *new* `install_id` must claim an issued Software ID (`403 software_id_required` / `invalid_software_id`).
2. **Rotation.** Console admin → *Rotate credentials* invalidates the token. Next call gets
   `401 invalid_credentials`; the connector re-registers with its device key and continues — no
   owner action needed.
3. **Disable.** Console admin → *Disable* (reason required). Connector gets `403 store_disabled` with the
   reason, retries every 5 min, and the store **locks** (see 7). *Enable* unlocks it at the next check-in.
4. **Ticket.** Owner message → outbox → `POST /v1/connector/tickets/messages`. No `ticket_id` ⇒ the
   classifier sets category / module / severity / subject and adds an InvyoX AI reply. Messages are
   idempotent on `client_message_id`, so retries from the offline queue never duplicate.
5. **Session + command.** Owner starts session (needs the cloud reachable) → shows `XXXX-XXXX` once →
   agent redeems in console → cloud marks session active, store learns on next heartbeat → agent
   issues command with a reason (+ optional ticket) → cloud checks scope and signs → store verifies
   and applies → result via outbox → console shows `succeeded`.
6. **Diagnostics.** Inside a session with the *Diagnostics* scope the agent requests a report → the
   store builds and redacts it → full report saved in the owner's History → sent as the command result
   → cloud stores it as a `DiagnosticBundle` (command keeps only `bundle_id` + section names) →
   console shows it under the store; deleted automatically after 30 days.
7. **Suspension.** Console admin → *Disable store (locks its software)* with a reason. At its next
   check-in the store records `disabled`, the gate starts returning `423`, every screen shows
   "InVenTO is locked for this store" with the reason, and the owner can still open Support.
   *Enable* → next check-in (or the owner's *Check again*) renews the licence and unlocks.
8. **Add-on.** Developer uploads manifest + code in the console (*Add-ons*) → cloud validates and signs →
   in a session with the add-on scope the agent picks the version → store verifies the signature,
   manifest and that the code defines every declared report/figure → owner approves (sees name,
   description, datasets — personal data flagged — and what it adds) → it appears under **Add-ons**
   for the roles it was built for. The owner can switch it off, remove it, or undo either in History.

## API contracts

### Store → InvyoX Cloud (`/v1/connector`, bearer = connector token except `/register`)

| Method & path | Body → Response |
|---|---|
| `POST /register` | `{install_id, public_key, timestamp, proof, profile, device, software_id?, software_pin?}` → `{store_id, software_id, connector_token, cloud_public_key, heartbeat_interval_s, licence, issued_for}` · errors `bad_proof` 401, `clock_skew` 400, `identity_conflict` 409, `store_disabled` / `software_id_required` / `invalid_software_id` 403, `rate_limited` 429 |
| `POST /heartbeat` | `{device_id, app_version, platform, health, profile}` → `{server_time, next_heartbeat_s, commands:[{envelope, signature}], sessions:[{session_id, status, redeemed_by, expires_at}], licence:{payload, signature}}` (`/register` also returns `licence`; `403 store_disabled` includes `reason`) |
| `POST /enrollment` | `{enrollment_code}` → `{plan, licence}` — a set-up store applies a plan code; single use |
| `POST /sessions` | `{session_id, code_hash, scopes, expires_at, reason, started_by}` → `201 {session}` (idempotent on `session_id`) |
| `POST /sessions/:id/revoke` | `{revoked_by}` → `{session}` |
| `POST /commands/:id/result` | `{status: succeeded\|failed\|rejected\|awaiting_approval, result?, failure?}` (final states are never overwritten). For `diagnostics.request`, `result.bundle` is required and is stored as a `DiagnosticBundle` |
| `POST /tickets/messages` | `{client_message_id, ticket_id?, body, author, context}` → `{ticket}` |
| `GET /tickets` | → `{tickets}` (owner view, incl. `attachments` the owner may see) |
| `POST /tickets/:id/attachments` | `{filename, content_type, data_base64, consent:{given:true, by}}` → `{attachment}` (owner consent required) |
| `GET /help?q=` | → `{articles}` published owner help articles |

Error bodies are `{code, error}`.

### Support Console → InvyoX Cloud (`/v1/console`)

Authentication is a revocable console session: an HttpOnly cookie for the browser (mutations need `X-CSRF-Token`), or
`Authorization: Bearer` for API clients (`POST /login {client:"api"}`) and integration service tokens. Every operation and
the permission it needs is listed at `GET /v1/console/openapi.json`; the inbox, CRM, product, release and ops APIs are
described in [`INVYOX_CONSOLE.md`](INVYOX_CONSOLE.md). The original routes below keep their shapes (ticket lists also
return `next_cursor`; an agent reply now defaults the status to `waiting_on_owner`).


`POST /login` · `GET /me` · `GET /meta` · `GET /stores` · `GET /stores/:id` ·
`POST /stores/:id/{disable,enable,rotate-credentials}` (admin) · `GET /tickets?category&severity&status&business_type&module&platform&plan&store_id` ·
`GET /tickets/:id` · `POST /tickets/:id/reply` · `PATCH /tickets/:id` · `POST /sessions/redeem {code}` ·
`GET /sessions?store_id&mine` · `POST /sessions/:id/end` · `POST /commands {session_id, type, payload, reason, ticket_id?}` ·
`GET /commands` · `GET /commands/:id` · `GET /diagnostics?store_id` · `GET /diagnostics/:id` (audited) ·
`GET /audit?store_id` · admin only: `POST /software-ids {business_name, city, plan, setup_within_days, notes}` → `{store, pin}` (PIN shown once), `POST /stores/:id/reset-pin` → `{store, pin}`, `POST /stores/:id/reopen-setup {setup_within_days}` → `{store, pin}`, `POST /stores/:id/cancel-issue`, plan codes `GET /enrollments`, `POST /enrollments {label, plan, max_uses, expires_in_days}` (returns the code once),
`POST /enrollments/:id/revoke`, `POST /plugins {manifest, code, notes}` (validates, signs), `POST /plugins/:id/:version/withdraw` ·
`GET /plugins` · `GET /plugins/:id/:version` · `POST /commands` with `type: plugin.install, payload: {plugin_id, version}` (expanded to the signed package) or `plugin.uninstall, {plugin_id}`

### Owner app → store backend (`/api/support`, InVenTO sign-in)

| Route | Who |
|---|---|
| `GET /status`, `GET /tickets`, `POST /tickets/messages` | owner (admin) + manager |
| `POST /enroll {code}`, `POST /connect`, `GET/POST /sessions`, `POST /sessions/:id/revoke`, `GET /commands`, `POST /commands/:id/{approve,reject}`, `GET /audit`, `POST /audit/:id/rollback`, `PUT /preferences` | owner (admin) only |

### Add-ons in the store app (`/api/plugins`, InVenTO sign-in; blocked while suspended)

`GET /` (add-ons for the user's role; owner sees all) · `POST /:id/reports/:report {params}` → `{report: {columns, rows, summary, truncated}}` ·
`GET /widgets` → `{widgets: [{plugin_id, id, title, value, hint, error?}]}` · owner: `POST /:id/enabled {enabled}`, `DELETE /:id` (both audited, undoable)

### Writing an add-on

```js
// manifest: { id, name, version, description, min_app_version?, data: ['invoices'|'inventory'|'customers'],
//             roles: ['admin','manager','salesperson'], reports: [{ id, title, data, params?: [{ key, label, type }] }],
//             widgets: [{ id, title, data }] }
var plugin = {
  reports: { 'by-staff': function (data, params) { return { columns: [{ key, label }], rows: [{...}], summary: [{ label, value }] }; } },
  widgets: { 'bills-30d': function (data) { return { value: data.invoices.length, hint: 'last 30 days' }; } },
};
```

Bills are passed for the report's `from`/`to` params (default last 30 days, max 400 days); stock and
customers are current. Up to 20 reports and 10 figures per add-on, 200 KB of code. The console's
*Add-ons* tab pre-fills a working example.

## Command protocol

`backend/src/support/protocol.ts` and `cloud/src/protocol.ts` are **byte-identical copies** (a test
fails if they drift). They define the scopes, the command catalogue, the envelope and `canonicalJson`.

Envelope (every field signed): `v, command_id, store_id, session_id, type, payload, issued_at,
expires_at, issued_by{id,name}, ticket_id, reason`.

Store-side check order (first failure wins, all are audited and reported):
`bad_signature → wrong_store → expired → unsupported_command → session_inactive → out_of_scope →
invalid_payload → (sensitive) awaiting_approval → execution_error`.

Two handler kinds (`backend/src/support/commands.ts`):
- **change** (`read` / `apply`): changes a setting; audited with old → new; can be rolled back.
- **report** (`collect`): read-only; returns data for InvyoX; the returned data is the audit
  `new_value`, so the owner sees exactly what left the store. Never rollback-able.

### Adding a new remote command (checklist)

1. Ask first: can it be config/template/rule instead of code? Commands should change **data the
   platform already models**, never run arbitrary code.
2. Add it to `COMMAND_CATALOG` in **both** `protocol.ts` copies with the narrowest `scope`; set
   `sensitive: true` for anything touching permissions, documents, money, data, backups or customer
   records (and start with sensitive when unsure).
3. `registerHandler({...})` in `backend/src/support/commands.ts`: `validate` must reuse the same
   sanitiser the owner's Settings screen uses; `read`/`apply` must be idempotent so rollback works.
4. Add a console form in `cloud/public/index.html` and a label in `Support.tsx` `ACTION_LABELS`.
5. Tests: happy path, out-of-scope, invalid payload, rollback (see `backend/test/support.test.ts`).

Older stores without the handler reply `unsupported_command`, so the cloud can roll out commands
before every store has updated.

## Configuration

| Variable | Where | Meaning |
|---|---|---|
| `INVYOX_CLOUD_URL` | store backend | Cloud **origin** only (e.g. `https://cloud.invyox.in`, no `/console` or `/v1` path, no credentials/query/fragment). HTTPS outside development. Blank = connector off; an invalid value keeps the connector off and Support shows what to fix |
| `INVYOX_ALLOW_INSECURE_CLOUD_URL` | store backend | `true` allows an `http://` cloud (local docker `invyox-cloud` only) |
| `INVENTO_BACKUP_DIR` | store backend | Folder with backups for `backup.verify` (compose mounts `./backups` read-only) |
| `INVYOX_LICENCE_REQUIRED` | store backend | Default `true` (strict): setup needs a claimed Software ID and InVenTO needs a valid licence. `false` = local development without InvyoX only |
| `INVYOX_CLOUD_PUBLIC_KEY` | store backend | Pinned command-signing key (PEM, `\n` escapes allowed). Strongly recommended for production |
| `CONNECTOR_SECRET_KEY` | store backend | Seals connector secrets at rest (default: derived from `JWT_SECRET`). Changing it orphans the sealed token → reset the `support_connector` doc |
| `CLOUD_MONGO_URI`, `PORT` | cloud | Cloud database and port (default 7001) |
| `INVYOX_SIGNING_PRIVATE_KEY` | cloud | Ed25519 PKCS#8 PEM. **Required in production**; dev generates one and stores it in the cloud DB |
| `CONSOLE_JWT_SECRET` | cloud | **Required in production**; dev uses a per-process random secret. Console sessions, MFA, CRM and other console settings: see [`INVYOX_CONSOLE.md`](INVYOX_CONSOLE.md#configuration-cloud) |
| `HEARTBEAT_INTERVAL_S`, `ACTIVE_POLL_S` | cloud | Defaults 60 and 5 |
| `INVYOX_REQUIRE_SOFTWARE_ID` | cloud | Default `true`: new installations must claim an issued Software ID. `false` = development only |
| `REGISTER_RATE_LIMIT` | cloud | `/register` calls per IP per 15 min (default 30) |
| `TRUST_PROXY` | cloud | Proxy hops trusted for the client IP (default `1`, i.e. behind InvyoX's load balancer). Set `0` if the cloud is exposed directly, or clients could spoof `X-Forwarded-For` to dodge the rate limit |
| `SOFTWARE_ID_PREFIX` | cloud | Two letters that start every Software ID (default `IX`). Changing it affects new stores only |
| `LICENCE_LEASE_DAYS` | cloud | How long a store keeps working without a check-in (default 30) |
| `DIAGNOSTIC_RETENTION_DAYS`, `TICKET_RETENTION_DAYS`, `AUDIT_RETENTION_DAYS` | cloud | Defaults 30, 365, 730 (see Retention) |

## Retention

All deletion is done by MongoDB TTL indexes (`expireAfterSeconds: 0`) on a date stored in each
document, so changing a retention setting affects new records without rebuilding indexes. MongoDB's
TTL monitor runs about once a minute.

| Data | Kept | Field |
|---|---|---|
| Cloud diagnostic reports | 30 days | `DiagnosticBundle.expires_at` |
| Cloud tickets | 365 days **after** resolved/closed; reopening (owner message, agent reply, status change) clears it | `SupportTicket.purge_at` |
| Cloud audit, commands, sessions | 730 days | `purge_at` |
| Store: undeliverable outbox items | 30 days (visible in diagnostic reports meanwhile) | `SupportOutbox.purge_at` |
| Store: ticket cache | Mirrors the cloud on every successful fetch | — |
| Store: support History, sessions, commands | Kept — the owner's own record on their own machine | — |

Records created before retention was added have no date and are never auto-deleted; backfill with
e.g. `db.cloudaudits.updateMany({purge_at:{$exists:false}}, [{$set:{purge_at:{$dateAdd:{startDate:"$createdAt",unit:"day",amount:730}}}}])`.

Generate a signing key and the matching public key for stores:

```bash
openssl genpkey -algorithm ed25519 -out invyox-signing.pem && openssl pkey -in invyox-signing.pem -pubout
```

## Running it locally

```bash
docker compose --profile support-cloud up -d --build
```

Then set `INVYOX_CLOUD_URL=http://invyox-cloud:7001` and `INVYOX_ALLOW_INSECURE_CLOUD_URL=true` in `.env` and `docker compose up -d backend`.
Create a console account (the password is read from the environment so it stays out of shell history):

```bash
cd cloud && CONSOLE_AGENT_PASSWORD='<12+ chars>' npm run create-agent -- you@invyox.in "Your Name" owner_admin
```

Console: http://localhost:7001/console/ · Owner side: InVenTO → **Support** in the sidebar.

## Tests

```bash
cd cloud && npm test
```

```bash
cd backend && npm test
```

```bash
cd frontend && npm test
```

Added with the console platform: `cloud/test/console.test.ts` (41: cookie/CSRF/MFA/revocation/idle expiry/login limits,
service tokens, dual control, RBAC + deny-by-default + OpenAPI, audit export, CSP; inbox SLA, plan policies, internal-note
isolation, views/filters/cursors, reopen, validation, attachments, phone tickets + macros; CRM activation/timeline, object
access, idempotency/concurrency, lead→deal→won without licence change, onboarding evidence/escalation, follow-up tasks,
masking + outreach preferences, backfill, reports/exports, outbox retry/dead-letter/replay, OAuth/webhooks/disconnect,
SSRF guard; insights/clusters, engineering checklist, KB copilot citations; staged rollout, signed offers, failed updates,
known issues; ops metrics/alerts; CRM off without breaking support), `cloud/test/classify.test.ts` (3: Claude classifier
with keyword fallback, no network), `cloud/test/router.test.ts` (3: console deep links, malformed ids, search),
`backend/test/repair.test.ts` (13: cloud-URL validation, every repair report incl. no customer data leaks, device
allow-list), e2e step 15 (devices, inbox isolation, owner attachment consent, repair report end to end), and
`frontend/test/supportTabs.test.ts` (4: Support `?tab=` whitelist and URL sync).

Tests use Node's built-in runner and start a throwaway `mongod` (temporary directory, random
localhost port — `test-support/mongod.ts`); they skip if `mongod` isn't installed. Coverage:

- `backend/test/plugins.test.ts` (8): owner approval, tampered / foreign / mismatched / too-new /
  broken packages refused, scope and owner-only enforcement, upgrade/removal rollback with
  re-verification, sandbox has no host access and stops runaway loops and memory, reports see no
  contact details or costs, the 400-day cap, roles, switch-off and removal.
- Licence: rule-by-rule unit tests and the gate (backend), disable → locked → offline stays locked →
  enable → unlocked, and lease lapse → locked → renewed (e2e), signed licences on every check-in (cloud).
- Add-ons end to end: upload → install in session → owner approval → figure computed on real stock (e2e);
  registry validation, signing, immutability, no agent-supplied code, withdrawal (cloud).
- `cloud/test/cloud.test.ts` (16): registration idempotency, key takeover, bad/stale proof, health
  allow-list, disable/rotate permissions, Software ID issue/claim/one-installation/reopen/expire/cancel and claim rate limit, plan codes (wrong, single-use, unlimited,
  revoked, expired, admin-only), per-IP register limit, ticket classification and idempotency,
  ticket retention, console auth, single-use session codes, agent binding, cloud scope check,
  diagnostic bundles + TTL, expiry, redeem rate limiting, revoke cancels queue.
- `backend/test/support.test.ts` (16): signature/tamper/foreign key, wrong store, expiry, unknown
  type, invalid payload, local scope enforcement, inactive sessions, sensitive approve/reject,
  rollback ordering, redaction rules, diagnostics content (no business data) and scope, sealed
  secrets, offline queueing, owner-only routes, revoke.
- `backend/test/e2e-support.test.ts` (11): the whole milestone across real HTTP with two databases,
  plus rotation, disable, wrong pinned key, owner activation, diagnostics end to end, outbox and
  ticket-cache retention, protocol-file parity.

## Known gaps and next steps (in priority order)

Done since the first milestone: Software ID issued first + strict setup + permissions step, register rate limits, diagnostics reports, retention,
licence lease + suspension, per-store add-ons.

**Limits of licence enforcement, honestly:** it runs on the customer's machine. It stops normal use
and casual workarounds (going offline, blocking InvyoX, editing the licence, setting the clock back),
but someone with direct database access (e.g. deleting `support_connector`) or the source code can
defeat it. Owners also cannot reach their records while locked — consider a read-only export for GST
record keeping before using suspension with real customers.

0. **More add-on extension points.** Today: reports and dashboard figures. Next candidates: invoice
   print extras, custom fields, export formats (Tally). Anything that *changes* data must stay
   sensitive, audited and reversible.

1. **Repair write commands.** Read-only repair reports are built; `reconciliation.repair`, `template.apply`,
   `module.toggle`, `feature_flag.set`, `role_permission.update` must be `sensitive` and reversible when added.
2. **Shared rate limits.** The register / redeem limits are in-memory per cloud process; move them
   to Redis or MongoDB before running more than one cloud instance.
3. **Recent-error capture** wraps `console.error`; a structured logger would let diagnostics include
   route and status codes without regex redaction.
4. **Real AI classifier.** Swap `keywordClassifier` for an LLM-backed `TicketClassifier`; keep the
   keyword one as the fallback.
5. **Push channel.** Replace fast polling with an outbound WebSocket from the connector.
6. ~~**Console hardening.**~~ Done: MFA, per-agent audit export, HttpOnly cookie sessions with CSRF, CSP on
   `/console`, revocable sessions, granular roles, dual control (see `INVYOX_CONSOLE.md`).
7. **Personalization & vertical packages (Loops 6–7).** Move more `storeConfig` blocks behind
   handlers (feature flags / module toggles first, all `sensitive`), then introduce
   `VerticalPackage` so jewellery defaults come from a package instead of shared code.
8. **Multi-device.** Only the backend host is a `StoreDevice`; counters/phones are not tracked yet.
9. **Shared protocol package.** The two `protocol.ts` copies could become a workspace package once
   the repo adopts npm workspaces.
