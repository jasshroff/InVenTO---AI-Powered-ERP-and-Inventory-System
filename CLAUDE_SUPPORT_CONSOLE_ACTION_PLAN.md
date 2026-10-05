# Claude-Ready Action Plan: Make InvyoX Support Console Startup-Grade

## Mission

InVenTO already has a strong remote-support foundation: Software ID activation, heartbeats, support tickets, owner-approved support sessions, signed remote commands, diagnostics, licence enforcement, audit history, retention, and signed add-ons.

The next goal is to turn the InvyoX Support Console from a secure support bridge into the internal operating system of a serious software startup: support, customer success, product intelligence, release operations, onboarding, and engineering feedback should all meet in one console.

Build this without weakening the trust model:

- no hidden developer mode
- no InvyoX credentials inside customer apps
- no customer business data leaving the store without consent
- all sensitive remote changes must be scoped, approved, audited, and reversible where possible
- daily ERP work must remain local-first

## Implementation Status (2026-10-05)

All six phases are implemented (operating reference: [`docs/INVYOX_CONSOLE.md`](docs/INVYOX_CONSOLE.md)):
Phase 1 inbox (assignment, teams, internal notes, SLA policies, macros, saved views, notifications, attachments, call logs),
Phase 2 product intelligence (insights, clusters, dashboard, export), Phase 3 read-only repair commands (sensitive write
commands deliberately deferred as this plan specifies), Phase 4 console security (HttpOnly sessions, CSRF, MFA, revocation,
CSP, audit export, granular roles, dual control), Phase 5 customer success (CRM accounts, contacts, onboarding, tasks,
renewals, explainable health), Phase 6 release operations (signed staged rollouts, adoption, release health, known issues),
plus engineering issues, knowledge base + copilot, optional Claude classifier with keyword fallback, multi-device reporting,
observability (request ids, metrics, alerts) and a rebuilt console UI. Not built: the store-side full-app updater and
sensitive repair write commands.

## Current Baseline

Read these first:

- `docs/INVYOX_SUPPORT.md`
- `INVYOX_SUPPORT_CONSOLE_LOOP_PROMPT.md`
- `cloud/src/models.ts`
- `cloud/src/routes/console.ts`
- `cloud/src/routes/connector.ts`
- `cloud/public/index.html`
- `backend/src/support/models.ts`
- `backend/src/support/commands.ts`
- `frontend/src/pages/Support.tsx`

What already exists:

- Store activation through InvyoX-issued Software ID and PIN.
- Store heartbeat and safe health reporting.
- Owner support chat that creates structured tickets.
- Keyword-based `TicketClassifier` interface.
- Support Console views for stores, tickets, sessions, diagnostics, audit, add-ons, and plan codes.
- Owner-approved support sessions with one-time codes and scopes.
- Signed remote commands with local verification.
- Redacted diagnostic bundles with TTL.
- Cloud and store-side audit history.
- Licence lease and suspension.
- Signed add-on registry and sandboxed add-on execution.

## What Is Missing

### 1. Support Inbox Operations

The console has tickets, but not a real support inbox.

Missing:

- ticket owner / assignee
- support teams or queues
- priority queue views
- SLA timers and breach state
- business-hours calendars
- first-response and resolution targets
- internal notes
- mentions or handoff notes
- saved replies / macros
- private tags
- follow-up dates
- reopen reasons
- escalation reasons
- duplicate ticket linking
- incident/problem grouping
- attachments and screenshots
- notifications for urgent or stale tickets

Add this before building fancy AI, because humans need a reliable workbench first.

### 2. Customer Success Layer

The console knows stores, but it does not yet manage customer relationships.

Missing:

- store profile page beyond technical data
- owner/contact records
- onboarding stage
- trial expiry and conversion state
- implementation checklist
- plan history
- payment/subscription state placeholder
- health score
- last meaningful contact
- follow-up tasks
- customer notes
- risk flags
- expansion/upgrade opportunity tracking

