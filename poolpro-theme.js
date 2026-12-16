// poolpro-theme.js — site theme colors (the left and right colors of the PoolPro gradient).
// Loaded in the <head> of every page so the saved colors apply before the page is drawn.
// Supervisors choose the colors in Settings > Site Appearance (saved to settings/siteTheme).
// To keep Firestore reads low, each browser tab checks settings/siteTheme once per session and
// otherwise uses the copy saved on this device. When the colors change they fade in (0.8s).
(function () {
  if (window.poolproTheme) return;

  const DEFAULT_THEME = { start: '#69140e', end: '#202834' };
  const CACHE_KEY = 'poolproSiteTheme';
  const SESSION_KEY = 'poolproSiteThemeChecked';
  const FADE_MS = 800;
  const root = document.documentElement;
  const scriptSrc = document.currentScript ? document.currentScript.src : '';

  function normalizeHex(value) {
    const v = String(value || '').trim().toLowerCase();
    if (/^#[0-9a-f]{6}$/.test(v)) return v;
    if (/^#[0-9a-f]{3}$/.test(v)) return '#' + v.slice(1).split('').map((c) => c + c).join('');
    return '';
  }

  function normalizeTheme(theme) {
    return {
      start: normalizeHex(theme && theme.start) || DEFAULT_THEME.start,
      end: normalizeHex(theme && theme.end) || DEFAULT_THEME.end,
    };
  }

  function readCache() {
    try {
      const raw = localStorage.getItem(CACHE_KEY);
      return raw ? normalizeTheme(JSON.parse(raw)) : null;
    } catch (err) {
      return null;
    }
  }

  function writeCache(theme) {
    try { localStorage.setItem(CACHE_KEY, JSON.stringify(normalizeTheme(theme))); } catch (err) { /* private mode */ }
  }

  // Registered color properties can animate, so the gradient everywhere fades to the new colors
  let canFade = false;
  try {
    if (window.CSS && CSS.registerProperty) {
      CSS.registerProperty({ name: '--poolpro-accent-start', syntax: '<color>', inherits: true, initialValue: DEFAULT_THEME.start });
      CSS.registerProperty({ name: '--poolpro-accent-end', syntax: '<color>', inherits: true, initialValue: DEFAULT_THEME.end });
      canFade = true;
    }
  } catch (err) {
    canFade = false;
  }

  const style = document.createElement('style');
  style.id = 'poolproThemeStyles';
  style.textContent = `html.pp-theme-fading { transition: --poolpro-accent-start ${FADE_MS}ms ease, --poolpro-accent-end ${FADE_MS}ms ease; }`;
  (document.head || root).appendChild(style);

  let current = null;
  let fadeTimer = 0;

  function apply(theme, { fade = false } = {}) {
    const next = normalizeTheme(theme);
    if (current && current.start === next.start && current.end === next.end) return next;
    clearTimeout(fadeTimer);
    if (fade && canFade && current) {
      root.classList.add('pp-theme-fading');
      void root.offsetWidth;
      fadeTimer = setTimeout(() => root.classList.remove('pp-theme-fading'), FADE_MS + 50);
    }
    root.style.setProperty('--poolpro-accent-start', next.start);
    root.style.setProperty('--poolpro-accent-end', next.end);
    root.style.setProperty('--poolpro-accent-gradient', 'linear-gradient(135deg, var(--poolpro-accent-start), var(--poolpro-accent-end))');
    current = next;
    window.dispatchEvent(new CustomEvent('poolpro-theme-change', { detail: { ...next } }));
    return next;
  }

  // Saved on this device: apply right away, no fade
  apply(readCache() || DEFAULT_THEME);

  // Another tab saved new colors: fade them in here too
  window.addEventListener('storage', (event) => {
    if (event.key !== CACHE_KEY || !event.newValue) return;
    try { apply(JSON.parse(event.newValue), { fade: true }); } catch (err) { /* ignore */ }
  });

  // Once per session, check the site-wide colors in Firestore (settings documents are public to read)
  async function checkSaved() {
    try {
      if (sessionStorage.getItem(SESSION_KEY) === 'true') return;
    } catch (err) { /* ignore */ }
    try {
      const firebaseUrl = scriptSrc ? new URL('firebase.js', scriptSrc).href : '/firebase.js';
      const { db, doc, getDoc } = await import(firebaseUrl);
      const snap = await getDoc(doc(db, 'settings', 'siteTheme'));
      const saved = snap.exists() ? normalizeTheme(snap.data()) : { ...DEFAULT_THEME };
      writeCache(saved);
      apply(saved, { fade: true });
      try { sessionStorage.setItem(SESSION_KEY, 'true'); } catch (err) { /* ignore */ }
    } catch (err) {
      console.warn('[PoolPro] Could not check the site theme colors:', err);
    }
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', checkSaved);
  else checkSaved();

  window.poolproTheme = {
    DEFAULT_THEME: { ...DEFAULT_THEME },
    get: () => ({ ...(current || DEFAULT_THEME) }),
    normalize: normalizeTheme,
    normalizeHex,
    // After a save: remember on this device and fade the new colors in everywhere on this page
    applySaved(theme) {
      const next = normalizeTheme(theme);
      writeCache(next);
      try { sessionStorage.setItem(SESSION_KEY, 'true'); } catch (err) { /* ignore */ }
      return apply(next, { fade: true });
    },
  };
})();
