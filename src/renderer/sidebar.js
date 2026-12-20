export const SIDEBAR = { min: 180, max: 520, initial: 280, step: 16 };

export const clampWidth = n => (Number.isFinite(n) ? Math.min(SIDEBAR.max, Math.max(SIDEBAR.min, Math.round(n))) : SIDEBAR.initial);

export const storedWidth = raw => (raw === null || raw === undefined || String(raw).trim() === '' ? SIDEBAR.initial : clampWidth(Number(raw)));

const KEYS = {
  ArrowLeft: (w, big) => w - SIDEBAR.step * (big ? 4 : 1),
  ArrowRight: (w, big) => w + SIDEBAR.step * (big ? 4 : 1),
  Home: () => SIDEBAR.min,
  End: () => SIDEBAR.max
};

export const keyWidth = (width, key, big = false) => (Object.hasOwn(KEYS, key) ? clampWidth(KEYS[key](width, big)) : null);
