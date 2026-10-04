# InvyoX Remote Support Console And Dynamic Store Software Loop Prompt

## Product Intent

InVenTO is a configurable ERP and business-management platform for Indian businesses. Jewellery is the first implemented vertical, but the product must grow into many business types without creating store-specific code forks.

Every owner's app should feel like their own business software, while staying connected to InvyoX for support, diagnostics, updates, configuration, vertical packages, and feature requests.

The goal is:

```text
single codebase
+ business vertical packages
+ per-store personalization
+ secure cloud connector
+ owner-approved support mode
+ remote config/templates/rules/plugins
+ InvyoX support console
+ complete audit and rollback
```

## Non-negotiable Security Rules

Do not build hidden developer backdoors.

Do not embed InvyoX admin/developer credentials inside customer apps.

Do not allow silent remote changes to sensitive settings, documents, permissions, data, backups, or customer/business information.

Do not solve personalization by editing source code for one store.

All remote assistance must be:

- owner/admin initiated or owner/admin approved
- scoped by permission
- time-limited
- logged
- reversible when possible
- routed through signed commands from InvyoX Cloud

Use **Support Mode**, not hidden developer mode.

## Target Architecture

```text
Customer Device/App Package
macOS / Windows / Android / iOS / Web
        |
        | local APIs, local-first ERP work
        v
InVenTO Local Backend / Store Connector
        |
        | outbound HTTPS + WebSocket, queued when offline
        v
InvyoX Cloud Support Bridge
        |
        v
InvyoX Support Console
AI Support + Human Support + Developer Tools
```

The customer app works locally for daily business operations. The cloud connection assists with support, licensing, updates, backups if enabled, diagnostics, remote configuration, feature requests, and product intelligence.

## Core Systems To Build

1. **Store Connector**
   - Runs inside each owner installation/app package.
   - Registers store/device identity.
   - Tracks the backend host first, then expands to counters, phones, tablets, and owner apps as `StoreDevice` records.
   - Maintains outbound secure connection to InvyoX Cloud.
   - Uses an outbound WebSocket push channel for commands and support events once the first polling prototype is proven.
   - Sends heartbeats, app version, platform, health status, safe logs, and support messages.
   - Receives signed remote commands.
   - Queues events/actions when internet is offline.

2. **InvyoX Cloud Support Bridge**
   - Central API for all connected stores.
   - Handles store registration, license/enrollment validation, authentication, heartbeats, support sessions, tickets, diagnostics, commands, update channels, and feature flags.
   - Rate-limits registration and enrollment endpoints per IP, store identifier, and device fingerprint where available.
   - Never assumes direct LAN access to customer systems.

3. **InvyoX Support Console**
   - Internal dashboard for AI support, human support, and authorized developers.
   - Shows connected stores, devices, app versions, tickets, diagnostics, feature requests, support sessions, remote config, and audit history.
   - Requires MFA for console accounts.
   - Uses secure httpOnly cookies instead of browser sessionStorage/localStorage tokens.
   - Serves the console with a strict Content Security Policy.
   - Provides per-agent audit export.

4. **Support Chat And Ticket Engine**
   - In-app owner support chat.
   - LLM-backed `TicketClassifier` converts conversations into structured tickets/leads.
   - Keyword/rule classifier remains as fallback when the LLM is unavailable or confidence is too low.
   - Tracks bugs, feature requests, configuration needs, training requests, hardware/printer issues, recovery requests, and upgrade opportunities.

5. **Support Mode / Remote Admin Session**
   - Owner/admin starts a session from the app.
   - App generates a one-time support code with expiry.
   - Owner chooses scopes: diagnostics, config changes, template changes, remote screen help, backup/restore, repair tools.
   - InvyoX console enters the code and receives only approved scopes.

6. **Remote Configuration Engine**
   - Store-level settings.
   - Feature flags.
   - Module enablement.
   - Role and permission changes.
   - Numbering prefixes.
   - Business terminology.
   - Dashboard layout and KPI choices.
   - Regional/language preferences.

7. **Template And Document Engine**
   - Invoice templates.
   - Tag/label templates.
   - Receipts.
   - Reports.
   - Message templates.
   - Print margin/device profiles.
   - Preview and rollback.

8. **Rule And Workflow Engine**
   - Pricing rules.
   - GST/compliance rules.
   - Approval rules.
   - Discount rules.
   - Business-type workflows.
   - Custom fields and form sections.

