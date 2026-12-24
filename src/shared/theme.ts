// Inside Claudestrator the page is told the dashboard's theme: its kind and the values of its tokens (`bg-app`,
// `text-primary`…). githor's own tokens are made from them here, so its look follows the editor's theme.

export interface Theme {
  scheme: 'dark' | 'light';
  vars: Record<string, string>;
}

/** githor's token, by the dashboard's token it takes its value from. */
const SAME: Readonly<Record<string, string>> = {
  '--gh-bg': 'bg-app',
  '--gh-surface': 'bg-surface',
  '--gh-surface-2': 'bg-raised',
  '--gh-row-hover': 'bg-hover',
  '--gh-row-open': 'bg-selected',
  '--gh-border': 'border-default',
  '--gh-border-strong': 'border-strong',
  '--gh-text': 'text-primary',
  '--gh-text-2': 'text-secondary',
  '--gh-text-3': 'text-tertiary',
  '--gh-link': 'text-link',
  '--gh-btn': 'button-secondary-bg',
  '--gh-btn-text': 'button-secondary-fg',
  '--gh-btn-hover': 'button-secondary-hover',
  '--gh-menu': 'menu-bg',
  '--gh-you': 'you',
  '--gh-on-you': 'you-on',
  '--gh-run': 'hue-run',
  '--gh-accent': 'accent-default',
  '--gh-focus': 'border-focus',
  '--gh-on-accent': 'text-on-accent',
  '--gh-ok': 'hue-ok',
  '--gh-warn': 'hue-warn',
  '--gh-danger': 'hue-err',
};

/** A tint of a colour over the background: the -bg of a status. */
const TINTS: Readonly<Record<string, string>> = {
  '--gh-you-bg': 'you',
  '--gh-run-bg': 'hue-run',
  '--gh-ok-bg': 'hue-ok',
  '--gh-warn-bg': 'hue-warn',
  '--gh-danger-bg': 'hue-err',
};

/** A colour as CSS may take it from another page: a hex, rgb(a)/hsl(a), or a colour name; nothing that loads or runs. */
const COLOUR = /^(#[0-9a-f]{3,8}|(rgb|rgba|hsl|hsla)\([\d\s.,%/+-]+\)|[a-z]{3,30})$/i;

/** The theme a `claudestrator:theme` message gives, or null for any other message. */
export function themeOf(data: unknown): Theme | null {
  if (data === null || typeof data !== 'object') return null;
  const { type, kind, tokens } = data as { type?: unknown; kind?: unknown; tokens?: unknown };
  if (type !== 'claudestrator:theme' || tokens === null || typeof tokens !== 'object') return null;
  const t = tokens as Record<string, unknown>;
  const colour = (name: string): string | null => {
    const v = t[name];
    return typeof v === 'string' && COLOUR.test(v.trim()) ? v.trim() : null;
  };
  const vars: Record<string, string> = {};
  for (const [gh, cs] of Object.entries(SAME)) {
    const v = colour(cs);
    if (v) vars[gh] = v;
  }
  const bg = colour('bg-app');
  for (const [gh, cs] of Object.entries(TINTS)) {
    const v = colour(cs);
    if (v && bg) vars[gh] = `color-mix(in srgb, ${v} 13%, ${bg})`;
  }
  // A Claudestrator from before these tokens: made of the ones it has.
  const secondary = colour('text-secondary');
  if (secondary && bg) vars['--gh-text-3'] ??= `color-mix(in srgb, ${secondary} 80%, ${bg})`;
  if (vars['--gh-warn']) vars['--gh-you'] ??= vars['--gh-warn'];
  if (bg) vars['--gh-on-you'] ??= bg;
  if (vars['--gh-you'] && bg) vars['--gh-you-bg'] ??= `color-mix(in srgb, ${vars['--gh-you']} 13%, ${bg})`;
  // High contrast tells a card by its edge, not by its ground.
  const edge = colour('border-strong');
  if (kind === 'high-contrast' && edge) vars['--gh-card-edge'] = edge;
  if (kind === 'light') vars['--gh-shadow'] = '0 12px 40px rgb(50 40 70 / 18%)';
  return { scheme: kind === 'light' ? 'light' : 'dark', vars };
}
