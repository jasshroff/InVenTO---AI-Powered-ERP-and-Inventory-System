import { CloudContext } from '../context';
import { Agent } from '../console-kit';
import { ApiError } from '../http';

/**
 * Object-level access, applied inside database queries so list, detail, search, export and
 * background jobs all follow the same rule:
 *   - `account.read_all` (support lead, finance, admin): every account
 *   - everyone else: accounts they own or that belong to one of their teams
 * Tickets: `ticket.read_all` sees all; others see tickets assigned to them, to their teams, or unassigned
 * (the shared queue). A record the caller may not see is reported as not found, never as forbidden.
 */

export const accountScope = (a: Agent): Record<string, any> =>
  (a.perms.has('account.read_all') ? {} : { $or: [{ account_owner_id: a.id }, ...(a.teams.length ? [{ team_id: { $in: a.teams } }] : [])] });

/** Account ids the caller may see, or null for "all". Bounded; scoped roles own far fewer accounts. */
export const accessibleAccountIds = async (ctx: CloudContext, a: Agent): Promise<string[] | null> => {
  if (a.perms.has('account.read_all')) return null;
  const rows = await ctx.m.CrmAccount.find(accountScope(a)).select('account_id').limit(5000).lean();
  return rows.map((r: any) => r.account_id);
};

/** Filter for records that hang off an account (contacts, onboarding, renewals, activities…). */
export const viaAccount = async (ctx: CloudContext, a: Agent, extra: Record<string, any>[] = []) => {
  const ids = await accessibleAccountIds(ctx, a);
  if (ids === null) return {};
  return { $or: [{ account_id: { $in: ids } }, ...extra] };
};

export const loadAccount = async (ctx: CloudContext, a: Agent, account_id: string) => {
  const acc = await ctx.m.CrmAccount.findOne({ account_id: String(account_id), ...accountScope(a) });
  if (!acc) throw new ApiError(404, 'not_found', 'Account not found.');
  return acc;
};

export const canSeeAccount = async (ctx: CloudContext, a: Agent, account_id: string) =>
  Boolean(account_id) && Boolean(await ctx.m.CrmAccount.exists({ account_id, ...accountScope(a) }));

export const ticketScope = (a: Agent): Record<string, any> =>
  (a.perms.has('ticket.read_all') ? {} : { $or: [{ 'assignee.id': a.id }, ...(a.teams.length ? [{ team: { $in: a.teams } }] : []), { assignee: null }] });

/** Contact details are masked for roles without `contact.read_sensitive` (e.g. support agents). */
export const maskEmail = (e: string) => {
  if (!e) return '';
  const [user, domain] = e.split('@');
  return `${user.slice(0, 1)}***@${domain || ''}`;
};
export const maskPhone = (p: string) => {
  const digits = String(p || '').replace(/\D/g, '');
  return digits ? `******${digits.slice(-4)}` : '';
};

export const contactView = (c: any, a: Agent) => {
  const full = a.perms.has('contact.read_sensitive');
  return {
    contact_id: c.contact_id, account_id: c.account_id, name: c.name, title: c.title,
    email: full ? c.email : maskEmail(c.email), phone: full ? c.phone : maskPhone(c.phone), masked: !full,
    preferred_channel: c.preferred_channel, verified: c.verified, is_primary: c.is_primary, provenance: c.provenance,
    archived: c.archived, version: c.version, created_at: c.createdAt, updated_at: c.updatedAt,
  };
};

/** Commercial fields are visible to roles that work with money. */
export const canSeeCommercial = (a: Agent) => a.perms.has('deal.read') || a.perms.has('renewal.read');