9. **Vertical Package System**
   - Jewellery as first vertical.
   - Future examples: garments, pharmacy, grocery, electronics, service businesses, wholesalers.
   - Each package defines modules, terminology, fields, document defaults, pricing behavior, reports, assistant intents, and compliance defaults.
   - Jewellery defaults should come from a `VerticalPackage`, not from shared platform code.

10. **Plugin/Add-on System**
    - Signed InvyoX plugins only.
    - Sandboxed execution.
    - Store-level enablement.
    - Versioned rollout and rollback.

11. **Signed Update Engine**
    - Used when actual app code must change.
    - Supports staged rollout, channels, version compatibility, rollback guidance, and release notes.

12. **Audit, Consent, And Rollback Engine**
    - Every remote action logs who, what, when, why, ticket, old value, new value, approval source, and rollback availability.
    - Sensitive actions require explicit approval.
    - Tickets, cloud audit, diagnostic bundles, and failed support outbox items must have explicit retention rules and TTL indexes where deletion is allowed.

13. **Shared Protocol Package**
    - Connector and cloud/console code must share one protocol contract.
    - Until npm workspaces are introduced, keep protocol files in sync deliberately.
    - Once the repo adopts npm workspaces, move duplicate `protocol.ts` files into a shared workspace package.

## Agent Operating Loop

Use this loop continuously. Do not jump straight into broad implementation.

```text
1. Observe
   Read current code/docs.
   Identify what already exists.
   Identify current coupling, missing models, missing APIs, and risky assumptions.

2. Model
   Define the domain model before coding:
   Store, Device, StoreConnector, SupportSession, SupportTicket,
   DiagnosticBundle, RemoteCommand, CommandApproval, AuditEvent,
   FeatureFlag, StoreConfig, VerticalPackage, Template, Rule, Plugin.

3. Slice
   Pick the smallest end-to-end slice that proves the architecture.
   Example: store registration -> heartbeat -> support console list.

4. Implement
   Build the slice using existing project patterns.
   Keep daily local ERP workflows untouched.

5. Verify
   Add tests for the slice.
   Verify security boundaries, offline behavior, and audit logging.

6. Review
   Ask: does this create a backdoor?
   Ask: can this be done by config/template/rule/plugin instead of custom code?
   Ask: can the owner approve and later understand this action?

7. Record
   Update docs, API contracts, and operational notes.

8. Repeat
   Move to the next loop only after the current slice is tested and documented.
```

## Development Loops To Implement

### Loop 1: Store Registration

Build the first connection between an owner installation and InvyoX Cloud.

Flow:

```text
Owner completes setup
-> InVenTO creates local store identity
-> Store registers with InvyoX Cloud using license/enrollment code
-> Cloud returns store_id, connector credentials, and support configuration
-> App stores credentials securely
-> Support Console shows the store
```

Acceptance:

- Store has stable `store_id`.
- Each device has stable `device_id`.
- `/register` validates a license/enrollment code before activating the connector.
- `/register` is rate-limited per IP and should also consider store/device signals where possible.
- Trial stores appear as `trial` only when the enrollment policy allows trial registration.
- Credentials are not hardcoded.
- Re-registration is safe and idempotent.
- Store can be disabled or rotated from cloud.
- First implementation may track only the backend host as `StoreDevice`, but the schema must support counters, phones, tablets, and owner apps.

### Loop 2: Heartbeat And Health

Flow:

```text
Store connector sends heartbeat
-> Cloud stores latest online/offline status
-> Console shows app version, platform, device, local backend status, database status
```

Acceptance:

- Heartbeats are outbound only.
- Offline heartbeats are queued/retried.
- Console shows last seen time.
- No business/customer data is sent unless explicitly approved.
- Polling may be used only as a temporary bootstrap; the target channel is outbound WebSocket from connector to cloud.

### Loop 3: In-app Support Chat To Ticket

Flow:

```text
Owner opens Support
-> chats with InvyoX AI
-> app attaches safe context
-> LLM-backed TicketClassifier classifies issue
-> keywordClassifier fallback runs when LLM is unavailable or low confidence
-> ticket is created/updated
-> support team sees structured ticket
```

Ticket categories:

- bug
- feature request
- configuration change
- invoice/print template issue
- hardware/scanner/printer issue
- training/help
- backup/restore/recovery
- compliance/reporting
- vertical package need
- upgrade/sales opportunity

Acceptance:

- Chat works from desktop and mobile packages.
- AI creates structured ticket fields.
- `TicketClassifier` has a stable interface so the LLM implementation and keyword fallback can be swapped without changing ticket creation code.
- Owner can see ticket status.
- Console can filter by business type, module, platform, severity, and plan.

### Loop 4: Owner-approved Support Session