For InvyoX, every store should have a lifecycle: issued -> setup -> onboarded -> active -> growing -> at-risk -> renewed/upgraded.

### 3. Product Intelligence

Tickets are not yet converted into product signal.

Missing:

- repeated issue clustering
- feature request grouping
- vertical demand tracking
- module-level pain ranking
- bug/feature/training/compliance dashboards
- ticket-to-insight conversion
- insight status: new, accepted, planned, shipped, rejected
- affected stores and business types
- revenue/plan impact
- links from insights back to tickets
- export for roadmap planning

Every support ticket should teach the product team something.

### 4. Engineering Feedback Loop

There is no bridge from support to engineering work.

Missing:

- bug report object separate from ticket
- reproducibility fields
- impacted versions
- diagnostic bundle linking
- command history linking
- release/version correlation
- engineering status
- owner-visible status summary
- internal severity vs customer urgency
- links to issue tracker or PRs
- fix verification checklist

Support should be able to turn "billing total wrong" into a structured engineering case with logs, version, diagnostic report, affected module, reproduction notes, and owner-safe updates.

### 5. Release And Update Operations

Signed full-app updates are still missing.

Missing:

- `AppRelease`
- release channel: internal, beta, stable
- staged rollout rules
- per-store rollout state
- compatibility checks
- release notes
- known issues
- rollout pause/resume
- rollback guidance
- adoption dashboard
- failed update reporting
- release health by version

This matters because InvyoX will support many stores. Support needs to know who is on which version and whether a release caused new tickets.

### 6. Observability And Diagnostics

Diagnostics exist, but they are still thin for real operations.

Missing:

- structured logger
- request IDs
- route/status/error metrics
- frontend error capture
- backend error capture
- migration status
- reconciliation summary
- printer/device test results
- slow operation summary
- command failure analytics
- alert rules
- "open diagnostic from ticket" workflow

Diagnostics should answer: what broke, where, since when, on which version, and what safe next action is available?

### 7. Repair Tooling

Remote commands currently cover diagnostics, support preferences, and add-ons. Repair is still mostly a plan.

Missing safe commands:

- `reconciliation.check`
- `printer.test`
- `settings.diff`
- `template.preview`
- `backup.verify`
- `migration.status`
- `licence.refresh`
- `cache.clear`

Later, only after read-only commands are proven:

- `reconciliation.repair`
- `template.apply`
- `module.toggle`
- `feature_flag.set`
- `role_permission.update`

All write commands must remain sensitive, owner-approved, audited, and rollback-aware.

### 8. Console Security Hardening

The docs already call this out and the code confirms it is still missing.

Missing:

- console MFA
- httpOnly cookie auth instead of `sessionStorage`
- CSRF protection after cookie auth
- strict CSP on `/console`
- agent session revocation
- finer RBAC than `agent` and `admin`
- per-agent audit export
- IP/device/session audit details
- admin action approvals for very sensitive operations

Do not expand remote power before hardening console identity.

### 9. Knowledge Base And AI Copilot

The current AI response is a classifier reply, not a support copilot.

Missing:

- internal knowledge articles
- owner-facing help articles
- runbooks
- suggested replies with citations to KB
- ticket summaries
- next-best action recommendation
- diagnostic explanation
- duplicate detection
- feature request extraction
- quality feedback on AI replies
- LLM classifier with keyword fallback

AI should assist agents, but the source of truth should be stored runbooks and audited actions.

### 10. Omnichannel Support

The app has in-app support chat, but real stores will also use calls, WhatsApp, and photos.

Missing:

- manual call log
- WhatsApp/email placeholders or integrations
- attachment model
- screenshot/photo upload with consent
- hardware/printer photo workflow
- owner contact preference enforcement
- support availability/business hours

Start with manual logging and attachment upload before integrating external channels.

### 11. Multi-Device Support

The schema supports devices, but only the backend host is fully represented.

Missing:

