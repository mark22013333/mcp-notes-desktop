export const SIDEBAR = { min: 180, max: 520, initial: 280, step: 16, mainMin: 520 };

// 上限隨視窗寬度收窄，主區至少保留 mainMin；視窗比 min + mainMin 還窄時側欄停在 min。
const maxFor = viewport => Math.max(SIDEBAR.min, Math.min(SIDEBAR.max, viewport - SIDEBAR.mainMin));

export const clampWidth = (n, viewport = Infinity) => (Number.isFinite(n) ? Math.min(maxFor(viewport), Math.max(SIDEBAR.min, Math.round(n))) : SIDEBAR.initial);

export const storedWidth = raw => (raw === null || raw === undefined || String(raw).trim() === '' ? SIDEBAR.initial : clampWidth(Number(raw)));

const KEYS = {
  ArrowLeft: (w, big) => w - SIDEBAR.step * (big ? 4 : 1),
  ArrowRight: (w, big) => w + SIDEBAR.step * (big ? 4 : 1),
  Home: () => SIDEBAR.min,
  End: () => SIDEBAR.max
};

export const keyWidth = (width, key, big = false, viewport = Infinity) => (Object.hasOwn(KEYS, key) ? clampWidth(KEYS[key](width, big), viewport) : null);
