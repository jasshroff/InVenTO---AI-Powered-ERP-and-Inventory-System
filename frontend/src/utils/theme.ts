/** Apply the owner's colour theme and density (Settings → Appearance) to the whole app. */
export const applyTheme = (appearance?: { palette?: string; compact?: boolean }) => {
  const root = document.documentElement;
  root.dataset.palette = appearance?.palette || 'gold';
  root.toggleAttribute('data-compact', Boolean(appearance?.compact));
};