- counters/phones/tablets as first-class devices
- last signed-in user per device
- device permissions state
- app version per device
- browser/device capability
- printer/scanner mapping
- device-specific diagnostics
- "this issue affects only counter 2" tracking

For retail stores, hardware and counter-level support will be common.

### 12. Console UX And Maintainability

The current console is a single static `index.html`. It is useful for bootstrap, but it will become hard to maintain.

Missing:

- real frontend app structure
- route-level views
- reusable components
- accessible tables/forms
- pagination
- keyboard-friendly support inbox
- loading/error states
- responsive dense dashboard
- visual hierarchy for urgent work
- tests for console flows

Do not redesign everything at once. First add backend value, then migrate the console UI when the operating model is clearer.

## Priority Order

### Phase 0: Do Not Break Trust

Before adding new power:

- Preserve owner-approved Support Mode.
- Keep customer data local unless explicitly approved.
- Keep all remote write operations scoped, signed, audited, and rollback-aware.
- Add tests for every new support command.
- Never add arbitrary command execution.

Acceptance:

- Existing support tests still pass.
- No new command can change store data without session scope and approval where sensitive.

### Phase 1: Real Support Inbox

Add ticket operations that every startup support team needs.

Models:

- `SupportTeam`
- `TicketAssignment`
- `TicketInternalNote`
- `TicketTag`
- `TicketEvent`
- `SlaPolicy`
- `SavedView`
- `Macro`

Ticket fields to add:

- `assignee`
- `team`
- `tags`
- `sla_policy_id`
- `first_response_due_at`
- `resolution_due_at`
- `sla_state`
- `first_response_at`
- `resolved_at`
- `reopen_count`
- `last_owner_message_at`
- `last_agent_reply_at`
- `internal_priority`

Console features:

- My tickets
- Unassigned
- Urgent
- Breaching soon
- Waiting on owner
- Stale open tickets
- Ticket assignment
- Internal note composer
- Macro reply selector
- Agent handoff note

Acceptance:

- A ticket can be assigned to an agent and team.
- Agents can add internal notes not visible to the owner.
- SLA due dates are computed from priority and plan.
- Ticket list can filter by assignee/team/SLA state.
- Replies set first response timestamps.
- Resolved/closed tickets keep existing retention behavior.
- Cloud audit records assignment, note, SLA, and status changes.

### Phase 2: Product Intelligence

Convert repeated support pain into roadmap evidence.

Models:

- `ProductInsight`
- `InsightSource`
- `FeatureRequest`
- `ProblemCluster`

Insight fields:

- `type`: bug, feature, vertical, training, compliance, hardware, upgrade
- `title`
- `summary`
- `module`
- `business_type`
- `severity`
- `status`
- `source_ticket_ids`
- `affected_store_ids`
- `count`
- `first_seen_at`
- `last_seen_at`
- `suggested_action`
- `owner_visible_status`

Console features:

- Product dashboard
- Top issues by module
- Top feature asks
- Vertical demand board
- Upgrade opportunities
- Convert ticket to insight
- Link ticket to existing insight

Acceptance:

- Closing a ticket can create or link a product insight.
- Console aggregates repeated asks by category/module/business type.
- Product insight pages link back to source tickets.
- Private ticket messages are not exposed unnecessarily.

### Phase 3: Diagnostics And Repair

Make support faster without giving agents unsafe power.

Commands to add first:

- `reconciliation.check` as read-only report
- `printer.test` as read-only/device-safe report
- `settings.diff` as read-only report
- `backup.verify` as read-only report
- `migration.status` as read-only report

Later sensitive write commands:

- `feature_flag.set`
- `module.toggle`
- `template.apply`
- `role_permission.update`
- `reconciliation.repair`

Acceptance:

- Read-only repair commands return structured reports.
- Write commands require owner approval.
- Every repair action links to a ticket/session/agent/reason.
- Owner history explains what was checked or changed in plain language.

### Phase 4: Console Security

