/**
 * Automatic Mobile / Desktop Device Adaptation
 * Sets document.documentElement.dataset.device = "mobile" | "desktop"
 * so mobile users get a native app-style bottom tab bar & touch-optimized cards,
 * while desktop users get the full widescreen dashboard layout.
 */

export function detectDeviceKind() {
  const w = window.innerWidth || document.documentElement.clientWidth || 1280;
  const uaMobile = /Android|iPhone|iPod|Mobile|MicroMessenger|Windows Phone/i.test(navigator.userAgent || '');
  const coarsePointer = window.matchMedia && window.matchMedia('(pointer: coarse)').matches;
  if (w <= 768 || (uaMobile && w <= 960) || (coarsePointer && w <= 820)) {
    return 'mobile';
  }
  return 'desktop';
}

export function applyDeviceLayout() {
  const kind = detectDeviceKind();
  document.documentElement.dataset.device = kind;
  return kind;
}

export function initDeviceAdaptation(onChange = null) {
  let current = applyDeviceLayout();
  const handle = () => {
    const next = applyDeviceLayout();
    if (next !== current) {
      current = next;
      if (typeof onChange === 'function') onChange(next);
    }
  };
  window.addEventListener('resize', handle, { passive: true });
  window.addEventListener('orientationchange', handle, { passive: true });
  return current;
}
