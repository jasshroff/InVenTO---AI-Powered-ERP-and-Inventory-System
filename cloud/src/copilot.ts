/**
 * Support copilot: assists agents, never acts. Everything here is computed from stored knowledge-base
 * articles, ticket fields and diagnostic reports, and every suggested reply cites the articles it came
 * from. Nothing is sent to the owner or run on a store without an agent doing it.
 */

const STOP = new Set(('a an and are as at be but by can do does for from has have how i if in is it its me my no not of on or our please so ' +
  'that the their them there this to us was we what when where which who why will with you your yes hi hello thanks thank sir madam ji').split(' '));

export const tokens = (text: string) => String(text || '').toLowerCase().replace(/[^a-z0-9ऀ-ॿ ]+/g, ' ').split(/\s+/)
  .filter(w => w.length > 2 && !STOP.has(w));

export const jaccard = (a: string[], b: string[]) => {
  const x = new Set(a); const y = new Set(b);
  if (!x.size || !y.size) return 0;
  let inter = 0;
  for (const w of x) if (y.has(w)) inter++;
  return inter / (x.size + y.size - inter);
};

/** Rank published articles for a ticket by word overlap, boosted for matching module/category. */
export const rankArticles = (ticket: any, articles: any[], limit = 3) => {
  const text = [ticket.subject, ...(ticket.messages || []).filter((m: any) => m.author?.kind === 'owner').map((m: any) => m.body)].join(' ');
  const want = new Set(tokens(text));
  return articles.map(a => {
    const words = tokens(`${a.title} ${a.title} ${(a.tags || []).join(' ')} ${a.body}`);
    let score = 0;
    for (const w of new Set(words)) if (want.has(w)) score += 1;
    if (a.module && a.module === ticket.module) score += 2;
    if ((a.categories || []).includes(ticket.category)) score += 2;
    return { article: a, score };
  }).filter(x => x.score >= 2).sort((p, q) => q.score - p.score).slice(0, limit);
};

