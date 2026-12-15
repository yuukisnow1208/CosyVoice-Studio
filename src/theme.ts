export type ThemeMode = 'light' | 'dark';

interface RGB { r: number; g: number; b: number }

const LIGHT = { bg: '#FFFFFF', pane: '#F6F6F6', sel: '#17191D' };
const DARK = { bg: '#0E1013', pane: '#23272C' };

function clamp(n: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, n));
}

function parseHex(hex: string): RGB {
  const raw = hex.replace(/^#/, '');
  return {
    r: parseInt(raw.slice(0, 2), 16),
    g: parseInt(raw.slice(2, 4), 16),
    b: parseInt(raw.slice(4, 6), 16),
  };
}

function rgbToHex({ r, g, b }: RGB): string {
  const to = (n: number) => clamp(Math.round(n), 0, 255).toString(16).padStart(2, '0');
  return `#${to(r)}${to(g)}${to(b)}`.toUpperCase();
}

function mixHex(a: string, b: string, t: number): string {
  const ra = parseHex(a);
  const rb = parseHex(b);
  const k = clamp(t, 0, 1);
  return rgbToHex({
    r: ra.r + (rb.r - ra.r) * k,
    g: ra.g + (rb.g - ra.g) * k,
    b: ra.b + (rb.b - ra.b) * k,
  });
}

function channelLum(v: number): number {
  const s = v / 255;
  return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

function luminance(color: string): number {
  const { r, g, b } = parseHex(color);
  return 0.2126 * channelLum(r) + 0.7152 * channelLum(g) + 0.0722 * channelLum(b);
}

function contrastRatio(a: string, b: string): number {
  const la = luminance(a);
  const lb = luminance(b);
  const hi = Math.max(la, lb);
  const lo = Math.min(la, lb);
  return (hi + 0.05) / (lo + 0.05);
}

function pickContrast(background: string, candidates: string[]): string {
  let best = candidates[0];
  let bestRatio = -1;
  for (const c of candidates) {
    const ratio = contrastRatio(background, c);
    if (ratio > bestRatio) {
      bestRatio = ratio;
      best = c;
    }
  }
  return best;
}

function deeper(pane: string, amount: number): string {
  const down = mixHex(pane, '#000000', amount);
  if (contrastRatio(pane, down) >= 1.05) return down;
  const up = mixHex(pane, '#FFFFFF', Math.min(0.35, amount * 1.5));
  return contrastRatio(pane, up) >= contrastRatio(pane, down) ? up : down;
}

/** Builds the full CSS custom-property set for one mode. Light uses the fixed
 *  palette (white canvas, #F6F6F6 panes, #17191D selection with light text);
 *  dark keeps its original palette. Click steps, text, outlines and accent
 *  containers are derived from the pane so contrast stays consistent. */
export function themeStyle(mode: ThemeMode): Record<string, string> {
  const darkSurface = mode === 'dark';
  const { bg, pane } = darkSurface ? DARK : LIGHT;
  const step = darkSurface
    ? { click: 0.16, hover: 0.26, active: 0.36 }
    : { click: 0.055, hover: 0.10, active: 0.16 };
  const click = deeper(pane, step.click);
  const clickHover = deeper(pane, step.hover);
  const clickActive = deeper(pane, step.active);
  const paneSoft = mixHex(pane, click, 0.55);
  // Controls that sit directly on the page/titlebar canvas step away from the
  // background instead of the pane. On near-black dark canvases a darker step
  // is invisible, so those lift slightly towards white instead.
  const clickBg = darkSurface ? mixHex(bg, '#FFFFFF', 0.09) : deeper(bg, step.click);
  const clickBgHover = darkSurface ? mixHex(bg, '#FFFFFF', 0.16) : deeper(bg, step.hover);
  const clickBgActive = darkSurface ? mixHex(bg, '#FFFFFF', 0.23) : deeper(bg, step.active);

  const darkText = '#17191D';
  const lightText = '#F4F6F8';
  const fg = darkSurface ? lightText : darkText;
  const fgDim = mixHex(fg, pane, 0.30);
  const outline = mixHex(fg, pane, 0.56);
  const outlineVariant = mixHex(fg, pane, 0.84);

  const primary = darkSurface ? '#FFB68F' : '#C2410C';
  const onPrimary = pickContrast(primary, ['#FFFFFF', '#2A1408']);
  const primaryContainer = darkSurface ? '#8A3A0E' : mixHex(primary, pane, 0.85);
  const onPrimaryContainer = pickContrast(primaryContainer, ['#3A1A08', '#FFE4D4']);
  const sel = darkSurface ? mixHex('#FFFFFF', pane, 0.10) : LIGHT.sel;
  const onSel = pickContrast(sel, [darkText, lightText]);
  const tertiary = darkSurface ? '#A8C7FA' : '#1967D2';
  const onTertiary = pickContrast(tertiary, ['#FFFFFF', '#06203F']);
  const tertiaryContainer = darkSurface ? '#0B3D91' : mixHex(tertiary, pane, 0.86);
  const onTertiaryContainer = pickContrast(tertiaryContainer, ['#0B3D91', '#E3EEFF']);

  const semantic = darkSurface
    ? {
      error: '#FFB4AB', onError: '#5A0B08', errorContainer: '#8C1D18', onErrorContainer: '#FFDAD6',
      success: '#7ADB95', successContainer: '#14532A', onSuccessContainer: '#C6F3D2',
      warning: '#FFD08A', warningContainer: '#5C3A00', onWarningContainer: '#FFEBC7',
      info: '#A8C7FA', infoContainer: '#17427A', onInfoContainer: '#D3E3FD',
    }
    : {
      error: '#C5221F', onError: '#FFFFFF', errorContainer: '#FCE8E6', onErrorContainer: '#8C1D18',
      success: '#14712F', successContainer: '#D7F0DE', onSuccessContainer: '#0B2E16',
      warning: '#8A5300', warningContainer: '#FFEBC7', onWarningContainer: '#2C1A00',
      info: '#1967D2', infoContainer: '#E8F0FE', onInfoContainer: '#0B3D91',
    };

  const inverseSurface = fg;
  const inverseOnSurface = darkSurface ? darkText : lightText;
  const inversePrimary = darkSurface ? '#C2410C' : '#FFB68F';

  return {
    '--c-bg': bg,
    '--c-pane': pane,
    '--c-pane-soft': paneSoft,
    '--c-click': click,
    '--c-click-hover': clickHover,
    '--c-click-active': clickActive,
    '--c-click-bg': clickBg,
    '--c-click-bg-hover': clickBgHover,
    '--c-click-bg-active': clickBgActive,
    '--c-line': outlineVariant,
    '--c-sel': sel,
    '--c-on-sel': onSel,

    '--md-primary': primary,
    '--md-on-primary': onPrimary,
    '--md-primary-container': primaryContainer,
    '--md-on-primary-container': onPrimaryContainer,
    '--md-secondary': darkSurface ? '#C4C7CB' : '#6F625A',
    '--md-on-secondary': pickContrast(darkSurface ? '#C4C7CB' : '#6F625A', ['#FFFFFF', '#1F2124']),
    '--md-secondary-container': primaryContainer,
    '--md-on-secondary-container': onPrimaryContainer,
    '--md-tertiary': tertiary,
    '--md-on-tertiary': onTertiary,
    '--md-tertiary-container': tertiaryContainer,
    '--md-on-tertiary-container': onTertiaryContainer,
    '--md-error': semantic.error,
    '--md-on-error': semantic.onError,
    '--md-error-container': semantic.errorContainer,
    '--md-on-error-container': semantic.onErrorContainer,

    '--md-surface': bg,
    '--md-on-surface': fg,
    '--md-on-surface-variant': fgDim,
    '--md-surface-container-lowest': pane,
    '--md-surface-container-low': paneSoft,
    '--md-surface-container': pane,
    '--md-surface-container-high': click,
    '--md-surface-container-highest': clickHover,
    '--md-surface-dim': mixHex(pane, '#000000', darkSurface ? 0.22 : 0.12),
    '--md-surface-bright': mixHex(pane, '#FFFFFF', 0.32),
    '--md-surface-variant': paneSoft,

    '--md-outline': outline,
    '--md-outline-variant': outlineVariant,
    '--md-sel-row': sel,
    '--md-on-sel': onSel,
    '--md-inverse-surface': inverseSurface,
    '--md-inverse-on-surface': inverseOnSurface,
    '--md-inverse-primary': inversePrimary,

    '--md-success': semantic.success,
    '--md-success-container': semantic.successContainer,
    '--md-on-success-container': semantic.onSuccessContainer,
    '--md-warning': semantic.warning,
    '--md-warning-container': semantic.warningContainer,
    '--md-on-warning-container': semantic.onWarningContainer,
    '--md-info': semantic.info,
    '--md-info-container': semantic.infoContainer,
    '--md-on-info-container': semantic.onInfoContainer,

    '--state-hover': 'color-mix(in srgb, var(--md-on-surface) 9%, transparent)',
    '--state-press': 'color-mix(in srgb, var(--md-on-surface) 13%, transparent)',
  };
}
