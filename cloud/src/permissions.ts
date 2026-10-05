/**
 * Console roles → granular permissions. Every console operation declares the permission it needs
 * (src/openapi.ts); the router denies anything undeclared. Object-level rules (which accounts,
 * tickets, tasks an agent may see) are applied on top in the database queries.
 *
 * Remote support (joining an owner's session, issuing commands, reading diagnostics) is its own
 * permission family: no CRM role gets it by having access to an account.
 */

export const ROLES = [
  'support_agent', 'support_lead', 'sales', 'customer_success', 'finance', 'developer', 'admin', 'owner_admin', 'integration_service',
] as const;
export type Role = (typeof ROLES)[number];

/** Roles stored by older builds. */
export const LEGACY_ROLES: Record<string, Role> = { agent: 'support_agent' };
export const normalizeRole = (r: string): Role => (LEGACY_ROLES[r] || (ROLES as readonly string[]).includes(r) ? (LEGACY_ROLES[r] || r) as Role : 'support_agent');

export const ROLE_LABELS: Record<Role, string> = {
  support_agent: 'Support agent', support_lead: 'Support lead', sales: 'Sales', customer_success: 'Customer success',
  finance: 'Finance', developer: 'Developer', admin: 'Admin', owner_admin: 'Owner admin', integration_service: 'Integration service',
};

export const PERMISSIONS = [
  // stores & licensing
  'store.read', 'store.manage', 'enrollment.manage',
  // support inbox
  'ticket.read', 'ticket.read_all', 'ticket.reply', 'ticket.update', 'ticket.assign', 'ticket.note', 'ticket.attach',
  'macro.read', 'macro.manage', 'team.manage', 'sla.manage',
  // remote support (separate family)
  'session.redeem', 'command.issue', 'command.read', 'diagnostics.read',
  // add-ons
  'plugin.read', 'plugin.manage',
  // audit & staff
  'audit.read', 'audit.export', 'agent.read', 'agent.manage', 'approval.decide', 'ops.read',
  // CRM
  'account.read', 'account.read_all', 'account.create', 'account.update', 'account.archive', 'account.link_store',
  'activity.read', 'activity.create',
  'contact.read', 'contact.read_sensitive', 'contact.create', 'contact.update', 'contact.preferences',
  'lead.read', 'lead.create', 'lead.update', 'lead.convert',
  'deal.read', 'deal.create', 'deal.update', 'deal.transition', 'pipeline.manage',
  'task.read', 'task.create', 'task.update',
  'onboarding.read', 'onboarding.create', 'onboarding.update',
  'renewal.read', 'renewal.create', 'renewal.update',
  'report.read', 'crm.export', 'crm.events',
  'integration.read', 'integration.manage',
  // product, engineering, releases, knowledge
  'insight.read', 'insight.manage', 'engineering.read', 'engineering.manage',
  'release.read', 'release.manage', 'kb.read', 'kb.manage',
] as const;
export type Permission = (typeof PERMISSIONS)[number];

const SUPPORT_AGENT: Permission[] = [
  'store.read', 'ticket.read', 'ticket.reply', 'ticket.update', 'ticket.assign', 'ticket.note', 'ticket.attach', 'macro.read',
  'session.redeem', 'command.issue', 'command.read', 'diagnostics.read', 'plugin.read', 'audit.read', 'ops.read',
  'account.read', 'activity.read', 'activity.create', 'contact.read', 'task.read', 'task.create', 'task.update', 'onboarding.read',
  'insight.read', 'insight.manage', 'engineering.read', 'engineering.manage', 'release.read', 'kb.read', 'report.read',
];

const ROLE_PERMISSIONS: Record<Role, readonly Permission[]> = {
  support_agent: SUPPORT_AGENT,
  support_lead: [...SUPPORT_AGENT, 'ticket.read_all', 'account.read_all', 'macro.manage', 'team.manage', 'sla.manage', 'audit.export', 'agent.read', 'kb.manage', 'contact.read_sensitive'],
  sales: [
    'account.read', 'account.create', 'account.update', 'activity.read', 'activity.create',
    'contact.read', 'contact.read_sensitive', 'contact.create', 'contact.update', 'contact.preferences',
    'lead.read', 'lead.create', 'lead.update', 'lead.convert', 'deal.read', 'deal.create', 'deal.update', 'deal.transition',
    'task.read', 'task.create', 'task.update', 'renewal.read', 'report.read', 'kb.read',
  ],
  customer_success: [
    'store.read', 'ticket.read', 'ticket.note', 'account.read', 'account.update', 'account.link_store', 'activity.read', 'activity.create',
    'contact.read', 'contact.read_sensitive', 'contact.create', 'contact.update', 'contact.preferences',
    'lead.read', 'deal.read', 'task.read', 'task.create', 'task.update', 'onboarding.read', 'onboarding.create', 'onboarding.update',
    'renewal.read', 'renewal.create', 'renewal.update', 'report.read', 'insight.read', 'release.read', 'kb.read',
  ],
  finance: [
    'account.read', 'account.read_all', 'activity.read', 'contact.read', 'deal.read', 'renewal.read', 'renewal.create', 'renewal.update',
    'report.read', 'crm.export',
  ],
  developer: [
    'store.read', 'ticket.read', 'ticket.read_all', 'ticket.note', 'session.redeem', 'command.issue', 'command.read', 'diagnostics.read',
    'plugin.read', 'plugin.manage', 'audit.read', 'ops.read', 'insight.read', 'insight.manage', 'engineering.read', 'engineering.manage',
    'release.read', 'release.manage', 'kb.read', 'kb.manage', 'report.read',
  ],
  admin: PERMISSIONS,
  owner_admin: PERMISSIONS,
  // Machine identity for one provider integration: no interactive staff powers, no remote support
  integration_service: ['account.read', 'account.read_all', 'contact.read', 'deal.read', 'activity.create'],
};

export const permissionsFor = (role: string): Set<Permission> => new Set(ROLE_PERMISSIONS[normalizeRole(role)]);

/** Roles that only an owner admin, or two admins together, may grant. */
export const PRIVILEGED_ROLES: Role[] = ['admin', 'owner_admin'];

/** A short, human description of what each role can do, for the agents screen. */
export const roleMatrix = () => ROLES.map(role => ({ role, label: ROLE_LABELS[role], permissions: [...ROLE_PERMISSIONS[role]] }));