const firstParagraph = (body: string) => String(body || '').split(/\n\s*\n/)[0].replace(/^#+\s*/, '').trim().slice(0, 600);

/** Draft replies built from the best-matching owner-facing articles, each with its citation. */
export const suggestReplies = (ticket: any, ranked: { article: any; score: number }[]) => {
  const owner = (ticket.messages || []).find((m: any) => m.author?.kind === 'owner')?.author?.name || '';
  return ranked.filter(r => r.article.audience !== 'internal').map(({ article, score }) => ({
    body: `${owner ? `Hello ${owner},\n\n` : ''}${firstParagraph(article.body)}\n\nIf that does not solve it, reply here and we will help further.`,
    citations: [{ article_id: article.article_id, title: article.title, audience: article.audience }],
    confidence: Math.min(0.95, 0.3 + score * 0.08),
  }));
};

/** An extractive summary: what was asked, what happened since, where it stands. */
export const summarize = (ticket: any) => {
  const msgs = ticket.messages || [];
  const ownerMsgs = msgs.filter((m: any) => m.author?.kind === 'owner');
  const agentMsgs = msgs.filter((m: any) => m.author?.kind === 'agent');
  const last = msgs[msgs.length - 1];
  const clip = (s: string, n = 220) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
  return {
    asked: clip(ownerMsgs[0]?.body || ticket.subject || ''),
    latest_owner_message: ownerMsgs.length > 1 ? clip(ownerMsgs[ownerMsgs.length - 1].body) : null,
    owner_messages: ownerMsgs.length,
    agent_replies: agentMsgs.length,
    waiting_on: last?.author?.kind === 'owner' ? 'InvyoX' : ticket.status === 'waiting_on_owner' ? 'owner' : 'InvyoX',
    text: `${ticket.business_name || 'The owner'} reported: "${clip(ownerMsgs[0]?.body || ticket.subject || '', 160)}". ` +
      `${agentMsgs.length ? `${agentMsgs.length} agent repl${agentMsgs.length === 1 ? 'y' : 'ies'} so far.` : 'No human reply yet.'} ` +
      `Status ${String(ticket.status).replace(/_/g, ' ')}, ${ticket.severity} severity, ${ticket.module} module.`,
  };
};

/** Plain-language reading of a diagnostic report's most useful facts. */
export const explainDiagnostic = (bundle: any) => {
  const d = bundle?.data || {};
  const out: string[] = [];
  if (d.database?.state && d.database.state !== 'connected') out.push(`Database is ${d.database.state} — the app cannot save or load data.`);
  if (d.database?.ping_ms > 500) out.push(`Database is slow (${d.database.ping_ms} ms ping).`);
  if (d.connector?.queued > 0) out.push(`${d.connector.queued} message(s) are waiting to reach InvyoX — the store may be offline.`);
  if (d.connector?.failed_deliveries?.length) out.push(`${d.connector.failed_deliveries.length} delivery failure(s) to InvyoX recently.`);
  if (Array.isArray(d.recent_errors) && d.recent_errors.length) out.push(`${d.recent_errors.length} recent error(s); latest: "${String(d.recent_errors[d.recent_errors.length - 1]?.message || '').slice(0, 140)}".`);
  if (Array.isArray(d.failed_commands) && d.failed_commands.length) out.push(`${d.failed_commands.length} support command(s) failed or were refused recently.`);
  if (d.app?.memory_mb > 1500) out.push(`High memory use (${d.app.memory_mb} MB).`);
  if (d.print_profile?.invoice?.paper) out.push(`Invoices print on ${d.print_profile.invoice.paper} with the "${d.print_profile.invoice.template}" template.`);
  if (bundle?.kind && bundle.kind !== 'diagnostics.request' && d.summary) out.push(String(d.summary).slice(0, 300));
  return out.length ? out : ['Nothing unusual in this report.'];
};

/** What an agent should probably do next, with why. Ordered by urgency. */
export const nextBestActions = (t: any, ctx: { hasDiagnostics: boolean; hasInsight: boolean; hasIssue: boolean; slaState: string; commands: string[] }) => {
  const actions: { action: string; why: string; kind: string }[] = [];
  if (t.sla_state === 'breached' || ctx.slaState === 'breached') actions.push({ kind: 'reply', action: 'Reply to the owner now', why: 'The SLA is breached.' });
  else if (!t.first_response_at) actions.push({ kind: 'reply', action: 'Send a first human reply', why: 'Only the AI acknowledgement has gone out so far.' });
  if (!t.assignee) actions.push({ kind: 'assign', action: 'Assign the ticket', why: 'Unassigned tickets can be missed.' });
  if (t.category === 'bug' && !ctx.hasDiagnostics) actions.push({ kind: 'diagnostics', action: 'Ask the owner to start a support session and request a diagnostic report', why: 'A bug report needs version, health and recent errors.' });
  if (t.category === 'hardware') actions.push({ kind: 'printer_test', action: 'Run the printer check (printer.test) in a support session', why: 'It reports the print setup and connected devices without printing anything.' });
  if (t.module === 'accounting' || /wrong (total|amount|tax|gst)|mismatch|balance/i.test(t.subject)) actions.push({ kind: 'reconciliation', action: 'Run reconciliation.check in a support session', why: 'It counts bills, payments and vouchers that do not add up.' });
  if (t.category === 'backup_recovery') actions.push({ kind: 'backup_verify', action: 'Run backup.verify in a support session', why: 'Confirms the store has recent, readable backups before anything else.' });
  if (['feature_request', 'vertical_package', 'upgrade_opportunity'].includes(t.category) && !ctx.hasInsight) actions.push({ kind: 'insight', action: 'Link this ticket to a product insight', why: 'Repeated asks become roadmap evidence.' });
  if (t.category === 'bug' && t.reopen_count > 0 && !ctx.hasIssue) actions.push({ kind: 'engineering', action: 'Open an engineering issue', why: 'The ticket was reopened — the fix did not hold.' });
  if (t.category === 'upgrade_opportunity') actions.push({ kind: 'crm', action: 'Create a follow-up task or deal for the account', why: 'The owner asked about plans or more counters.' });
  return actions;
};
