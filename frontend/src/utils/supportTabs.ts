/**
 * Support page tabs. The `?tab=` query value is untrusted (links, bookmarks, typing): anything that is
 * not a known tab, or an owner-only tab for a manager, falls back to the chat tab.
 */
export const SUPPORT_TABS = ['chat', 'session', 'history', 'preferences', 'licence'] as const;
export type SupportTab = (typeof SUPPORT_TABS)[number];
export const OWNER_ONLY_TABS: readonly SupportTab[] = ['session', 'history', 'preferences', 'licence'];

export const resolveSupportTab = (wanted: string | null | undefined, isOwner: boolean): SupportTab => {
  const t = String(wanted ?? '').trim().toLowerCase();
  if (!(SUPPORT_TABS as readonly string[]).includes(t)) return 'chat';
  if (!isOwner && OWNER_ONLY_TABS.includes(t as SupportTab)) return 'chat';
  return t as SupportTab;
};

/** The `tab` query value for a tab; the default tab keeps the URL clean (/support). */
export const tabParam = (tab: SupportTab): string | null => (tab === 'chat' ? null : tab);

/** True when the URL should be rewritten to match the tab actually shown. */
export const needsUrlFix = (wanted: string | null, shown: SupportTab) => (wanted ?? null) !== tabParam(shown);
