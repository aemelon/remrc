/**
 * Theme Controller: Light / Dark / Follow System (亮色 / 暗色 / 跟随系统)
 */

const THEME_KEY = 'remrc_theme_pref_v1';
const mql = window.matchMedia('(prefers-color-scheme: dark)');

export function getThemePref() {
  const saved = localStorage.getItem(THEME_KEY);
  return ['light', 'dark', 'system'].includes(saved) ? saved : 'system';
}

export function resolveEffectiveTheme(pref = getThemePref()) {
  if (pref === 'light' || pref === 'dark') return pref;
  return mql.matches ? 'dark' : 'light';
}

export function applyTheme(pref = getThemePref()) {
  const effective = resolveEffectiveTheme(pref);
  document.documentElement.dataset.theme = effective;
  document.documentElement.dataset.themePref = pref;
  document.querySelectorAll('.theme-seg-btn[data-theme-set]').forEach(btn => {
    const active = btn.dataset.themeSet === pref;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-pressed', active ? 'true' : 'false');
  });
}

export function initThemeSwitcher() {
  applyTheme(getThemePref());

  document.querySelectorAll('.theme-seg-btn[data-theme-set]').forEach(btn => {
    btn.addEventListener('click', () => {
      const next = btn.dataset.themeSet;
      localStorage.setItem(THEME_KEY, next);
      applyTheme(next);
    });
  });

  const onSystemChange = () => {
    if (getThemePref() === 'system') applyTheme('system');
  };
  if (mql.addEventListener) mql.addEventListener('change', onSystemChange);
  else if (mql.addListener) mql.addListener(onSystemChange);
}
