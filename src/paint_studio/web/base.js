// =====================================================================
// Paint Studio — small app-shell helpers
// =====================================================================

// Sliders: paint the track up to the thumb in the slider's accent color
function updateSliderProgress(slider) {
  if (!slider) return;
  const min = parseFloat(slider.min !== '' ? slider.min : 0);
  const max = parseFloat(slider.max !== '' ? slider.max : 100);
  const val = parseFloat(slider.value !== '' ? slider.value : min);
  const range = max - min;
  const ratio = range > 0 ? Math.min(1, Math.max(0, (val - min) / range)) : 0;
  const m = (slider.className || '').match(/accent-\[#([0-9a-fA-F]{6})\]/);
  const accent = m ? '#' + m[1] : '#8b5cf6';
  const fillPos = ratio <= 0 ? '0%' : ratio >= 1 ? '100%' : `calc(8px + ${ratio} * (100% - 16px))`;
  slider.style.setProperty('--slider-fill-pos', fillPos);
  slider.style.setProperty('--slider-accent', accent);
}

// Keep the fill in sync when code sets .value on a slider
try {
  const desc = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
  if (desc && desc.set) {
    Object.defineProperty(HTMLInputElement.prototype, 'value', {
      set(v) { desc.set.call(this, v); if (this.type === 'range') updateSliderProgress(this); },
      get() { return desc.get.call(this); },
    });
  }
} catch (e) { /* ignore */ }

document.addEventListener('input', (e) => { if (e.target && e.target.type === 'range') updateSliderProgress(e.target); });
document.addEventListener('change', (e) => { if (e.target && e.target.type === 'range') updateSliderProgress(e.target); });
document.addEventListener('DOMContentLoaded', () => {
  document.querySelectorAll('input[type="range"]').forEach(updateSliderProgress);
  // Sliders created later (tool settings bar) get their fill as soon as they appear
  new MutationObserver((list) => {
    for (const rec of list) for (const n of rec.addedNodes) {
      if (n.nodeType !== 1) continue;
      if (n.matches && n.matches('input[type="range"]')) updateSliderProgress(n);
      if (n.querySelectorAll) n.querySelectorAll('input[type="range"]').forEach(updateSliderProgress);
    }
  }).observe(document.body, { childList: true, subtree: true });
});

// Files dropped outside the canvas must never make the window navigate away
window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('drop', (e) => e.preventDefault());

// ---------------------------------------------------------------------
// Fullscreen: Alt+Enter (or F11) switches it on / off from anywhere
// ---------------------------------------------------------------------
window.psFullscreen = {
  api() { return window.pywebview && window.pywebview.api ? window.pywebview.api : null; },
  async get() {
    const api = this.api();
    if (!api || !api.get_app_settings) return false;
    try { const r = await api.get_app_settings(); return !!(r && r.fullscreen); } catch (e) { return false; }
  },
  async set(on) {
    const api = this.api();
    if (!api || !api.set_fullscreen) return null;
    try { const r = await api.set_fullscreen(!!on); this.changed(r); return r && !r.error ? !!r.fullscreen : null; } catch (e) { return null; }
  },
  async toggle() {
    const api = this.api();
    if (!api || !api.toggle_fullscreen) return null;
    try { const r = await api.toggle_fullscreen(); this.changed(r); return r && !r.error ? !!r.fullscreen : null; } catch (e) { return null; }
  },
  changed(r) {
    if (r && !r.error) {
      this.mark(!!r.fullscreen);
      window.dispatchEvent(new CustomEvent('ps-fullscreen', { detail: { fullscreen: !!r.fullscreen } }));
    }
  },
  mark(on) { document.documentElement.classList.toggle('ps-fullscreen', !!on); },
};

// Close the whole app (used by the close buttons shown in fullscreen)
window.psCloseApp = () => {
  const api = window.pywebview && window.pywebview.api;
  if (api && api.close_app) api.close_app(); else window.close();
};
window.addEventListener('pywebviewready', () => { window.psFullscreen.get().then((on) => window.psFullscreen.mark(on)); });
if (window.pywebview && window.pywebview.api) window.psFullscreen.get().then((on) => window.psFullscreen.mark(on));

window.addEventListener('keydown', (e) => {
  const altEnter = e.key === 'Enter' && e.altKey && !e.ctrlKey && !e.shiftKey && !e.metaKey;
  const f11 = e.key === 'F11' && !e.altKey && !e.ctrlKey && !e.shiftKey && !e.metaKey;
  if (!altEnter && !f11) return;
  e.preventDefault();
  e.stopImmediatePropagation(); // don't let Enter also finish a crop / transform
  if (!e.repeat) window.psFullscreen.toggle();
}, true);