Flow:

```text
Owner/admin clicks Start Support Session
-> chooses scopes
-> app creates one-time code
-> InvyoX support enters code in console
-> cloud validates code and scopes
-> connector opens scoped session
-> all actions are audited
```

Scopes:

- diagnostics only
- view safe config
- update config
- update templates
- request screenshot
- remote screen help
- run repair/reconciliation tool
- backup/restore assistance

Acceptance:

- Codes expire.
- Sessions can be revoked.
- Permissions are scoped.
- Actions outside scope fail.
- Owner can view support session history.

### Loop 5: Remote Commands

Remote commands are signed cloud instructions received by the store connector.

Command examples:

- enable module
- update invoice template
- change printer margin
- update role permission
- `request_diagnostics` with `diagnostics` scope
- run reconciliation check
- enable feature flag
- install signed plugin
- schedule update

Acceptance:

- Commands are signed and verified.
- Sensitive commands require approval.
- Every command has audit log.
- Commands are idempotent where possible.
- Failed commands return structured failure reasons.
- Failed commands retained in `support_outbox` must have a retry policy and TTL/cleanup policy.

### Loop 6: Dynamic Personalization

Flow:

```text
Owner changes personalization
or InvyoX support applies approved config
-> app refreshes store identity layer
-> UI/docs/templates/workflows reflect owner's store
```

Personalization dimensions:

- business name and branding
- owner terminology
- business type
- module visibility
- role labels
- document names
- item/custom fields
- invoice/receipt/tag layouts
- message templates
- dashboard KPIs
- language and regional defaults

Acceptance:

- Shared ERP UI uses neutral platform language.
- Vertical-specific language appears only through package/config.
- Personalization changes do not require redeploy.
- Preview and rollback exist for document/template changes.
- Feature flags and module toggles move behind handlers first.
- Any personalization handler marked `sensitive` requires scoped support-session approval and audit logging.

### Loop 7: Vertical Packages

Flow:

```text
Owner selects business type
-> app applies vertical package defaults
-> owner personalizes
-> package can receive remote updates
```

Package contract:

- modules
- navigation
- inventory fields
- customer/supplier fields
- pricing rules
- compliance rules
- default templates
- default reports
- assistant intents
- dashboard KPIs
- sample setup presets

Acceptance:

- Jewellery is implemented as the first package.
- Shared platform is not hardcoded to jewellery.
- A second package can be added without source-code duplication.
- Jewellery defaults currently in shared `storeConfig` should migrate into the jewellery `VerticalPackage` in stages.
- Shared code should call package handlers for feature flags, module toggles, defaults, terminology, and document presets.

### Loop 8: Diagnostics And Repair

Flow:

```text
Support sends signed `request_diagnostics` command with `diagnostics` scope
-> owner approves if sensitive
-> connector builds redacted diagnostic bundle
-> cloud stores bundle
-> support/AI analyzes and suggests safe actions
```

Diagnostics can include:

- app version
- OS/platform
- device ID
- enabled modules
- recent errors
- failed commands
- print profile summary
- database health
- migration status
- reconciliation results

Acceptance:

- `request_diagnostics` is implemented as a remote command requiring the `diagnostics` support-session scope.
- `DiagnosticBundle` is stored in cloud with owner/store/device/ticket/session references.
- `DiagnosticBundle` has a retention TTL index.
- Secrets are redacted.
- Customer/business data is excluded unless owner explicitly approves.
- Bundles have retention policy.
- Repair tools are audited and reversible where possible.

### Loop 9: Product Intelligence And Lead Capture

Every support interaction becomes product signal.

Flow:

```text
Ticket/Chat/Command/Failure
-> AI classifies pattern
-> product insight created
-> roadmap/upsell/support action suggested
```

Lead types:

- problem lead
- feature lead
- vertical lead
- training lead
- upgrade lead
- hardware/service lead
- compliance lead

Acceptance:

- Console aggregates repeated asks by business type/module.
- Product team can see top requested features.
- Sales/support can see upgrade opportunities.
- No private customer content is exposed unnecessarily.
- Tickets and product-intelligence artifacts have explicit retention policies.
- Cloud audit logs have a retention/export policy; retention may be longer than tickets because audit trails support trust and compliance.

### Loop 10: Update And Rollout

Flow:

```text
InvyoX publishes signed update
-> store checks compatibility
-> owner/admin or policy approves
-> update installs
-> connector reports success/failure
```

Acceptance:

- Signed updates only.
- Staged rollout.
- Version compatibility checks.
- Rollback guidance.
- Update history visible in console.