Harden the internal console before deeper remote capabilities.

Tasks:

- Replace bearer token in `sessionStorage` with httpOnly secure sameSite cookie.
- Add CSRF protection for cookie-authenticated writes.
- Add MFA fields and login flow for `ConsoleAgent`.
- Add agent session model and revoke endpoint.
- Add CSP header for `/console`.
- Add per-agent audit export.
- Add role permissions: support, success, developer, admin, owner-admin.

Acceptance:

- Console still signs in and calls APIs.
- Token is not available to browser JavaScript.
- MFA can be required per agent.
- Admin can revoke a console session.
- `/console` sends a strict CSP.
- Audit export can be filtered by agent/date/action.

### Phase 5: Customer Success

Make InvyoX proactive, not only reactive.

Models:

- `StoreContact`
- `StoreLifecycle`
- `CustomerNote`
- `CustomerTask`
- `HealthScore`

Console features:

- Store timeline
- Onboarding checklist
- Trial/renewal/upgrade reminders
- Customer notes
- Follow-up tasks
- At-risk stores
- Store health dashboard

Acceptance:

- A support agent can schedule a follow-up.
- Store profile shows lifecycle stage and last contact.
- Health score combines last seen, open urgent tickets, setup state, licence state, and adoption signals.

### Phase 6: Release Operations

Prepare for real-world updates.

Models:

- `AppRelease`
- `ReleaseChannel`
- `ReleaseRollout`
- `StoreReleaseState`
- `KnownIssue`

Console features:

- Releases page
- Rollout cohort selector
- Store version adoption
- Failed update list
- Known issue linking to tickets
- Release health dashboard

Acceptance:

- A release can be created with version, channel, notes, compatibility, and rollout policy.
- Stores report current version through heartbeat.
- Tickets can be filtered by app version/release.
- Rollout can be paused.

## First Implementation Slice For Claude

Start with Phase 1. It gives InvyoX immediate operational value and creates structure for every later layer.

Implement this smallest end-to-end slice:

```text
Ticket assignment + internal notes + SLA due dates + inbox filters
```

Scope:

- Cloud backend only, plus minimal console UI.
- Do not change store connector trust model.
- Do not change owner app unless needed for compatibility.
- Keep current ticket creation flow working.

Files likely to change:

- `cloud/src/models.ts`
- `cloud/src/routes/console.ts`
- `cloud/public/index.html`
- `cloud/test/cloud.test.ts`
- `docs/INVYOX_SUPPORT.md`

Detailed tasks:

1. Extend `SupportTicket` with:
   - `assignee`
   - `team`
   - `tags`
   - `first_response_at`
   - `first_response_due_at`
   - `resolution_due_at`
   - `sla_state`
   - `reopen_count`
   - `last_owner_message_at`
   - `last_agent_reply_at`
   - `internal_priority`

2. Add `TicketInternalNote` model or embed internal notes safely:
   - not returned to connector `/tickets`
   - returned only to console ticket detail
   - audited when added

3. Add SLA helper:
   - urgent: first response 15 min, resolution 4 h
   - high: first response 1 h, resolution 24 h
   - normal: first response 4 h, resolution 3 days
   - low: first response 1 day, resolution 7 days
   - use calendar time for the first version; leave business-hours policy as a later model

4. On ticket creation:
   - set SLA due dates from severity
   - set `last_owner_message_at`
   - set `sla_state`

5. On owner reply:
   - update `last_owner_message_at`
   - reopen resolved/closed/waiting tickets as today
   - increment `reopen_count` if reopening from resolved or closed
   - clear `purge_at`

6. On agent reply:
   - set `first_response_at` if missing
   - update `last_agent_reply_at`
   - default status to `waiting_on_owner`
   - recompute `sla_state`

7. Add console endpoints:
   - `PATCH /tickets/:id/assign`
   - `POST /tickets/:id/internal-notes`
   - extend `GET /tickets` filters: `assignee_id`, `team`, `tag`, `sla_state`
   - extend `PATCH /tickets/:id` to update tags/internal priority safely