## First Implementation Milestone

Build the smallest useful end-to-end system:

```text
Store registration
-> heartbeat
-> support chat creates ticket
-> support console lists store and ticket
-> owner-approved support session
-> one safe remote command: update a harmless store setting
-> request_diagnostics command creates a redacted DiagnosticBundle
-> audit log
```

Recommended first safe command:

```text
Update support contact preference
or
Enable/disable a non-critical feature flag
```

Do not start with invoice, permission, backup, restore, or data repair commands.

The first milestone must include:

- license/enrollment code validation at `/register`
- per-IP rate limiting at `/register`
- a `DiagnosticBundle` model with TTL retention
- TTL/cleanup policy for failed `support_outbox` items
- support ticket retention policy
- cloud audit retention/export policy
- keyword ticket classifier fallback, even if the LLM-backed classifier is added later

## Data Models To Design First

Use names like these unless the existing codebase strongly suggests better names:

- `Store`
- `StoreDevice`
- `StoreConnectorCredential`
- `EnrollmentCode`
- `License`
- `ConsoleAccount`
- `ConsoleSession`
- `ConsoleMfaChallenge`
- `SupportConversation`
- `SupportTicket`
- `SupportSession`
- `SupportSessionScope`
- `SupportOutboxItem`
- `RemoteCommand`
- `RemoteCommandResult`
- `CommandApproval`
- `AuditEvent`
- `AgentAuditExport`
- `DiagnosticBundle`
- `TicketClassification`
- `TicketClassifierProvider`
- `FeatureFlag`
- `VerticalPackage`
- `StorePersonalization`
- `TemplateVersion`
- `RuleVersion`
- `PluginInstallation`
- `AppRelease`

## Definition Of Done

- Customer app can register securely with InvyoX Cloud.
- Registration requires valid license/enrollment policy and is rate-limited.
- Store connector sends heartbeat and safe health data.
- Connector uses an outbound WebSocket push channel or has a documented migration path from temporary polling.
- Support Console can list stores/devices/tickets.
- Console accounts require MFA.
- Console auth uses httpOnly cookies and CSP, not sessionStorage bearer tokens.
- Per-agent audit export exists.
- In-app chat can create structured tickets.
- LLM-backed `TicketClassifier` exists with keyword fallback.
- Support Mode uses one-time scoped approval codes.
- Remote command system exists with signature verification and audit logging.
- `request_diagnostics` command exists and requires `diagnostics` scope.
- `DiagnosticBundle` has redaction, store/ticket/session linkage, and TTL retention.
- Tickets, failed support outbox items, and cloud audit logs have explicit retention/export policies.
- At least one harmless remote command works end-to-end.
- No hidden developer credentials exist in customer apps.
- No customer business data leaves the store without policy or approval.
- Dynamic personalization is modeled separately from source code.
- Feature flags and module toggles move behind sensitive handlers before deeper personalization work.
- Jewellery defaults start moving into `VerticalPackage` instead of shared `storeConfig`.
- Multi-device schema supports backend host, counters, phones, tablets, and owner apps.
- Duplicate protocol definitions have a plan to become a shared workspace package.
- Documentation explains the support architecture and trust model.

## Prompt For The Coding Agent

```text
You are building the InvyoX remote support and dynamic personalization foundation for InVenTO.

Treat InVenTO as a platform-first ERP for Indian businesses, not only a jewellery app. Jewellery is the first vertical package. The owner should feel the software is their own store system, while InvyoX can support them remotely through secure, consent-based tooling.

Use a loop-engineered workflow:

Observe current code.
Model the domain.
Pick the smallest end-to-end slice.
Implement.
Verify with tests.
Review for backdoor/security risks.
Document.
Repeat.

Do not create hidden developer mode or embedded InvyoX credentials in customer apps. Build owner-approved Support Mode with one-time codes, scoped permissions, signed remote commands, audit logs, and rollback where possible.

First milestone:
license/enrollment-gated store registration -> heartbeat -> support ticket -> support console listing -> scoped support session -> request_diagnostics -> one harmless remote command -> audit log.

Keep all daily ERP operations local-first. Use InvyoX Cloud for support, diagnostics, configuration, updates, package delivery, tickets, and product intelligence.

Prefer dynamic layers over custom code:
remote config, templates, rules, feature flags, vertical packages, signed plugins, and signed OTA updates.

Definition of done:
the first end-to-end support loop works, has tests, has audit logs, has enrollment/rate-limit gates, has diagnostics with TTL retention, has security boundaries, and is documented well enough for the next coding agent to continue.
```