8. Console UI:
   - filters: Mine, Unassigned, SLA state, Assignee, Team, Tag
   - ticket detail: assignee/team/tags/SLA due dates/internal notes
   - add internal note box
   - assignment controls

9. Tests:
   - ticket creation sets SLA fields
   - agent reply sets first response
   - internal notes are not visible to store connector
   - assignment is audited
   - filters work
   - reopening resolved ticket clears retention and increments count

10. Docs:
   - update `docs/INVYOX_SUPPORT.md` with the new inbox model and operations.

## Claude Copy-Paste Prompt

```text
You are working in the InVenTO repo. Build the next startup-grade InvyoX Support Console slice.

First read:
- docs/INVYOX_SUPPORT.md
- INVYOX_SUPPORT_CONSOLE_LOOP_PROMPT.md
- cloud/src/models.ts
- cloud/src/routes/console.ts
- cloud/src/routes/connector.ts
- cloud/public/index.html
- cloud/test/cloud.test.ts

Do not weaken the support trust model. Do not add hidden developer mode, arbitrary remote execution, or customer-data export. Do not change daily ERP workflows. Keep owner-approved support sessions and signed commands intact.

Implement Phase 1 only: ticket assignment + internal notes + SLA due dates + inbox filters.

Backend requirements:
- Extend SupportTicket with assignee, team, tags, first_response_at, first_response_due_at, resolution_due_at, sla_state, reopen_count, last_owner_message_at, last_agent_reply_at, internal_priority.
- Add safe internal notes for console agents only. Internal notes must never be returned to the store connector ticket APIs.
- Add simple calendar-time SLA defaults by severity:
  urgent: first response 15 minutes, resolution 4 hours
  high: first response 1 hour, resolution 24 hours
  normal: first response 4 hours, resolution 3 days
  low: first response 1 day, resolution 7 days
- Set SLA fields on ticket creation.
- On owner replies, update last_owner_message_at, reopen waiting/resolved/closed tickets, clear purge_at, and increment reopen_count when reopening resolved/closed.
- On agent replies, set first_response_at if missing, update last_agent_reply_at, default status to waiting_on_owner, and recompute sla_state.
- Add console endpoints for assignment, internal notes, and filters by assignee/team/tag/sla_state.
- Audit assignment, internal note, SLA/status changes.

Console UI requirements:
- Add filters for Mine, Unassigned, SLA state, Assignee, Team, Tag.
- Ticket detail should show assignee, team, tags, SLA due dates, internal priority, reopen count, and internal notes.
- Add controls to assign a ticket and add an internal note.

Tests:
- Add cloud tests for SLA fields on creation, first response tracking, internal notes not visible to connector APIs, assignment audit, filters, and reopen behavior.
- Keep existing support tests passing.

Docs:
- Update docs/INVYOX_SUPPORT.md with the new support inbox model and workflow.

Before coding, inspect the current implementation and keep the changes scoped to the cloud support console. After coding, run cloud tests. If tests cannot run because of missing local dependencies, report that clearly.
```

## Later Claude Prompts

After Phase 1 passes, continue in this order:

1. Product intelligence: `ProductInsight`, repeated issue grouping, ticket-to-insight linking, product dashboard.
2. Read-only repair tools: `reconciliation.check`, `printer.test`, `settings.diff`, `backup.verify`, `migration.status`.
3. Console security: MFA, httpOnly cookies, CSRF, CSP, agent sessions, audit export.
4. Customer success: store lifecycle, contacts, notes, tasks, health score.
5. Release operations: signed release model, staged rollout, release health, known issues.

## External Benchmarks

Mainstream support systems generally treat inbox assignment, SLAs, workflow automation, and reporting as core support operations. For reference, see Intercom's inbox/SLA guidance, Zendesk's SLA policy and automation documentation, and Sentry's issue/release-health workflows.
