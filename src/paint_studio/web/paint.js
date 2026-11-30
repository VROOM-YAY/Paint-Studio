// =====================================================================
// PAINT STUDIO — easy drawing & image editor (standalone desktop app)
// Everything runs in the app window. The few things that need Python
// (fonts, background remover, saving files) go through the native bridge
// (window.pywebview.api) — there is no web server and nothing online.
// =====================================================================
(function () {
  'use strict';
  if (window.__psLoaded) return;
  window.__psLoaded = true;

  // ------------------------------------------------------------------
  // Small helpers
  // ------------------------------------------------------------------
  const $ = (id) => document.getElementById(id);
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const MB = 1024 * 1024;
  function mkCanvas(w, h) { const c = document.createElement('canvas'); c.width = Math.max(1, Math.round(w)); c.height = Math.max(1, Math.round(h)); return c; }
  function h(tag, props, ...kids) {
    const el = document.createElement(tag);
    if (props) {
      for (const [k, v] of Object.entries(props)) {
        if (v == null || v === false) continue;
        if (k === 'class') el.className = v;
        else if (k === 'style') el.style.cssText = v;
        else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
        else if (k === 'html') el.innerHTML = v;
        else if (k in el && !k.includes('-')) { try { el[k] = v; } catch (e) { el.setAttribute(k, v); } }
        else el.setAttribute(k, v === true ? '' : v);
      }
    }
    for (const kid of kids.flat()) {
      if (kid == null || kid === false) continue;
      el.appendChild(typeof kid === 'string' || typeof kid === 'number' ? document.createTextNode(String(kid)) : kid);
    }
    return el;
  }
  const icon = (name) => h('i', { class: (name.includes('fa-regular') ? '' : 'fa-solid ') + name });
  function syncSlider(inp) { try { if (typeof updateSliderProgress === 'function') updateSliderProgress(inp); } catch (e) { /* ignore */ } }

  function hexToRgb(hex) {
    let s = String(hex || '#000000').replace('#', '');
    if (s.length === 3) s = s.split('').map((c) => c + c).join('');
    const n = parseInt(s, 16) || 0;
    return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
  }
  function rgbToHex(r, g, b) { return '#' + [r, g, b].map((v) => clamp(Math.round(v), 0, 255).toString(16).padStart(2, '0')).join(''); }
  function normHex(s) {
    s = String(s || '').trim().toLowerCase();
    if (!s.startsWith('#')) s = '#' + s;
    if (/^#[0-9a-f]{3}$/.test(s)) return '#' + s.slice(1).split('').map((c) => c + c).join('');
    return /^#[0-9a-f]{6}$/.test(s) ? s : null;
  }
  function hsvToRgb(hh, s, v) {
    const f = (n) => { const k = (n + hh / 60) % 6; return v - v * s * Math.max(0, Math.min(k, 4 - k, 1)); };
    return { r: f(5) * 255, g: f(3) * 255, b: f(1) * 255 };
  }
  function rgbToHsv(r, g, b) {
    r /= 255; g /= 255; b /= 255;
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
    let hh = 0;
    if (d) {
      if (mx === r) hh = ((g - b) / d) % 6; else if (mx === g) hh = (b - r) / d + 2; else hh = (r - g) / d + 4;
      hh *= 60; if (hh < 0) hh += 360;
    }
    return { h: hh, s: mx ? d / mx : 0, v: mx };
  }
  function isLite() { return false; }

  // Native bridge to the Python side of the app (resolves to null if it never shows up)
  let bridgeP = null;
  function bridge() {
    if (!bridgeP) {
      bridgeP = new Promise((resolve) => {
        const ready = () => (window.pywebview && window.pywebview.api ? window.pywebview.api : null);
        if (ready()) { resolve(ready()); return; }
        const t = setTimeout(() => resolve(ready()), 15000);
        window.addEventListener('pywebviewready', () => { clearTimeout(t); resolve(ready()); }, { once: true });
      });
    }
    return bridgeP;
  }
  function base64ToBytes(b64) { const s = atob(b64); const out = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i); return out; }
  function blobToBase64(blob) { return blobToDataUrl(blob).then((u) => String(u).split(',')[1] || ''); }
  function loadImageFromFile(file) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('Could not read that image')); };
      img.src = url;
    });
  }
  function loadImageFromSrc(src) {
    return new Promise((resolve, reject) => { const img = new Image(); img.onload = () => resolve(img); img.onerror = () => reject(new Error('Bad image data')); img.src = src; });
  }
  function blobToDataUrl(blob) { return new Promise((res, rej) => { const fr = new FileReader(); fr.onload = () => res(fr.result); fr.onerror = () => rej(fr.error); fr.readAsDataURL(blob); }); }
  function canvasToBlob(c) { return new Promise((res) => c.toBlob((b) => res(b), 'image/png')); }

  // ------------------------------------------------------------------
  // Font library (free thumbnail fonts, PC fonts and your own font files)
  // ------------------------------------------------------------------
  const FONTS = {
    BUILTIN: ['Arial Black', 'Impact', 'Arial', 'Segoe UI', 'Verdana', 'Trebuchet MS', 'Comic Sans MS', 'Georgia', 'Times New Roman', 'Courier New'],
    data: null, faces: new Map(), loaded: new Set(), failed: new Set(), pending: new Map(), lastError: '', justDownloaded: null, listP: null,
    load() {
      if (!this.listP) {
        this.listP = bridge().then((api) => (api ? api.fonts_list() : null)).catch(() => null)
          .then((d) => { if (d && !d.error && Array.isArray(d.catalog)) this.data = d; return this.data; });
      }
      return this.listP;
    },
    reload() { this.listP = null; return this.load(); },
    _find(list, fam) { return list ? list.find((f) => f.family.toLowerCase() === String(fam).toLowerCase()) : null; },
    installed(fam) { return this.data ? this._find(this.data.installed, fam) : null; },
    needsDownload(fam) { return !!(this.data && this._find(this.data.catalog, fam) && !this.installed(fam)); },
    isReady(fam) { return this.loaded.has(fam) || this.failed.has(fam) || !(this.installed(fam) || this.needsDownload(fam)); },
    async face(f) {
      // Font files are handed over by the app (no URLs), and only when a font is first used
      if (this.faces.has(f.family)) return this.faces.get(f.family);
      const api = await bridge(); if (!api) return null;
      const res = await api.font_data(f.file);
      if (!res || !res.data) return null;
      const face = new FontFace(f.family, base64ToBytes(res.data).buffer);
      document.fonts.add(face); this.faces.set(f.family, face); return face;
    },
    async ensure(fam) {
      if (!fam || this.loaded.has(fam)) return true;
      if (this.pending.has(fam)) return this.pending.get(fam);
      const job = (async () => {
        await this.load();
        if (this.needsDownload(fam)) {
          try {
            const api = await bridge();
            const j = api ? await api.fonts_download(fam) : { error: 'Font download needs the Paint Studio app' };
            if (!j || j.error) { this.lastError = (j && j.error) || 'Font download failed'; this.failed.add(fam); return false; }
            this.justDownloaded = fam; await this.reload(); this.fillAll();
          } catch (e) { this.lastError = 'Font download failed'; this.failed.add(fam); return false; }
        }
        const inst = this.installed(fam);
        try {
          const face = inst ? await this.face(inst) : null;
          if (face) await face.load(); else await document.fonts.load(`32px "${fam}"`);
          this.loaded.add(fam); this.failed.delete(fam); return true;
        } catch (e) { this.lastError = `Couldn't load “${fam}”`; this.failed.add(fam); return false; }
      })();
      this.pending.set(fam, job);
      const ok = await job; this.pending.delete(fam); return ok;
    },
    async upload(file) {
      try {
        const api = await bridge();
        if (!api) { this.lastError = 'Adding fonts needs the Paint Studio app'; return null; }
        const j = await api.fonts_upload(file.name || 'font.ttf', await blobToBase64(file));
        if (!j || j.error) { this.lastError = (j && j.error) || 'Could not add that font'; return null; }
        await this.reload(); this.failed.delete(j.family); this.loaded.delete(j.family);
        await this.ensure(j.family); return j.family;
      } catch (e) { this.lastError = 'Could not add that font'; return null; }
    },
    fill(sel) {
      const cur = sel.value, d = this.data;
      sel.innerHTML = '';
      const group = (label, items) => {
        if (!items.length) return;
        const g = document.createElement('optgroup'); g.label = label;
        for (const [v, t] of items) { const o = document.createElement('option'); o.value = v; o.textContent = t; g.appendChild(o); }
        sel.appendChild(g);
      };
      if (d) {
        group('Free thumbnail fonts', d.catalog.map((c) => [c.family, `${c.family} — ${c.style}${c.installed ? '' : '  ⬇'}`]));
        group('Basic', this.BUILTIN.map((f) => [f, f]));
        group('My fonts', d.installed.filter((f) => f.source === 'user').map((f) => [f.family, f.family]));
        const skip = new Set([...this.BUILTIN, ...d.catalog.map((c) => c.family), ...d.installed.map((f) => f.family)].map((x) => x.toLowerCase()));
        group('All fonts on this PC', d.system.filter((f) => !skip.has(f.toLowerCase())).map((f) => [f, f]));
      } else group('Basic', this.BUILTIN.map((f) => [f, f]));
      this.ensureOption(sel, cur);
      sel.value = cur || this.BUILTIN[0];
    },
    ensureOption(sel, fam) {
      if (!fam || [...sel.options].some((o) => o.value === fam)) return;
      const o = document.createElement('option'); o.value = fam; o.textContent = fam; sel.insertBefore(o, sel.firstChild);
    },
    fillAll() { document.querySelectorAll('select[data-ps-fonts]').forEach((s) => this.fill(s)); },
  };

  // ------------------------------------------------------------------
  // Constants & state
  // ------------------------------------------------------------------
  const PRESETS = {
    pencil: { label: 'Pencil', icon: 'fa-pencil', hardness: 1, flow: 1, spacing: 0.12, taper: false, alpha: 1, tip: 'Pencil|Hard, crisp lines. Good for sketching and pixel-sharp edges.' },
    pen: { label: 'Pen', icon: 'fa-pen-nib', hardness: 0.9, flow: 1, spacing: 0.08, taper: true, alpha: 1, tip: 'Pen|Smooth ink with thin ends. Best for clean line art.' },
    marker: { label: 'Marker', icon: 'fa-marker', hardness: 0.85, flow: 1, spacing: 0.08, taper: false, alpha: 0.55, tip: 'Marker|See-through color that gets darker where strokes overlap.' },
    airbrush: { label: 'Airbrush', icon: 'fa-spray-can', hardness: 0, flow: 0.07, spacing: 0.08, taper: false, alpha: 1, tip: 'Airbrush|Very soft spray. Build up color slowly for glows and shading.' },
    soft: { label: 'Soft Shade', icon: 'fa-cloud', hardness: 0.35, flow: 0.25, spacing: 0.1, taper: true, alpha: 1, tip: 'Soft Shade|Soft-edged brush for blending and shadows.' },
    crayon: { label: 'Crayon', icon: 'fa-brush', hardness: 0.85, flow: 0.9, spacing: 0.14, taper: true, alpha: 1, texture: true, tip: 'Crayon|Grainy, textured strokes like a crayon or pencil on paper (Krita / ibisPaint style).' },
    spray: { label: 'Spray', icon: 'fa-spray-can-sparkles', hardness: 1, flow: 1, spacing: 0.3, taper: false, alpha: 1, scatter: true, tip: 'Spray|Sprays lots of tiny dots, like a spray-paint can. Good for sparkles, dirt and texture.' },
    pixel: { label: 'Pixel', icon: 'fa-border-all', hardness: 1, flow: 1, spacing: 0.25, taper: false, alpha: 1, square: true, pixel: true, tip: 'Pixel|Square, perfectly sharp pixels with no blur — for pixel art. Zoom in and use size 1–4.' },
  };
  const PALETTE = ['#000000', '#3f3f46', '#9ca3af', '#ffffff', '#7f1d1d', '#ef4444', '#f97316', '#f59e0b', '#facc15', '#fde68a',
    '#84cc16', '#22c55e', '#0d9488', '#06b6d4', '#3b82f6', '#1e3a8a', '#6366f1', '#8b5cf6', '#ec4899', '#a16207'];
  const DOC_PRESETS = {
    thumbnail: { w: 1920, h: 1080, bg: '#ffffff', name: 'Thumbnail', kind: 'thumbnail' },
    icon: { w: 512, h: 512, bg: '#ffffff', name: 'Game Icon', kind: 'icon' },
    decal: { w: 1024, h: 1024, bg: 'transparent', name: 'Decal', kind: 'decal' },
  };
  const ZOOM_STEPS = [0.05, 0.08, 0.1, 0.15, 0.2, 0.25, 0.33, 0.5, 0.67, 0.75, 1, 1.25, 1.5, 2, 3, 4, 6, 8, 12, 16, 24, 32];
  const GAP_PX = [0, 3, 6, 10];

  const S = {
    doc: null,
    tool: 'brush',
    brush: { preset: 'pen', size: 10, opacity: 100, smoothing: 55, taper: true, pressure: true },
    // Brush Studio (Procreate / Krita brush engine settings). 0 = off.
    // Slides & animation: playback loop and onion skin (see the ghosts of the slides before / after)
    anim: { loop: true, onion: false, before: 1, after: 1, onionOpacity: 35, onionTint: true, onionSkipBg: true },
    brushFx: { sizeJit: 0, opJit: 0, scatter: 0, hueJit: 0, wet: 0, spacing: 0, blend: 'source-over', prOpacity: false, quickShape: true },
    smudge: { size: 40, strength: 60 },
    liquify: { mode: 'push', size: 120, strength: 50 },
    blurBrush: { mode: 'blur', size: 50, strength: 60 },
    eraser: { size: 30, opacity: 100, soft: false, smoothing: 30 },
    // Fill tool: "fill" pours color, "erase" removes the clicked color (like Photoshop's Magic Eraser).
    // Each mode keeps its own settings so switching back and forth never messes them up.
    fill: {
      mode: 'fill', how: 'click',
      fill: { tolerance: 25, gap: 1, sample: 'all', contiguous: true, grow: 1 },
      erase: { tolerance: 25, gap: 0, sample: 'layer', contiguous: true, grow: 0, smooth: true },
    },
    shape: { kind: 'rect', style: 'outline', width: 8, sides: 6, outlineColor: '#000000' },
    gradient: { type: 'linear', to: 'color', opacity: 100, place: 'behind' },
    clone: { size: 40, opacity: 100, soft: true, aligned: true, sample: 'layer', src: null, off: null },
    dodge: { mode: 'lighten', size: 60, strength: 35 },
    wand: { tolerance: 32, contiguous: true, sample: 'layer' },
    crop: { ratio: 'free' },
    selMode: 'lasso',
    selOp: 'new',
    smartGuides: true,
    guides: [],
    symmetry: 'off',
    symCount: 6,
    color: '#1f2937',
    color2: '#ffffff',
    myColors: [],
    grid: { on: false, size: 32, pixel: true },
    shapeRecent: ['rect', 'ellipse', 'triangle', 'star5', 'heart', 'arrowRight'],
    recent: [],
    view: { zoom: 1, panX: 0, panY: 0, rot: 0 },
    viewMirror: false,
    tilePreview: false,
    iconOverlay: false,
    sel: null,
    clip: null,
    dirty: false,
    autosaveDirty: false,
    spaceDown: false,
    altDown: false,
    needFit: false,
    selWarned: false,
    rotStep: 15,       // Move: the top dot turns in steps of this many degrees (0 = free)
    rotSharp: false,   // Move: turn without blending pixels (pixel art)
    // Ruler for Draw & Eraser (like FlipaClip): strokes follow a line, circle, box or triangle
    ruler: { on: false, type: 'line', cx: 0, cy: 0, w: 0, h: 0, rot: 0, doc: null },
  };
  let E = {};               // cached elements
  let inited = false;
  let layerSeq = 1;

  // ------------------------------------------------------------------
  // Work canvases (allocated lazily, freed when the tool is not in use)
  // ------------------------------------------------------------------
  const W = {};
  function work(name, opts) {
    const d = S.doc;
    let c = W[name];
    if (!c || c.width !== d.w || c.height !== d.h) {
      c = mkCanvas(d.w, d.h);
      c._ctx = c.getContext('2d', opts || undefined);
      W[name] = c;
      if (name === 'buf') R.bufSaved = false;
    }
    return c;
  }
  const wctx = (name, opts) => work(name, opts)._ctx;
  function freeWork() {
    for (const k of Object.keys(W)) { try { W[k].width = 1; W[k].height = 1; } catch (e) { /* ignore */ } delete W[k]; }
    R.bufSaved = false; R.cacheValid = false; R.compDirty = true;
  }

  // ------------------------------------------------------------------
  // Layers
  // ------------------------------------------------------------------
  function makeLayer(name, w, hgt) {
    const c = mkCanvas(w, hgt);
    return { id: 'L' + (layerSeq++), name, canvas: c, ctx: c.getContext('2d'), visible: true, opacity: 1, blend: 'source-over', locked: false, alphaLock: false, reference: false, clip: false, text: null, textBounds: null, thumbDirty: true, version: 0,
      parent: null, mask: null, maskCtx: null, maskOn: true };
  }
  // ---- Folders (layer groups, like Photoshop / Procreate / Krita). They live in the same flat list as the
  // layers: a folder sits directly ABOVE everything inside it, and every layer knows its folder by id (parent).
  function makeGroup(name) {
    return { id: 'L' + (layerSeq++), name, isGroup: true, canvas: null, ctx: null, visible: true, opacity: 1, blend: 'pass-through', locked: false, alphaLock: false, reference: false, clip: false,
      text: null, textBounds: null, thumbDirty: true, version: 0, parent: null, collapsed: false, mask: null, maskCtx: null, maskOn: true };
  }
  const layerById = (id, ls) => (id ? (ls || S.doc.layers).find((L) => L.id === id) || null : null);
  function isInside(L, gid, ls) { let p = L.parent, n = 0; while (p && n++ < 64) { if (p === gid) return true; const g = layerById(p, ls); p = g ? g.parent : null; } return false; }
  function depthOf(L, ls) { let n = 0, p = L.parent; while (p && n < 64) { n++; const g = layerById(p, ls); p = g ? g.parent : null; } return n; }
  function ancestorHidden(L, key, ls) { let p = L.parent, n = 0; while (p && n++ < 64) { const g = layerById(p, ls); if (!g) return false; if (key === 'collapsed' ? g.collapsed : !g.visible) return true; p = g.parent; } return false; }
  // lowest index of a layer's "unit" (a folder + everything inside it)
  function unitLow(i, ls) { ls = ls || S.doc.layers; const L = ls[i]; if (!L || !L.isGroup) return i; let lo = i; while (lo - 1 >= 0 && isInside(ls[lo - 1], L.id, ls)) lo--; return lo; }
  // the layer / folder right below this one inside the same folder (-1 if none)
  function prevSibling(i, ls) {
    ls = ls || S.doc.layers; const L = ls[i]; if (!L) return -1;
    for (let j = unitLow(i, ls) - 1; j >= 0; j--) { if ((ls[j].parent || null) === (L.parent || null)) return j; if (L.parent && !isInside(ls[j], L.parent, ls)) return -1; }
    return -1;
  }
  function nextSibling(i, ls) {
    ls = ls || S.doc.layers; const L = ls[i]; if (!L) return -1;
    for (let j = i + 1; j < ls.length; j++) { if ((ls[j].parent || null) === (L.parent || null)) return j; if (L.parent && ls[j].id === L.parent) return -1; }
    return -1;
  }
  const hasStructure = (ls) => (ls || S.doc.layers).some((L) => L.isGroup || L.parent || L.mask);
  const pixelLayers = (ls) => (ls || S.doc.layers).filter((L) => !L.isGroup);
  // ---- Layer masks (non-destructive, like Photoshop / Krita / Procreate): a gray picture next to the layer.
  // White shows the layer, black hides it, gray is see-through. Painting on the mask goes through this
  // stand-in "layer", so every tool (brush, fill, gradient, blur, adjustments…) works on masks too.
  function maskProxy(L) {
    if (L._mp) return L._mp;
    const P = { isMask: true, owner: L, id: L.id + '~mask', alphaLock: false, reference: false, clip: false, text: null, textBounds: null, opacity: 1, blend: 'source-over', parent: null, maskOn: true };
    Object.defineProperties(P, {
      canvas: { get: () => L.mask }, ctx: { get: () => L.maskCtx },
      version: { get: () => L.version, set: (v) => { L.version = v; } },
      thumbDirty: { get: () => L.thumbDirty, set: (v) => { L.thumbDirty = v; } },
      visible: { get: () => L.visible }, locked: { get: () => L.locked }, name: { get: () => L.name + ' (mask)' },
    });
    L._mp = P; return P;
  }
  const curLayer = () => (S.doc ? S.doc.layers[S.doc.active] || null : null); // the layer / folder picked in the list
  // what the tools paint on: the picked layer, or its mask while you are editing the mask
  const activeLayer = () => { const L = curLayer(); return L && S.doc.editMask && L.mask ? maskProxy(L) : L; };
  function maxLayers() { const per = S.doc.w * S.doc.h * 4; return clamp(Math.floor(((isLite() ? 220 : 520) * MB) / per), 6, 400); }
  // every layer list in the drawing (one per slide)
  function allLayerLists() { const d = S.doc; if (!d.slides) return [d.layers]; return d.slides.map((sl, i) => (i === d.slideIdx ? d.layers : sl.layers)); }
  // how many full-size pictures the drawing holds (layers + masks, on every slide) — this is what uses memory
  function pictureCount() { let n = 0; for (const ls of allLayerLists()) for (const L of ls) { if (!L.isGroup) n++; if (L.mask) n++; } return n; }
  function canAddLayer(extra) {
    if (pictureCount() + (extra || 1) > maxLayers()) { toast(`Memory limit reached for this canvas size (${maxLayers()} layers, masks and slides in total). Merge or delete something first.`); return false; }
    return true;
  }
  function nextLayerName(prefix) { S.doc.layerCounter = (S.doc.layerCounter || 1) + 1; return `${prefix} ${S.doc.layerCounter}`; }
  function bumpLayer(L) { L.version++; L.thumbDirty = true; invalidate(); scheduleThumbs(); }
  function canEdit(L) {
    if (!L) return false;
    if (L.isGroup) { toast('This is a folder — pick a layer inside it to draw (or click the folder\'s mask to paint on that)'); return false; }
    if (L.locked) { toast('This layer is locked. Unlock it in the Layers list first.'); return false; }
    if (!L.visible) { toast('This layer is hidden. Click its eye icon to show it first.'); return false; }
    return true;
  }
  function rasterizeText(L) {
    if (L && L.text) { L.text = null; L.textBounds = null; renderLayerList(); toast('Text turned into a normal drawing layer'); }
  }

  // ------------------------------------------------------------------
  // Slides (like PowerPoint slides — and animation frames). Each slide has its own layers.
  // S.doc.layers is always the open slide's layer list; the other slides keep theirs.
  // ------------------------------------------------------------------
  let slideSeq = 1;
  const TRANS_DEFAULT = { type: 'none', dur: 500, dir: 'right' };
  function makeSlide(layers, o) {
    o = o || {};
    return { id: 'S' + (slideSeq++), name: o.name || '', layers, active: o.active != null ? o.active : Math.max(0, layers.length - 1), editMask: false,
      duration: clamp(+o.duration || 500, 20, 60000), trans: { ...TRANS_DEFAULT, ...(o.trans || {}) } };
  }
  function ensureSlides() { const d = S.doc; if (d && !d.slides) { d.slides = [makeSlide(d.layers, { active: d.active })]; d.slideIdx = 0; } }
  const curSlide = () => (S.doc && S.doc.slides ? S.doc.slides[S.doc.slideIdx] : null);
  function syncSlide() { const sl = curSlide(); if (sl) { sl.layers = S.doc.layers; sl.active = S.doc.active; sl.editMask = !!S.doc.editMask; } }
  // open slide i (no undo step, no tidy-up — callers do that)
  function switchSlideRaw(i) {
    const d = S.doc; syncSlide();
    d.slideIdx = clamp(i, 0, d.slides.length - 1); const sl = d.slides[d.slideIdx];
    d.layers = sl.layers; d.active = clamp(sl.active, 0, Math.max(0, sl.layers.length - 1)); d.editMask = !!sl.editMask;
    R.cacheValid = false; R.compDirty = true; BC.clear(); PV.canvas = null; PV.layer = null; PV.mode = null;
  }

  // ------------------------------------------------------------------
  // History (undo / redo)
  // ------------------------------------------------------------------
  // Unlimited undo: nothing is ever dropped. To keep memory in check, older steps that
  // hold pixels are packed into compressed PNG blobs in the background and unpacked on demand.
  const H = { undo: [], redo: [], bytes: 0, busy: false, packing: false, gen: 0 };
  const HOT_STEPS = 12; // most recent steps stay ready-to-use (instant undo)
  function resetHistory() { H.undo = []; H.redo = []; H.bytes = 0; H.busy = false; H.gen++; updateUndoUI(); }
  function pushHistory(e) {
    e.bytes = e.bytes || 2048;
    if (e.slideId === undefined) { const sl = curSlide(); e.slideId = sl ? sl.id : null; } // undo jumps back to the slide it happened on
    H.redo = [];
    H.undo.push(e); H.bytes += e.bytes;
    markDirty(); updateUndoUI();
    scheduleHistoryPack();
  }
  function scheduleHistoryPack() {
    if (H.packing) return;
    const run = () => packOldHistory();
    if (window.requestIdleCallback) requestIdleCallback(run, { timeout: 3000 }); else setTimeout(run, 400);
    H.packing = true;
  }
  async function packOldHistory() {
    const gen = H.gen;
    try {
      for (let i = 0; i < H.undo.length - HOT_STEPS; i++) {
        const e = H.undo[i];
        if (!e || !e.pack || e.packed || e.packingNow) continue;
        e.packingNow = true;
        try { await e.pack(); } catch (err) { console.warn('[Paint] history pack failed', err); }
        e.packingNow = false;
        if (gen !== H.gen) return;
      }
    } finally { H.packing = false; }
  }
  async function readyEntry(e) {
    while (e.packingNow) await new Promise((r) => setTimeout(r, 15));
    if (e.packed && e.unpack) await e.unpack();
  }
  async function undo() {
    if (H.busy) return;
    if (finishInteractions('undo')) return;
    const e = H.undo.pop(); if (!e) { toast('Nothing to undo'); updateUndoUI(); return; }
    goToSlideOf(e);
    H.busy = true;
    try { await readyEntry(e); e.undo(); } catch (err) { console.warn('[Paint] undo failed', err); } finally { H.busy = false; }
    H.redo.push(e); afterHistory(e, 'Undo');
  }
  async function redo() {
    if (H.busy) return;
    finishInteractions('tool');
    const e = H.redo.pop(); if (!e) { toast('Nothing to redo'); updateUndoUI(); return; }
    goToSlideOf(e);
    H.busy = true;
    try { await readyEntry(e); e.redo(); } catch (err) { console.warn('[Paint] redo failed', err); } finally { H.busy = false; }
    H.undo.push(e); afterHistory(e, 'Redo');
  }
  function goToSlideOf(e) {
    const d = S.doc; if (!d || !d.slides || !e.slideId) return;
    const i = d.slides.findIndex((sl) => sl.id === e.slideId);
    if (i >= 0 && i !== d.slideIdx) { switchSlideRaw(i); if (typeof renderSlides === 'function') renderSlides(); buildContext(); }
  }
  async function packCanvas(c) { return c ? await canvasToBlob(c) : null; }
  async function unpackBlob(b, w, hh) {
    if (!b) return null;
    const c = mkCanvas(w, hh), g = c.getContext('2d');
    const bmp = await createImageBitmap(b); g.drawImage(bmp, 0, 0); if (bmp.close) bmp.close();
    return c;
  }
  function afterHistory(e, verb) {
    S.doc.active = clamp(S.doc.active, 0, S.doc.layers.length - 1);
    if (S.doc.slides) { syncSlide(); renderSlides(); }
    S.doc.layers.forEach((L) => { L.thumbDirty = true; });
    R.cacheValid = false; invalidate(); renderLayerList(); syncLayerProps(); updateUndoUI(); markDirty();
    if (PV.canvas) schedulePreview();
    toast(`${verb}: ${e.label}`);
  }
  function snapshotLayer(L) { const g = wctx('pre'); g.clearRect(0, 0, S.doc.w, S.doc.h); g.drawImage(L.canvas, 0, 0); }
  function cropCanvas(src, r) { const c = mkCanvas(r.w, r.h); c.getContext('2d').drawImage(src, r.x, r.y, r.w, r.h, 0, 0, r.w, r.h); return c; }
  function putRect(L, r, c) { L.ctx.clearRect(r.x, r.y, r.w, r.h); L.ctx.drawImage(c, r.x, r.y); bumpLayer(L); }
  function clipRect(r) {
    if (!r) return null;
    const d = S.doc;
    const x0 = Math.max(0, Math.floor(r.x)), y0 = Math.max(0, Math.floor(r.y));
    const x1 = Math.min(d.w, Math.ceil(r.x + r.w)), y1 = Math.min(d.h, Math.ceil(r.y + r.h));
    return x1 > x0 && y1 > y0 ? { x: x0, y: y0, w: x1 - x0, h: y1 - y0 } : null;
  }
  const fullRect = () => ({ x: 0, y: 0, w: S.doc.w, h: S.doc.h });
  // Call AFTER changing the layer; 'pre' must hold the layer as it was before.
  function recordPixelEdit(L, rect, label, textBefore) {
    const r = clipRect(rect); if (!r) return;
    let before = cropCanvas(work('pre'), r);
    const textAfter = L.text;
    let after = null, beforeBlob = null, afterBlob = null;
    pushHistory({
      label, bytes: r.w * r.h * 8,
      undo() { after = cropCanvas(L.canvas, r); afterBlob = null; putRect(L, r, before); L.text = textBefore ? { ...textBefore } : null; if (L.text) renderTextLayer(L, true); },
      redo() { if (after) putRect(L, r, after); L.text = textAfter ? { ...textAfter } : null; if (L.text) renderTextLayer(L, true); },
      async pack() {
        beforeBlob = await packCanvas(before); if (after) afterBlob = await packCanvas(after);
        if (beforeBlob) { before.width = before.height = 1; before = null; }
        if (afterBlob) { after.width = after.height = 1; after = null; }
        this.packed = !!beforeBlob;
      },
      async unpack() {
        if (!before && beforeBlob) before = await unpackBlob(beforeBlob, r.w, r.h);
        if (!after && afterBlob) after = await unpackBlob(afterBlob, r.w, r.h);
        beforeBlob = afterBlob = null; this.packed = false;
      },
    });
  }

  // ------------------------------------------------------------------
  // Selection
  // ------------------------------------------------------------------
  // A selection is a Path2D (used to clip & fill) plus, for pixel-based selections
  // (magic wand, add / subtract, expand), a separate outline path for the marching ants.
  function setSelection(path, bounds, rule, base, outline) {
    S.sel = { path, bounds, rule: rule || 'nonzero', mask: null, base: base || null, outline: outline || null };
    S.selWarned = false;
    selChanged();
  }
  function clearSelection() { if (!S.sel) return; S.sel = null; selChanged(); }
  function selChanged() { requestRender(); if (S.tool === 'select' || S.tool === 'crop') buildContext(); }
  function deselectAnywhere() { finishInteractions('tool'); if (!S.sel) { toast('Nothing is selected'); return; } clearSelection(); toast('Deselected'); }
  function selMask() {
    const s = S.sel; if (!s) return null;
    if (!s.mask || s.mask.width !== S.doc.w || s.mask.height !== S.doc.h) {
      s.mask = mkCanvas(S.doc.w, S.doc.h);
      const g = s.mask.getContext('2d'); g.fillStyle = '#fff'; g.fill(s.path, s.rule);
    }
    return s.mask;
  }
  function selectAll() { const p = new Path2D(); p.rect(0, 0, S.doc.w, S.doc.h); setSelection(p, fullRect()); }
  function invertSelection() {
    if (!S.sel) { selectAll(); return; }
    if (S.sel.base) { const b = S.sel.base; setSelection(b.path, b.bounds, b.rule, null, b.outline); return; }
    const s = S.sel, p = new Path2D(); p.rect(0, 0, S.doc.w, S.doc.h); p.addPath(s.path);
    // inverted = "everything except": one dashed border around the whole canvas, never the old shape too
    const o = new Path2D(); o.rect(0, 0, S.doc.w, S.doc.h);
    setSelection(p, fullRect(), 'evenodd', { path: s.path, bounds: s.bounds, rule: s.rule, outline: s.outline }, o);
  }
  // ---- pixel-based selections (magic wand, add / subtract / intersect, expand / shrink) ----
  function selectionFromMask(m) {
    const d = S.doc, w = d.w, hh = d.h;
    let x0 = w, y0 = hh, x1 = -1, y1 = -1;
    const path = new Path2D(), img = new ImageData(w, hh), id = img.data;
    for (let y = 0; y < hh; y++) {
      const row = y * w; let x = 0;
      while (x < w) {
        if (!m[row + x]) { x++; continue; }
        const s = x; while (x < w && m[row + x]) { id[(row + x) * 4 + 3] = 255; x++; }
        path.rect(s, y, x - s, 1);
        if (s < x0) x0 = s; if (x - 1 > x1) x1 = x - 1; if (y < y0) y0 = y; y1 = y;
      }
    }
    if (x1 < 0) { clearSelection(); toast('Nothing got selected'); return false; }
    // outline = every edge between a selected and an unselected pixel, merged into runs
    // When the whole canvas edge is selected (e.g. "everything except this"), show just ONE dashed
    // border: around the whole canvas (same as Invert), not the cut-out shape as well.
    let edgeAll = true;
    for (let x = 0; x < w && edgeAll; x++) if (!m[x] || !m[(hh - 1) * w + x]) edgeAll = false;
    for (let y = 0; y < hh && edgeAll; y++) if (!m[y * w] || !m[y * w + w - 1]) edgeAll = false;
    if (edgeAll && m.indexOf(0) < 0) edgeAll = false; // everything selected: show the canvas edge
    const o = new Path2D(), at = (x, y) => (x >= 0 && y >= 0 && x < w && y < hh ? m[y * w + x] : 0);
    if (edgeAll) { o.rect(0, 0, w, hh); setSelection(path, { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 }, 'nonzero', null, o); const mc0 = mkCanvas(w, hh); mc0.getContext('2d').putImageData(img, 0, 0); S.sel.mask = mc0; return true; }
    for (let y = y0; y <= y1 + 1; y++) {
      let run = -1;
      for (let x = x0; x <= x1 + 1; x++) {
        const e = x <= x1 && at(x, y) !== at(x, y - 1);
        if (e && run < 0) run = x; else if (!e && run >= 0) { o.moveTo(run, y); o.lineTo(x, y); run = -1; }
      }
    }
    for (let x = x0; x <= x1 + 1; x++) {
      let run = -1;
      for (let y = y0; y <= y1 + 1; y++) {
        const e = y <= y1 && at(x, y) !== at(x - 1, y);
        if (e && run < 0) run = y; else if (!e && run >= 0) { o.moveTo(x, run); o.lineTo(x, y); run = -1; }
      }
    }
    setSelection(path, { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 }, 'nonzero', null, o);
    const mc = mkCanvas(w, hh); mc.getContext('2d').putImageData(img, 0, 0); S.sel.mask = mc;
    return true;
  }
  function maskArray(c) {
    const d = S.doc, a = c.getContext('2d').getImageData(0, 0, d.w, d.h).data, m = new Uint8Array(d.w * d.h);
    for (let j = 0, k = 3; j < m.length; j++, k += 4) m[j] = a[k] >= 128 ? 1 : 0;
    return m;
  }
  function pieceFromPath(path, rule) { const c = mkCanvas(S.doc.w, S.doc.h), g = c.getContext('2d'); g.fillStyle = '#fff'; g.fill(path, rule || 'nonzero'); return c; }
  // op: 'new' | 'add' | 'sub' | 'inter'
  function applySelPiece(piece, op) {
    if (!S.sel) { if (op === 'sub' || op === 'inter') { toast('There is no selection to take away from yet'); return; } op = 'new'; }
    const d = S.doc, c = mkCanvas(d.w, d.h), g = c.getContext('2d');
    if (op !== 'new') { g.drawImage(selMask(), 0, 0); g.globalCompositeOperation = op === 'add' ? 'source-over' : op === 'sub' ? 'destination-out' : 'destination-in'; }
    g.drawImage(piece, 0, 0);
    selectionFromMask(maskArray(c));
  }
  function sampleCanvas(L, mode) {
    if (mode === 'layer') return L.canvas;
    const g = wctx('sample', { willReadFrequently: true }); g.clearRect(0, 0, S.doc.w, S.doc.h);
    drawStack(g, { skipRef: true });
    return W.sample;
  }
  function wandSelect(p, op) {
    const L = activeLayer(), d = S.doc, w = d.w, hh = d.h, x = Math.floor(p.x), y = Math.floor(p.y);
    if (!L || x < 0 || y < 0 || x >= w || y >= hh) return;
    const data = sampleCanvas(L, S.wand.sample).getContext('2d').getImageData(0, 0, w, hh).data;
    const i0 = (y * w + x) * 4, sr = data[i0], sg = data[i0 + 1], sb = data[i0 + 2], sa = data[i0 + 3];
    const tol = Math.round(S.wand.tolerance * 2.55), n = w * hh, pass = new Uint8Array(n);
    for (let j = 0, k = 0; j < n; j++, k += 4) {
      const a = data[k + 3]; let diff;
      if (sa < 8 && a < 8) diff = 0;
      else if (sa < 8 || a < 8) diff = Math.abs(a - sa);
      else diff = Math.max(Math.abs(data[k] - sr), Math.abs(data[k + 1] - sg), Math.abs(data[k + 2] - sb), Math.abs(a - sa));
      pass[j] = diff <= tol ? 1 : 0;
    }
    const region = S.wand.contiguous ? flood(pass, w, hh, x, y) : pass;
    const img = new ImageData(w, hh); for (let j = 0; j < n; j++) if (region[j]) img.data[j * 4 + 3] = 255;
    const piece = mkCanvas(w, hh); piece.getContext('2d').putImageData(img, 0, 0);
    applySelPiece(piece, op);
  }
  function growSelection(px) {
    if (!S.sel) { toast('Select something first'); return; }
    finishInteractions('tool');
    const d = S.doc, r = Math.round(Math.abs(px)); if (!r) return;
    let m = maskArray(selMask());
    if (px > 0) m = dilate(m, d.w, d.h, r);
    else { const inv = new Uint8Array(m.length); for (let j = 0; j < m.length; j++) inv[j] = m[j] ? 0 : 1; const g = dilate(inv, d.w, d.h, r); for (let j = 0; j < m.length; j++) m[j] = g[j] ? 0 : 1; }
    if (selectionFromMask(m)) toast(px > 0 ? `Selection grown by ${r} px` : `Selection shrunk by ${r} px`);
  }
  function fillSelection(color) {
    const L = activeLayer(); if (!canEdit(L)) return;
    finishInteractions('tool'); beforeEdit();
    const tb = L.text; snapshotLayer(L); rasterizeText(L);
    const g = bufBegin(); g.fillStyle = color; g.fillRect(0, 0, S.doc.w, S.doc.h);
    LIVE.tone = false; commitBuffer(L, 1, false);
    recordPixelEdit(L, S.sel ? S.sel.bounds : fullRect(), 'Fill', tb); addRecent(color);
  }
  function strokeSelection(width, color) {
    const L = activeLayer(); if (!S.sel) { toast('Select something first'); return; }
    if (!canEdit(L)) return;
    finishInteractions('tool'); beforeEdit();
    const tb = L.text; snapshotLayer(L); rasterizeText(L);
    const g = L.ctx; g.save(); g.globalCompositeOperation = L.alphaLock ? 'source-atop' : 'source-over';
    g.lineWidth = width; g.lineJoin = 'round'; g.lineCap = 'round'; g.strokeStyle = color; g.stroke(S.sel.outline || S.sel.path); g.restore();
    bumpLayer(L);
    const b = S.sel.bounds, m = width + 2;
    recordPixelEdit(L, { x: b.x - m, y: b.y - m, w: b.w + m * 2, h: b.h + m * 2 }, 'Stroke', tb); addRecent(color);
  }
  function openSelModify(kind) {
    if (!S.sel) { toast('Select something first'); return; }
    const inp = h('input', { type: 'number', min: 1, max: 500, value: kind === 'stroke' ? Math.max(2, Math.min(40, S.shape.width)) : 10, style: 'width:120px;' });
    const run = (fn) => { const v = clamp(Math.round(+inp.value || 0), 1, 500); closeModal(); fn(v); };
    const acts = kind === 'stroke'
      ? [h('button', { type: 'button', class: 'ps-btn ps-primary', onclick: () => run((v) => strokeSelection(v, S.color)) }, icon('fa-pen'), ' Draw outline')]
      : [h('button', { type: 'button', class: 'ps-btn', onclick: () => run((v) => growSelection(-v)) }, icon('fa-compress'), ' Shrink'),
        h('button', { type: 'button', class: 'ps-btn ps-primary', onclick: () => run((v) => growSelection(v)) }, icon('fa-expand'), ' Grow')];
    openModal(h('h3', null, kind === 'stroke' ? 'Outline the selection' : 'Grow or shrink the selection'),
      h('div', { class: 'ps-note', style: 'font-size:13px;' }, kind === 'stroke' ? 'Draws a line around the edge of the selection using your current color.' : 'Makes the selection bigger or smaller on every side.'),
      h('label', { class: 'ps-field' }, kind === 'stroke' ? 'Line width (px)' : 'How many pixels', inp),
      h('div', { class: 'ps-modal-actions' }, h('button', { type: 'button', class: 'ps-btn', onclick: closeModal }, 'Cancel'), ...acts));
    setTimeout(() => inp.select(), 0);
  }
  function rectPath(x, y, w, hh) { const p = new Path2D(); p.rect(x, y, w, hh); return p; }
  function deleteSelection() {
    const L = activeLayer(); if (!S.sel) { toast('Select something first'); return; }
    if (!canEdit(L)) return;
    beforeEdit(); const tb = L.text; snapshotLayer(L); rasterizeText(L);
    L.ctx.save(); L.ctx.globalCompositeOperation = 'destination-out'; L.ctx.drawImage(selMask(), 0, 0); L.ctx.restore();
    bumpLayer(L); recordPixelEdit(L, S.sel.bounds, 'Delete', tb);
  }
  function copySelection(cut) {
    if (TR.active) commitTransform(); // copy what you see: the moved / turned piece, not the hole it left
    const L = activeLayer(); if (!L) return;
    if (L.isGroup) { toast('Pick a layer (not a folder) to copy from'); return; }
    const b = clipRect(S.sel ? S.sel.bounds : fullRect()); if (!b) return;
    const c = mkCanvas(b.w, b.h), g = c.getContext('2d');
    g.drawImage(L.canvas, b.x, b.y, b.w, b.h, 0, 0, b.w, b.h);
    if (S.sel) { g.globalCompositeOperation = 'destination-in'; g.drawImage(selMask(), b.x, b.y, b.w, b.h, 0, 0, b.w, b.h); }
    S.clip = { canvas: c, x: b.x, y: b.y, sysOk: false };
    try {
      if (navigator.clipboard && window.ClipboardItem) {
        canvasToBlob(c).then((blob) => navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]))
          .then(() => { if (S.clip && S.clip.canvas === c) S.clip.sysOk = true; }).catch(() => {});
      }
    } catch (e) { /* ignore */ }
    if (cut) deleteSelection(); else toast('Copied');
  }

  // ------------------------------------------------------------------
  // Rendering
  // ------------------------------------------------------------------
  const R = { view: null, vctx: null, dpr: 1, cw: 0, ch: 0, needs: false, compDirty: true, cacheValid: false, cacheActive: -1, aboveSimple: true, checker: null, hover: null, bufSaved: false, thumbT: 0 };
  const LIVE = { on: false, alpha: 1, erase: false, ring: false, tone: false, behind: false, fx: false, grain: false, bmode: null };
  function isVisible() { return E.panel && !E.panel.classList.contains('hidden') && !E.editor.hidden; }
  function invalidate() { R.cacheValid = false; R.compDirty = true; requestRender(); }
  function liveChanged() { R.compDirty = true; requestRender(); }
  function requestRender() {
    if (R.needs) return;
    R.needs = true;
    requestAnimationFrame(() => { R.needs = false; try { render(); } catch (err) { console.warn('[Paint] render error', err); } });
  }
  function drawLayerTo(g, L, src) {
    if (!L.visible) return;
    blendDraw(g, src || L.canvas, L.opacity, L.blend, !src || src === L.canvas ? L.version : null);
    g.globalAlpha = 1; g.globalCompositeOperation = 'source-over';
  }
  // ---- Extra blend modes (Photoshop / Procreate / Krita / ibisPaint) the browser can't do on its own.
  // They are worked out pixel by pixel with the standard formula, so they look the same everywhere
  // (live view, merge down, flatten and export).
  const XB = {
    'x-linear-burn': (b, s) => Math.max(0, b + s - 1),
    'x-subtract': (b, s) => Math.max(0, b - s),
    'x-divide': (b, s) => (s <= 0 ? (b > 0 ? 1 : 0) : Math.min(1, b / s)),
    'x-vivid-light': (b, s) => (s <= 0.5 ? (b >= 1 ? 1 : s <= 0 ? 0 : 1 - Math.min(1, (1 - b) / (2 * s))) : (b <= 0 ? 0 : s >= 1 ? 1 : Math.min(1, b / (2 * (1 - s))))),
    'x-linear-light': (b, s) => Math.min(1, Math.max(0, b + 2 * s - 1)),
    'x-pin-light': (b, s) => (s <= 0.5 ? Math.min(b, 2 * s) : Math.max(b, 2 * s - 1)),
    'x-hard-mix': (b, s) => (b + s >= 1 ? 1 : 0),
  };
  const XB_COLOR = { 'x-darker-color': -1, 'x-lighter-color': 1 }; // whole-color modes: keep the darker / lighter of the two
  const isCustomBlend = (m) => !!(m && (XB[m] || XB_COLOR[m]));
  const XB_LUTS = {};
  function xbLut(mode) { // every backdrop × source value, worked out once (256 × 256)
    if (XB_LUTS[mode]) return XB_LUTS[mode];
    const fn = XB[mode], t = new Uint8ClampedArray(65536);
    for (let b = 0; b < 256; b++) for (let s2 = 0; s2 < 256; s2++) t[(b << 8) | s2] = Math.round(fn(b / 255, s2 / 255) * 255);
    return (XB_LUTS[mode] = t);
  }
  // Draws src onto g with a blend mode and opacity. Native modes use the canvas; the extra ones use pixels.
  const XB_SRC = new WeakMap(); // pixels + painted area of layers that did not change since last time
  function blendDraw(g, src, alpha, mode, ver) {
    mode = mode || 'source-over';
    if (!isCustomBlend(mode)) { g.globalAlpha = alpha; g.globalCompositeOperation = mode; g.drawImage(src, 0, 0); g.globalAlpha = 1; g.globalCompositeOperation = 'source-over'; return; }
    const w = Math.min(g.canvas.width, src.width), hh = Math.min(g.canvas.height, src.height);
    if (w < 1 || hh < 1 || alpha <= 0) return;
    let sd, x0 = w, y0 = hh, x1 = -1, y1 = -1;
    const hit = ver != null ? XB_SRC.get(src) : null;
    if (hit && hit.ver === ver && hit.w === w && hit.h === hh) { sd = hit.sd; [x0, y0, x1, y1] = hit.b; }
    else {
      try { sd = (src.getContext ? src.getContext('2d') : null).getImageData(0, 0, w, hh).data; } catch (e) { sd = null; }
      if (!sd) { g.globalAlpha = alpha; g.drawImage(src, 0, 0); g.globalAlpha = 1; return; }
      // only work on the part of the layer that has paint (much faster for small drawings)
      for (let y = 0; y < hh; y++) {
        const row = y * w * 4; let found = false;
        for (let x = 0; x < w; x++) if (sd[row + x * 4 + 3]) { if (x < x0) x0 = x; found = true; break; }
        if (!found) continue;
        for (let x = w - 1; x >= 0; x--) if (sd[row + x * 4 + 3]) { if (x > x1) x1 = x; break; }
        if (y < y0) y0 = y; y1 = y;
      }
      if (ver != null) XB_SRC.set(src, { ver, w, h: hh, sd, b: [x0, y0, x1, y1] });
    }
    if (x1 < 0) return;
    const bw = x1 - x0 + 1, bh = y1 - y0 + 1;
    g.save(); g.setTransform(1, 0, 0, 1, 0, 0);
    const bimg = g.getImageData(x0, y0, bw, bh), bd = bimg.data;
    const fn = XB[mode], dir = XB_COLOR[mode], lut = fn ? xbLut(mode) : null;
    for (let y = 0; y < bh; y++) {
      let si = ((y + y0) * w + x0) * 4, bi = y * bw * 4;
      for (let x = 0; x < bw; x++, si += 4, bi += 4) {
        const sa8 = sd[si + 3]; if (!sa8) continue;
        const ba8 = bd[bi + 3];
        let mr, mg, mb; // blended color (0..255)
        if (lut) { mr = lut[(bd[bi] << 8) | sd[si]]; mg = lut[(bd[bi + 1] << 8) | sd[si + 1]]; mb = lut[(bd[bi + 2] << 8) | sd[si + 2]]; }
        else {
          const takeS = (dir < 0) === (30 * sd[si] + 59 * sd[si + 1] + 11 * sd[si + 2] < 30 * bd[bi] + 59 * bd[bi + 1] + 11 * bd[bi + 2]);
          mr = takeS ? sd[si] : bd[bi]; mg = takeS ? sd[si + 1] : bd[bi + 1]; mb = takeS ? sd[si + 2] : bd[bi + 2];
        }
        const as = (sa8 / 255) * alpha;
        if (ba8 === 255) { // fast path: solid backdrop
          if (as >= 1) { bd[bi] = mr; bd[bi + 1] = mg; bd[bi + 2] = mb; }
          else { bd[bi] += (mr - bd[bi]) * as; bd[bi + 1] += (mg - bd[bi + 1]) * as; bd[bi + 2] += (mb - bd[bi + 2]) * as; }
          continue;
        }
        const ab = ba8 / 255, ao = as + ab * (1 - as), k1 = as * (1 - ab), k2 = as * ab, k3 = (1 - as) * ab;
        bd[bi] = (k1 * sd[si] + k2 * mr + k3 * bd[bi]) / ao;
        bd[bi + 1] = (k1 * sd[si + 1] + k2 * mg + k3 * bd[bi + 1]) / ao;
        bd[bi + 2] = (k1 * sd[si + 2] + k2 * mb + k3 * bd[bi + 2]) / ao;
        bd[bi + 3] = ao * 255;
      }
    }
    g.putImageData(bimg, x0, y0);
    g.restore();
  }
  // ---- clipping masks (Photoshop / ibisPaint "Clipping"): a clipped layer only shows where the
  // first normal layer below it (its base) has color. The base and its clipped layers form a group.
  const isClip = (ls, i) => i > 0 && !!ls[i].clip && prevSibling(i, ls) >= 0;
  function groupStart(i) { const ls = S.doc.layers; while (i > 0 && isClip(ls, i)) i--; return i; }
  function groupEnd(i) { const ls = S.doc.layers; while (i + 1 < ls.length && isClip(ls, i + 1)) i++; return i; }
  // Paints layers from..to (whole groups) onto g. surf(L) may swap in a live version of a layer; skip(L) hides one.
  function composeRange(g, from, to, surf, skip) {
    const ls = S.doc.layers, d = S.doc;
    let i = from;
    while (i <= to) {
      const base = ls[i]; let j = i + 1;
      while (j <= to && isClip(ls, j)) j++;
      if (base.visible && !(skip && skip(base))) {
        const bs = surf ? surf(base) : base.canvas;
        const clips = [];
        for (let k = i + 1; k < j; k++) if (ls[k].visible && !(skip && skip(ls[k]))) clips.push(ls[k]);
        if (!clips.length) drawLayerTo(g, base, bs);
        else {
          const gg = wctx('grp'); gg.globalAlpha = 1; gg.globalCompositeOperation = 'source-over';
          gg.clearRect(0, 0, d.w, d.h); gg.drawImage(bs, 0, 0);
          for (const C of clips) {
            const cg = wctx('grpClip'); cg.globalAlpha = 1; cg.globalCompositeOperation = 'source-over';
            cg.clearRect(0, 0, d.w, d.h); cg.drawImage(surf ? surf(C) : C.canvas, 0, 0);
            cg.globalCompositeOperation = 'destination-in'; cg.drawImage(bs, 0, 0); cg.globalCompositeOperation = 'source-over';
            blendDraw(gg, W.grpClip, C.opacity, C.blend);
            gg.globalAlpha = 1; gg.globalCompositeOperation = 'source-over';
          }
          drawLayerTo(g, base, W.grp);
        }
      }
      i = j;
    }
  }
  // The whole picture (every layer, clipping included) onto g
  function drawStack(g, o) {
    if (!S.doc.layers.length) return;
    const skip = o && o.skipRef ? (L) => L.reference : null;
    if (hasStructure()) composeTree(g, null, skip); else composeRange(g, 0, S.doc.layers.length - 1, null, skip);
  }
  // ---- Folder- and mask-aware compositing (used whenever the picture has folders or masks) ----
  function maskAlpha(L, raw) { // gray mask → see-through amount, done on the graphics card with an SVG filter
    const live = raw !== L.mask, w = raw.width, hh = raw.height;
    if (!live && L._mA && L._mAv === L.version && L._mA.width === w && L._mA.height === hh) return L._mA;
    let c;
    if (live) c = work('mkLive'); else { c = L._mA && L._mA.width === w && L._mA.height === hh ? L._mA : mkCanvas(w, hh); }
    const g = c._ctx || c.getContext('2d');
    g.save(); g.setTransform(1, 0, 0, 1, 0, 0); g.globalAlpha = 1; g.globalCompositeOperation = 'source-over'; g.clearRect(0, 0, w, hh);
    g.filter = 'url(#psLumAlpha)'; g.drawImage(raw, 0, 0); g.filter = 'none'; g.restore();
    if (!live) { L._mA = c; L._mAv = L.version; }
    return c;
  }
  const nodeVisible = (L, skip) => L.visible && !(skip && skip(L));
  const nodeBlend = (L) => { const b = L.blend || 'source-over'; return b === 'pass-through' ? 'source-over' : b; };
  const passThrough = (L) => L.isGroup && (L.blend || 'pass-through') === 'pass-through' && L.opacity >= 1 && !(L.mask && L.maskOn);
  function treeKids(ls) { const kids = new Map(); ls.forEach((L, i) => { const k = L.parent || ''; if (!kids.has(k)) kids.set(k, []); kids.get(k).push(i); }); return kids; }
  function composeTree(g, surf, skip) {
    const ls = S.doc.layers, kids = treeKids(ls); composeSibs(g, kids.get('') || [], kids, surf, skip, 0);
  }
  function composeSibs(g, idxs, kids, surf, skip, D) {
    const ls = S.doc.layers;
    let k = 0;
    while (k < idxs.length) {
      const base = ls[idxs[k]]; let j = k + 1;
      while (j < idxs.length && ls[idxs[j]].clip) j++; // clipped layers ride on the one below them
      if (nodeVisible(base, skip)) {
        const clips = []; for (let q = k + 1; q < j; q++) if (nodeVisible(ls[idxs[q]], skip)) clips.push(ls[idxs[q]]);
        if (!clips.length && passThrough(base)) composeSibs(g, kids.get(base.id) || [], kids, surf, skip, D); // pass through: as if there was no folder
        else {
          const bs = nodeSurface(base, kids, surf, skip, D, 'a');
          if (!clips.length) blendDraw(g, bs, base.opacity, nodeBlend(base), bs === base.canvas ? base.version : null);
          else {
            const gg = scratch('tg' + D); gg.drawImage(bs, 0, 0);
            for (const C of clips) {
              const cs = nodeSurface(C, kids, surf, skip, D, 'b');
              const cg = scratch('tc' + D); cg.drawImage(cs, 0, 0);
              cg.globalCompositeOperation = 'destination-in'; cg.drawImage(bs, 0, 0); cg.globalCompositeOperation = 'source-over';
              blendDraw(gg, W['tc' + D], C.opacity, nodeBlend(C));
            }
            blendDraw(g, W['tg' + D], base.opacity, nodeBlend(base));
          }
        }
      }
      k = j;
    }
    g.globalAlpha = 1; g.globalCompositeOperation = 'source-over';
  }
  // a layer's (or a whole folder's) pixels with its mask applied — opacity & blend come later
  function nodeSurface(L, kids, surf, skip, D, slot) {
    let src;
    if (L.isGroup) { const c = scratch('gs' + D + slot); composeSibs(c, kids.get(L.id) || [], kids, surf, skip, D + 1); src = W['gs' + D + slot]; }
    else src = surf ? surf(L) : L.canvas;
    if (L.mask && L.maskOn) {
      const ma = maskAlpha(L, surf ? surf(maskProxy(L)) : L.mask);
      let og;
      if (L.isGroup) og = W['gs' + D + slot]._ctx; else { og = scratch('mk' + D + slot); og.drawImage(src, 0, 0); src = W['mk' + D + slot]; }
      og.globalCompositeOperation = 'destination-in'; og.drawImage(ma, 0, 0); og.globalCompositeOperation = 'source-over';
    }
    return src;
  }
  function rebuildCaches() {
    const d = S.doc, a = d.active, gs = groupStart(a), ge = groupEnd(a), n = d.layers.length;
    const bg = wctx('below'); bg.clearRect(0, 0, d.w, d.h);
    if (gs > 0) composeRange(bg, 0, gs - 1);
    R.aboveSimple = d.layers.slice(ge + 1).every((L, k) => isClip(d.layers, ge + 1 + k) || !L.visible || (L.blend || 'source-over') === 'source-over');
    if (R.aboveSimple) {
      const ag = wctx('above'); ag.clearRect(0, 0, d.w, d.h);
      if (ge + 1 < n) composeRange(ag, ge + 1, n - 1);
    }
    R.cacheValid = true; R.cacheActive = a; R.gs = gs; R.ge = ge;
  }
  function composeWithBuffer(L) {
    const g = wctx('activeComp'); const d = S.doc;
    g.clearRect(0, 0, d.w, d.h); g.drawImage(L.canvas, 0, 0);
    g.globalAlpha = LIVE.alpha;
    if (LIVE.tone) { // Lighten / Darken brush: soft-light, never paints on see-through parts
      g.globalCompositeOperation = 'soft-light'; g.drawImage(work('buf'), 0, 0);
      g.globalAlpha = 1; g.globalCompositeOperation = 'destination-in'; g.drawImage(L.canvas, 0, 0);
      g.globalCompositeOperation = 'source-over';
      return W.activeComp;
    }
    if (LIVE.fx) { // Blur / Sharpen brush: shows the blurred (or sharpened) layer only where you brushed
      g.globalAlpha = 1; drawFxThroughBuffer(g, LIVE.alpha);
      return W.activeComp;
    }
    if (LIVE.bmode && !LIVE.erase && !LIVE.behind) { // Brush Studio: paint with a blend mode (Multiply, Overlay, …)
      blendDraw(g, LIVE.grain ? grainBuf() : work('buf'), LIVE.alpha, LIVE.bmode);
      if (L.alphaLock) { g.globalAlpha = 1; g.globalCompositeOperation = 'destination-in'; g.drawImage(L.canvas, 0, 0); }
      g.globalAlpha = 1; g.globalCompositeOperation = 'source-over';
      return W.activeComp;
    }
    g.globalCompositeOperation = LIVE.erase ? 'destination-out' : (L.alphaLock ? 'source-atop' : (LIVE.behind ? 'destination-over' : 'source-over'));
    g.drawImage(LIVE.grain ? grainBuf() : work('buf'), 0, 0);
    g.globalAlpha = 1; g.globalCompositeOperation = 'source-over';
    return W.activeComp;
  }
  function drawFxThroughBuffer(g, alpha) {
    const d = S.doc, m = wctx('fxMask');
    m.globalCompositeOperation = 'source-over'; m.globalAlpha = 1; m.clearRect(0, 0, d.w, d.h);
    m.drawImage(W.fxSrc, 0, 0); m.globalCompositeOperation = 'destination-in'; m.drawImage(work('buf'), 0, 0); m.globalCompositeOperation = 'source-over';
    g.globalAlpha = alpha; g.globalCompositeOperation = 'source-atop'; g.drawImage(W.fxMask, 0, 0);
    g.globalAlpha = 1; g.globalCompositeOperation = 'source-over';
  }
  function composeTransform(L) {
    const g = wctx('activeComp'); const d = S.doc;
    g.clearRect(0, 0, d.w, d.h); g.drawImage(L.canvas, 0, 0);
    if (TR.persp) {
      if (TR.warpDirty || !TR.warp) computeWarp(false);
      if (TR.warp) g.drawImage(TR.warp.c, TR.warp.x, TR.warp.y, TR.warp.w, TR.warp.h);
      return W.activeComp;
    }
    drawFloat(g);
    return W.activeComp;
  }
  function activeSurface(L) {
    if (LIVE.on) return composeWithBuffer(L);
    if (TR.active && TR.layer === L) return composeTransform(L);
    if (PV.canvas && PV.layer === L && !PV.hold) return PV.canvas;
    return L.canvas;
  }
  function composeDoc() {
    const d = S.doc; const L = activeLayer();
    if (hasStructure()) { // folders / masks: the whole tree is put together every frame (the paint target is drawn live)
      const g = wctx('comp'); g.clearRect(0, 0, d.w, d.h);
      composeTree(g, (X) => (X === L ? activeSurface(X) : X.canvas));
      R.compDirty = false; return;
    }
    if (!R.cacheValid || R.cacheActive !== d.active) rebuildCaches();
    const g = wctx('comp'); g.clearRect(0, 0, d.w, d.h);
    g.drawImage(W.below, 0, 0);
    // the active layer's group (it + its clipping layers) is drawn live every frame
    if (L) composeRange(g, R.gs, R.ge, (X) => (X === L ? activeSurface(L) : X.canvas));
    if (R.aboveSimple) g.drawImage(W.above, 0, 0);
    else if (R.ge + 1 < d.layers.length) composeRange(g, R.ge + 1, d.layers.length - 1);
    R.compDirty = false;
  }
  function checkerPattern(g) {
    if (!R.checker) {
      const c = mkCanvas(16, 16), cg = c.getContext('2d');
      cg.fillStyle = '#ffffff'; cg.fillRect(0, 0, 16, 16); cg.fillStyle = '#d4d8de'; cg.fillRect(0, 0, 8, 8); cg.fillRect(8, 8, 8, 8);
      R.checker = c;
    }
    return g.createPattern(R.checker, 'repeat');
  }
  function resizeView() {
    const r = R.view.getBoundingClientRect();
    if (!r.width || !r.height) return false;
    const dpr = window.devicePixelRatio || 1;
    if (r.width !== R.cw || r.height !== R.ch || dpr !== R.dpr) {
      if (R.cw && S.doc && !S.needFit) { S.view.panX += (r.width - R.cw) / 2; S.view.panY += (r.height - R.ch) / 2; }
      R.cw = r.width; R.ch = r.height; R.dpr = dpr;
      R.view.width = Math.max(1, Math.round(r.width * dpr)); R.view.height = Math.max(1, Math.round(r.height * dpr));
    }
    return true;
  }
  function render() {
    if (!S.doc || !isVisible()) return;
    if (!resizeView()) return;
    if (S.needFit) { S.needFit = false; fitView(true); }
    if (R.compDirty) composeDoc();
    const g = R.vctx, dpr = R.dpr, d = S.doc, z = S.view.zoom, px = S.view.panX, py = S.view.panY;
    g.setTransform(1, 0, 0, 1, 0, 0); g.clearRect(0, 0, R.view.width, R.view.height);
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    if (S.viewMirror) { g.translate(R.cw, 0); g.scale(-1, 1); }
    if (S.view.rot) { g.translate(R.cw / 2, R.ch / 2); g.rotate(S.view.rot); g.translate(-R.cw / 2, -R.ch / 2); }
    const dw = d.w * z, dh = d.h * z;
    const tiles = S.tilePreview ? [-1, 0, 1] : [0];
    const pat = checkerPattern(g);
    g.imageSmoothingEnabled = z < 2; g.imageSmoothingQuality = z < 1 ? 'medium' : 'low';
    for (const ty of tiles) for (const tx of tiles) {
      const x = px + tx * dw, y = py + ty * dh;
      if (!S.view.rot && (x > R.cw || y > R.ch || x + dw < 0 || y + dh < 0)) continue;
      g.fillStyle = pat; g.fillRect(x, y, dw, dh);
      g.drawImage(W.comp, x, y, dw, dh);
    }
    if (S.anim.onion && d.slides && d.slides.length > 1) drawOnion(g, px, py, dw, dh);
    g.strokeStyle = 'rgba(0,0,0,0.35)'; g.lineWidth = 1; g.setLineDash(S.tilePreview ? [6, 4] : []);
    g.strokeRect(px - 0.5, py - 0.5, dw + 1, dh + 1); g.setLineDash([]);
    if (S.grid.on || (S.grid.pixel && z >= 8)) drawGrid(g);

    if (S.iconOverlay) {
      const rad = Math.min(dw, dh) * 0.12;
      g.save(); g.beginPath(); g.rect(px, py, dw, dh); roundRectPath(g, px, py, dw, dh, rad);
      g.fillStyle = 'rgba(15,23,42,0.6)'; g.fill('evenodd');
      g.beginPath(); roundRectPath(g, px, py, dw, dh, rad); g.strokeStyle = 'rgba(139,92,246,0.9)'; g.lineWidth = 1.5; g.stroke(); g.restore();
    }
    // crop box
    if (CR && S.tool === 'crop') drawCropOverlay(g);
    // selection outline
    // (hidden while a brand-new selection is being drawn, so there are never two dashed borders)
    const drawingNewSel = DR && DR.kind === 'select' && (DR.op || 'new') === 'new';
    if (S.sel && !(TR.active && TR.fromSel) && !drawingNewSel) strokeDocPath(g, S.sel.outline || S.sel.path);
    // lasso / box in progress
    if (DR && (DR.kind === 'select' || DR.kind === 'lassofill')) drawSelectDrag(g);
    // curve guide
    if (CV.active) drawCurveGuide(g);
    // gradient direction
    if (DR && DR.kind === 'gradient') drawGradientGuide(g);
    // text bounds
    const L = activeLayer();
    if (L && L.text && L.textBounds && (TX.layer === L || S.tool === 'move' || S.tool === 'text')) {
      const b = L.textBounds; g.save(); g.setLineDash([5, 4]); g.strokeStyle = '#8b5cf6'; g.lineWidth = 1.5;
      g.strokeRect(px + b.x * z, py + b.y * z, b.w * z, b.h * z); g.restore();
    }
    // transform handles
    if (TR.active) drawTransformHandles(g);
    else if (S.tool === 'select' && S.sel && !(DR && DR.kind === 'select')) drawSelHandles(g);
    // ruler (Draw & Eraser)
    if (rulerShown()) drawRuler(g);
    // smart guides
    if (S.guides.length) drawGuides(g);
    // live size label next to whatever is being dragged
    drawDragSize(g);
    // clone source marker
    if (S.tool === 'clone' && S.clone.src) drawCloneSource(g);
    // brush cursor
    if (R.hover && !DR_isPan() && BRUSH_CURSOR_TOOLS.includes(S.tool) && !S.spaceDown && !(R.rulerHover && rulerShown()) && !(DR && DR.kind === 'ruler')) {
      const rr = (toolSize() * z) / 2;
      if (rr >= 3) {
        g.beginPath(); g.arc(R.hover.sx, R.hover.sy, rr, 0, Math.PI * 2);
        g.strokeStyle = 'rgba(0,0,0,0.75)'; g.lineWidth = 1.5; g.stroke();
        g.beginPath(); g.arc(R.hover.sx, R.hover.sy, Math.max(1, rr - 1.2), 0, Math.PI * 2);
        g.strokeStyle = 'rgba(255,255,255,0.9)'; g.lineWidth = 1; g.stroke();
      }
    }
    updateZoomLabel();
    updateReadout();
    if (refWinOpen()) drawNavigator();
  }
  const BRUSH_CURSOR_TOOLS = ['brush', 'eraser', 'line', 'curve', 'clone', 'dodge', 'smudge', 'blur', 'liquify'];
  const toolSizeObj = () => ({ eraser: S.eraser, clone: S.clone, dodge: S.dodge, smudge: S.smudge, blur: S.blurBrush, liquify: S.liquify }[S.tool] || S.brush);
  function toolSize() { return toolSizeObj().size; }
  function setToolSize(v) { toolSizeObj().size = clamp(Math.round(v), 1, S.tool === 'liquify' ? 600 : 300); }
  function drawCropOverlay(g) {
    const a = docToScreen(CR.x, CR.y), b = docToScreen(CR.x + CR.w, CR.y + CR.h), w = b.sx - a.sx, hh = b.sy - a.sy;
    g.save();
    const ex = Math.hypot(R.cw, R.ch);
    g.beginPath(); g.rect(-ex, -ex, R.cw + ex * 2, R.ch + ex * 2); g.rect(a.sx, a.sy, w, hh); g.fillStyle = 'rgba(10,10,20,0.55)'; g.fill('evenodd');
    g.strokeStyle = 'rgba(255,255,255,0.45)'; g.lineWidth = 1; g.beginPath();
    for (let i = 1; i < 3; i++) { g.moveTo(a.sx + (w * i) / 3, a.sy); g.lineTo(a.sx + (w * i) / 3, b.sy); g.moveTo(a.sx, a.sy + (hh * i) / 3); g.lineTo(b.sx, a.sy + (hh * i) / 3); }
    g.stroke(); g.strokeStyle = '#fff'; g.lineWidth = 2; g.strokeRect(a.sx, a.sy, w, hh);
    g.fillStyle = '#fff';
    for (const [x, y] of [[a.sx, a.sy], [b.sx, a.sy], [a.sx, b.sy], [b.sx, b.sy]]) g.fillRect(x - 4, y - 4, 8, 8);
    g.restore();
  }
  // Grid (Photoshop / Krita): a line every N pixels, plus a fine pixel grid when you zoom in close
  function drawGrid(g) {
    const d = S.doc, z = S.view.zoom, px = S.view.panX, py = S.view.panY;
    const big = S.view.rot ? Math.hypot(R.cw, R.ch) : 0; // rotated view: more of the canvas can be on screen
    const x0 = clamp(Math.floor((-px - big) / z), 0, d.w), x1 = clamp(Math.ceil((R.cw - px + big) / z), 0, d.w);
    const y0 = clamp(Math.floor((-py - big) / z), 0, d.h), y1 = clamp(Math.ceil((R.ch - py + big) / z), 0, d.h);
    if (x1 <= x0 || y1 <= y0) return;
    const lines = (step, style, width) => {
      g.beginPath();
      for (let x = Math.ceil(x0 / step) * step; x <= x1; x += step) { const sx = Math.round(px + x * z) + 0.5; g.moveTo(sx, py + y0 * z); g.lineTo(sx, py + y1 * z); }
      for (let y = Math.ceil(y0 / step) * step; y <= y1; y += step) { const sy = Math.round(py + y * z) + 0.5; g.moveTo(px + x0 * z, sy); g.lineTo(px + x1 * z, sy); }
      g.strokeStyle = style; g.lineWidth = width; g.stroke();
    };
    g.save();
    if (S.grid.pixel && z >= 8) lines(1, 'rgba(128,128,128,0.28)', 1);
    if (S.grid.on) { const st = Math.max(1, S.grid.size); if (st * z >= 4) { lines(st, 'rgba(0,0,0,0.25)', 2); lines(st, 'rgba(167,139,250,0.85)', 1); } }
    g.restore();
  }
  function saveGrid() { try { localStorage.setItem('ctsPaintGrid', JSON.stringify(S.grid)); } catch (e) { /* ignore */ } }
  function syncGridUI() { const st = $('psMenuGridState'); if (st) st.textContent = S.grid.on ? 'On' : 'Off'; const b = $('psMenuGrid'); if (b) b.classList.toggle('ps-on', S.grid.on); }
  function toggleGrid() { S.grid.on = !S.grid.on; saveGrid(); syncGridUI(); requestRender(); toast(S.grid.on ? `Grid on (every ${S.grid.size} px) — Ctrl+' to hide` : 'Grid off'); }
  function openGridModal() {
    if (E.moreMenu) E.moreMenu.hidden = true;
    const on = h('input', { type: 'checkbox', checked: S.grid.on }), pix = h('input', { type: 'checkbox', checked: S.grid.pixel });
    const size = h('input', { type: 'number', min: 2, max: 1024, value: S.grid.size, style: 'width:120px;' });
    const quick = (n) => h('button', { type: 'button', class: 'ps-chip', onclick: () => { size.value = n; } }, n + ' px');
    openModal(h('h3', null, 'Grid'),
      h('label', { class: 'ps-check', style: 'font-size:14px;' }, on, ' Show grid'),
      h('label', { class: 'ps-field' }, 'Grid size (px)', size),
      h('div', { class: 'ps-row', style: 'gap:6px;flex-wrap:wrap;' }, quick(8), quick(16), quick(32), quick(64), quick(128)),
      h('label', { class: 'ps-check', style: 'font-size:14px;' }, pix, ' Show every pixel when zoomed in a lot (pixel grid)'),
      h('div', { class: 'ps-note' }, 'The grid is only a guide on screen — it is never saved in your picture. Shortcut: Ctrl+\''),
      h('div', { class: 'ps-modal-actions' }, h('button', { type: 'button', class: 'ps-btn', onclick: closeModal }, 'Cancel'),
        h('button', { type: 'button', class: 'ps-btn ps-primary', onclick: () => { S.grid.on = on.checked; S.grid.pixel = pix.checked; S.grid.size = clamp(Math.round(+size.value || 32), 2, 1024); saveGrid(); syncGridUI(); closeModal(); requestRender(); } }, 'OK')));
  }
  // History (Photoshop's History panel): every step, click one to go back (or forward) to it
  async function jumpHistory(n) {
    if (H.busy) return;
    let guard = 0;
    while (H.undo.length > n && guard++ < 2000) { const before = H.undo.length; await undo(); if (H.undo.length === before) break; }
    while (H.undo.length < n && H.redo.length && guard++ < 2000) { const before = H.undo.length; await redo(); if (H.undo.length === before) break; }
  }
  function openHistory() {
    if (E.moreMenu) E.moreMenu.hidden = true;
    finishInteractions('tool');
    const list = h('div', { class: 'ps-history-list' });
    const fill = () => {
      list.innerHTML = '';
      const rows = [{ label: 'Start (opened / new canvas)', n: 0 }, ...H.undo.map((e, i) => ({ label: e.label, n: i + 1 })), ...H.redo.slice().reverse().map((e, i) => ({ label: e.label, n: H.undo.length + i + 1, future: true }))];
      rows.forEach((r) => {
        const cur = r.n === H.undo.length;
        const b = h('button', { type: 'button', class: 'ps-history-item' + (cur ? ' ps-on' : '') + (r.future ? ' ps-future' : '') }, h('span', { class: 'ps-history-n' }, String(r.n)), r.label, cur ? h('span', { class: 'ps-kbd', style: 'margin-left:auto;' }, 'now') : null);
        b.addEventListener('click', async () => { await jumpHistory(r.n); fill(); });
        list.appendChild(b);
      });
      const on = list.querySelector('.ps-on'); if (on) setTimeout(() => on.scrollIntoView({ block: 'nearest' }), 0);
    };
    fill();
    openModal(h('h3', null, 'History'), h('div', { class: 'ps-note' }, 'Click a step to go back to it. Greyed steps were undone — click one to bring it back. Doing something new removes the greyed steps.'), list,
      h('div', { class: 'ps-modal-actions' }, h('button', { type: 'button', class: 'ps-btn ps-primary', onclick: closeModal }, 'Done')));
  }
  function drawGradientGuide(g) {
    const a = docToScreen(DR.a.x, DR.a.y), b = docToScreen(DR.b.x, DR.b.y);
    g.save(); g.lineWidth = 3; g.strokeStyle = 'rgba(0,0,0,0.5)'; g.beginPath(); g.moveTo(a.sx, a.sy); g.lineTo(b.sx, b.sy); g.stroke();
    g.lineWidth = 1.5; g.strokeStyle = '#fff'; g.stroke();
    for (const [p, c] of [[a, S.color], [b, S.gradient.to === 'transparent' ? 'rgba(255,255,255,0.2)' : S.color2]]) { g.beginPath(); g.arc(p.sx, p.sy, 6, 0, Math.PI * 2); g.fillStyle = c; g.fill(); g.strokeStyle = '#fff'; g.lineWidth = 2; g.stroke(); }
    g.restore();
  }
  function drawCloneSource(g) {
    const c = S.clone, p = R.hover && c.off && !DR_isPan() ? { x: R.hover.x + c.off.dx, y: R.hover.y + c.off.dy } : c.src, s = docToScreen(p.x, p.y);
    const rr = Math.max(6, (c.size * S.view.zoom) / 2);
    g.save(); g.setLineDash([4, 3]); g.lineWidth = 1.5; g.strokeStyle = '#8b5cf6';
    g.beginPath(); g.arc(s.sx, s.sy, rr, 0, Math.PI * 2); g.stroke(); g.setLineDash([]);
    g.beginPath(); g.moveTo(s.sx - 7, s.sy); g.lineTo(s.sx + 7, s.sy); g.moveTo(s.sx, s.sy - 7); g.lineTo(s.sx, s.sy + 7); g.stroke(); g.restore();
  }
  function drawGuides(g) {
    g.save(); g.beginPath();
    for (const gd of S.guides) {
      if (gd.axis === 'x') { const a = docToScreen(gd.v, gd.a), b = docToScreen(gd.v, gd.b); const x = Math.round(a.sx); g.moveTo(x, a.sy - 8); g.lineTo(x, b.sy + 8); }
      else { const a = docToScreen(gd.a, gd.v), b = docToScreen(gd.b, gd.v); const y = Math.round(a.sy); g.moveTo(a.sx - 8, y); g.lineTo(b.sx + 8, y); }
    }
    g.strokeStyle = 'rgba(255,255,255,0.75)'; g.lineWidth = 3.5; g.stroke(); // halo so the line shows on any color
    g.strokeStyle = '#ff1f6b'; g.lineWidth = 1.6; g.setLineDash([7, 4]); g.stroke();
    g.restore();
  }
  function drawDragSize(g) {
    if (!DR || !['select', 'shape', 'crop', 'cropmove', 'tr-move', 'tr-scale', 'tr-rotate', 'textmove'].includes(DR.kind)) return;
    const info = readout(); if (!info || !(info.w >= 1 || info.h >= 1)) return;
    const txt = `${Math.round(info.w)} × ${Math.round(info.h)} px`;
    const p = docToScreen(info.x + info.w, info.y + info.h);
    g.save(); g.font = '600 12px "Segoe UI", Arial, sans-serif';
    const tw = g.measureText(txt).width + 14, x = clamp(p.sx + 10, 4, R.cw - tw - 4), y = clamp(p.sy + 10, 4, R.ch - 26);
    g.fillStyle = 'rgba(17,17,27,0.88)'; g.beginPath(); roundRectPath(g, x, y, tw, 22, 6); g.fill();
    g.fillStyle = '#fff'; g.textBaseline = 'middle'; g.fillText(txt, x + 7, y + 11.5); g.restore();
  }
  function roundRectPath(g, x, y, w, hh, r) {
    g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + hh, r); g.arcTo(x + w, y + hh, x, y + hh, r);
    g.arcTo(x, y + hh, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath();
  }
  function strokeDocPath(g, path) {
    const z = S.view.zoom;
    g.save(); g.translate(S.view.panX, S.view.panY); g.scale(z, z);
    g.lineWidth = 1.2 / z; g.setLineDash([5 / z, 5 / z]);
    g.strokeStyle = '#000'; g.stroke(path);
    g.lineDashOffset = 5 / z; g.strokeStyle = '#fff'; g.stroke(path);
    g.restore();
  }
  const docToScreen = (x, y) => ({ sx: x * S.view.zoom + S.view.panX, sy: y * S.view.zoom + S.view.panY });
  function toDoc(e) {
    const r = R.view.getBoundingClientRect();
    let sx = e.clientX - r.left, sy = e.clientY - r.top;
    if (S.viewMirror) sx = r.width - sx;
    if (S.view.rot) { // undo the view rotation (it turns around the middle of the canvas area)
      const cx = r.width / 2, cy = r.height / 2, c = Math.cos(-S.view.rot), s2 = Math.sin(-S.view.rot), dx = sx - cx, dy = sy - cy;
      sx = cx + dx * c - dy * s2; sy = cy + dx * s2 + dy * c;
    }
    const pr = e.pointerType === 'pen' && e.pressure > 0 ? e.pressure : null;
    return { x: (sx - S.view.panX) / S.view.zoom, y: (sy - S.view.panY) / S.view.zoom, sx, sy, pr };
  }

  // ------------------------------------------------------------------
  // View: zoom / pan / fit
  // ------------------------------------------------------------------
  function fitView(silent) {
    if (!S.doc) return;
    if (!R.cw || !R.ch) { S.needFit = true; requestRender(); return; }
    const m = 36, mult = S.tilePreview ? 3 : 1, rc = Math.abs(Math.cos(S.view.rot || 0)), rs = Math.abs(Math.sin(S.view.rot || 0));
    const fw = (S.doc.w * rc + S.doc.h * rs) * mult, fh = (S.doc.w * rs + S.doc.h * rc) * mult; // size of the turned canvas
    const z = clamp(Math.min((R.cw - m * 2) / fw, (R.ch - m * 2) / fh), 0.02, 4);
    S.view.zoom = z; S.view.panX = (R.cw - S.doc.w * z) / 2; S.view.panY = (R.ch - S.doc.h * z) / 2;
    if (!silent) requestRender();
  }
  function zoomAt(sx, sy, nz) {
    nz = clamp(nz, 0.02, 32);
    const z = S.view.zoom; const dx = (sx - S.view.panX) / z, dy = (sy - S.view.panY) / z;
    S.view.zoom = nz; S.view.panX = sx - dx * nz; S.view.panY = sy - dy * nz; requestRender();
  }
  function zoomStep(dir) {
    const z = S.view.zoom;
    let nz = dir > 0 ? ZOOM_STEPS.find((s) => s > z * 1.01) : [...ZOOM_STEPS].reverse().find((s) => s < z * 0.99);
    if (!nz) nz = dir > 0 ? 32 : 0.02;
    zoomAt(R.cw / 2, R.ch / 2, nz);
  }
  function setZoom100() { zoomAt(R.cw / 2, R.ch / 2, 1); const z = 1; S.view.panX = (R.cw - S.doc.w * z) / 2; S.view.panY = (R.ch - S.doc.h * z) / 2; requestRender(); }
  function updateZoomLabel() { if (E.zoomLabel) E.zoomLabel.textContent = Math.round(S.view.zoom * 100) + '%'; }
  // ---- Rotate the view (Procreate / Krita / Fresco): turn the canvas like a sheet of paper on a desk.
  // Only the view turns — your drawing is not changed.
  function viewAngleAt(e) { const r = R.view.getBoundingClientRect(); return Math.atan2(e.clientY - r.top - r.height / 2, e.clientX - r.left - r.width / 2); }
  function setViewRotation(rad, quiet) {
    let r = rad % (Math.PI * 2); if (r > Math.PI) r -= Math.PI * 2; if (r <= -Math.PI) r += Math.PI * 2;
    if (Math.abs(r) < 1e-4) r = 0;
    S.view.rot = r; syncRotLabel(); requestRender();
    if (!quiet) toast(r ? `View turned ${Math.round((r * 180) / Math.PI)}° — press 5 to straighten` : 'View straight again');
  }
  function rotateViewBy(deg) { if (S.doc) setViewRotation((S.view.rot || 0) + (deg * Math.PI) / 180); }
  function syncRotLabel() {
    const b = $('psRotBtn'); if (!b) return;
    const deg = Math.round(((S.view.rot || 0) * 180) / Math.PI);
    b.hidden = !deg; const sp = b.querySelector('span'); if (sp) sp.textContent = deg + '°';
  }

  // ------------------------------------------------------------------
  // Brush engine (stamps + stabilizer + fake pressure taper)
  // ------------------------------------------------------------------
  const ST = { active: false };
  let STAMP = null, STAMP_O = null, BB = null;
  function makeStamp(size, hardness, color, o) {
    o = o || {};
    if (o.square) { const n = clamp(Math.round(size), 1, 512), c = mkCanvas(n, n), g = c.getContext('2d'); g.fillStyle = color; g.fillRect(0, 0, n, n); return c; }
    const d = clamp(Math.ceil(size), 2, 512), c = mkCanvas(d, d), g = c.getContext('2d'), r = d / 2;
    const { r: cr, g: cg, b: cb } = hexToRgb(color);
    if (o.texture) { // crayon: a round tip with paper grain punched out of it
      g.fillStyle = color; g.beginPath(); g.arc(r, r, r, 0, Math.PI * 2); g.fill();
      const rnd = rng(o.seed || 1), dots = Math.ceil(d * d * 0.22), ds = Math.max(1, d / 26);
      g.globalCompositeOperation = 'destination-out';
      for (let k = 0; k < dots; k++) { g.globalAlpha = 0.35 + rnd() * 0.65; g.fillRect(rnd() * d, rnd() * d, ds, ds); }
      g.globalAlpha = 1; g.globalCompositeOperation = 'source-over';
      return c;
    }
    if (hardness >= 0.98) { g.fillStyle = color; g.beginPath(); g.arc(r, r, r, 0, Math.PI * 2); g.fill(); }
    else {
      const gr = g.createRadialGradient(r, r, 0, r, r, r);
      gr.addColorStop(0, `rgba(${cr},${cg},${cb},1)`); gr.addColorStop(Math.max(0.001, hardness), `rgba(${cr},${cg},${cb},1)`);
      gr.addColorStop(hardness + (1 - hardness) * 0.55, `rgba(${cr},${cg},${cb},0.4)`); gr.addColorStop(1, `rgba(${cr},${cg},${cb},0)`);
      g.fillStyle = gr; g.fillRect(0, 0, d, d);
    }
    return c;
  }
  function brushOptions(kind) {
    if (kind === 'eraser') {
      const e = S.eraser;
      return { size: e.size, hardness: e.soft ? 0.15 : 0.9, flow: e.soft ? 0.3 : 1, spacing: 0.08, taper: false, alpha: e.opacity / 100, smoothing: e.smoothing, color: '#000000', erase: true };
    }
    if (kind === 'clone') {
      const c = S.clone;
      return { size: c.size, hardness: c.soft ? 0.45 : 0.95, flow: 1, spacing: 0.1, taper: false, alpha: c.opacity / 100, smoothing: 20, color: '#ffffff', erase: false, clone: true };
    }
    if (kind === 'dodge' || kind === 'burn') {
      const o = S.dodge;
      return { size: o.size, hardness: 0.2, flow: 0.35, spacing: 0.1, taper: false, alpha: o.strength / 100, smoothing: 25, color: kind === 'dodge' ? '#ffffff' : '#000000', erase: false, tone: true };
    }
    if (kind === 'blur') {
      const o = S.blurBrush;
      return { size: o.size, hardness: 0.3, flow: 0.5, spacing: 0.1, taper: false, alpha: o.strength / 100, smoothing: 20, color: '#ffffff', erase: false, fx: true };
    }
    const b = S.brush, p = PRESETS[b.preset] || PRESETS.pen, fx = S.brushFx;
    const plain = !p.pixel && !p.scatter;
    const dyn = plain && (fx.sizeJit || fx.opJit || fx.scatter || fx.hueJit || fx.wet || fx.prOpacity)
      ? { sizeJit: fx.sizeJit / 100, opJit: fx.opJit / 100, scatter: fx.scatter / 100, hueJit: fx.hueJit / 100, wet: fx.wet / 100, prOpacity: !!fx.prOpacity } : null;
    return { size: b.size, hardness: p.hardness, flow: p.flow, spacing: plain && fx.spacing ? fx.spacing / 100 : p.spacing, taper: b.taper && !p.pixel, alpha: p.alpha * (b.opacity / 100), smoothing: p.pixel ? Math.min(b.smoothing, 20) : b.smoothing, color: S.color, erase: false,
      square: !!p.square, pixel: !!p.pixel, texture: !!p.texture, scatter: !!p.scatter, dyn, bmode: fx.blend && fx.blend !== 'source-over' ? fx.blend : null };
  }
  // ---- Brush dynamics: every dab can vary a little (size, opacity, position, color) and can pick up
  // paint from the canvas (wet mix). Random values come from the dab number, so redrawing a stroke
  // (for tapered ends) gives exactly the same dabs.
  const DYN = { seed: 1, mask: null, tmp: null, tg: null, wet: null };
  function hrand(i, k) {
    let t = (Math.imul(i + 1, 374761393) + Math.imul(k + 1, 668265263) + DYN.seed) | 0;
    t = Math.imul(t ^ (t >>> 13), 1274126177); t ^= t >>> 16;
    return (t >>> 0) / 4294967296;
  }
  function dynColor(idx, x, y, s0) {
    const D = STAMP_O.dyn, base = hexToRgb(STAMP_O.color);
    let c = null;
    if (D.wet > 0 && DYN.wet && ST.cols) {
      if (ST.cols[idx]) c = ST.cols[idx];
      else {
        const W2 = DYN.wet, r = Math.max(1, s0 * 0.3); let sr = 0, sg = 0, sb = 0, sa = 0, n = 0;
        for (const [ox, oy] of [[0, 0], [r, 0], [-r, 0], [0, r], [0, -r]]) {
          const px = Math.round(x + ox), py = Math.round(y + oy); n++;
          if (px < 0 || py < 0 || px >= W2.w || py >= W2.h) continue;
          const i = (py * W2.w + px) * 4, a = W2.data[i + 3] / 255;
          sr += W2.data[i] * a; sg += W2.data[i + 1] * a; sb += W2.data[i + 2] * a; sa += a;
        }
        // the first dab loads the brush with a mix of your color and the paint under it
        const ld = ST.load || (sa > 0 ? [base.r + (sr / sa - base.r) * D.wet, base.g + (sg / sa - base.g) * D.wet, base.b + (sb / sa - base.b) * D.wet] : [base.r, base.g, base.b]);
        // how much changes per dab depends on how close the dabs are, so the paint is dragged about one brush-width
        const per = clamp((STAMP_O.spacing || 0.1) * 1.6, 0.02, 1);
        const charge = (1 - D.wet) * 0.6 * per; // the brush slowly reloads its own color
        let lr = ld[0] + (base.r - ld[0]) * charge, lg = ld[1] + (base.g - ld[1]) * charge, lb = ld[2] + (base.b - ld[2]) * charge;
        if (sa > 0) { const pull = D.wet * 1.1 * per * (sa / n); lr += (sr / sa - lr) * pull; lg += (sg / sa - lg) * pull; lb += (sb / sa - lb) * pull; }
        c = [lr, lg, lb]; ST.load = c; ST.cols[idx] = c;
      }
    }
    if (D.hueJit > 0) {
      const rgb = c ? { r: c[0], g: c[1], b: c[2] } : base, hv = rgbToHsv(Math.round(rgb.r), Math.round(rgb.g), Math.round(rgb.b));
      const out = hsvToRgb((hv.h + (hrand(idx, 6) - 0.5) * 2 * D.hueJit * 180 + 360) % 360, hv.s, clamp(hv.v + (hrand(idx, 7) - 0.5) * D.hueJit * 0.3, 0, 1));
      c = [out.r, out.g, out.b];
    }
    return c;
  }
  function drawDynStamp(g, x, y, s0, idx, pr) {
    const D = STAMP_O.dyn;
    const s = Math.max(0.6, s0 * (1 - D.sizeJit * hrand(idx, 1)));
    let a = STAMP_O.flow * (1 - D.opJit * hrand(idx, 2));
    if (D.prOpacity && ST.usePr) a *= 0.15 + 0.85 * clamp(pr == null ? 1 : pr, 0, 1);
    const off = D.scatter * s0 * 1.5 * Math.sqrt(hrand(idx, 3)), ang = hrand(idx, 4) * Math.PI * 2;
    let stamp = STAMP, sw = STAMP.width, sh = STAMP.height;
    const col = (D.wet > 0 || D.hueJit > 0) ? dynColor(idx, x, y, s0) : null;
    if (col && DYN.mask) {
      const tg = DYN.tg; sw = DYN.mask.width; sh = DYN.mask.height;
      tg.globalCompositeOperation = 'copy'; tg.drawImage(DYN.mask, 0, 0);
      tg.globalCompositeOperation = 'source-in'; tg.fillStyle = `rgb(${col[0] | 0},${col[1] | 0},${col[2] | 0})`; tg.fillRect(0, 0, sw, sh);
      tg.globalCompositeOperation = 'source-over'; stamp = DYN.tmp;
    }
    g.globalAlpha = a;
    for (const [px, py] of symPoints(x + Math.cos(ang) * off, y + Math.sin(ang) * off)) { g.drawImage(stamp, 0, 0, sw, sh, px - s / 2, py - s / 2, s, s); bbAdd(px, py, s / 2 + 1); }
  }
  function bufBegin() {
    const g = wctx('buf');
    if (R.bufSaved) { g.restore(); R.bufSaved = false; }
    g.setTransform(1, 0, 0, 1, 0, 0); g.globalAlpha = 1; g.globalCompositeOperation = 'source-over';
    g.clearRect(0, 0, S.doc.w, S.doc.h);
    g.save(); R.bufSaved = true;
    if (S.sel) g.clip(S.sel.path, S.sel.rule);
    return g;
  }
  function bufEnd() { const g = W.buf && W.buf._ctx; if (g && R.bufSaved) { g.restore(); R.bufSaved = false; } }
  function symPoints(x, y) {
    const d = S.doc, m = S.symmetry, pts = [[x, y]];
    if (m === 'x' || m === 'both') pts.push([d.w - x, y]);
    if (m === 'y' || m === 'both') pts.push([x, d.h - y]);
    if (m === 'both') pts.push([d.w - x, d.h - y]);
    if (m === 'radial') { // kaleidoscope: copies turned around the middle of the canvas
      const cx = d.w / 2, cy = d.h / 2, n = clamp(S.symCount || 6, 2, 24);
      for (let k = 1; k < n; k++) { const t = (k / n) * Math.PI * 2, c = Math.cos(t), s2 = Math.sin(t); pts.push([cx + (x - cx) * c - (y - cy) * s2, cy + (x - cx) * s2 + (y - cy) * c]); }
    }
    return pts;
  }
  function bbAdd(x, y, r) {
    if (!BB) BB = { x0: x - r, y0: y - r, x1: x + r, y1: y + r };
    else { BB.x0 = Math.min(BB.x0, x - r); BB.y0 = Math.min(BB.y0, y - r); BB.x1 = Math.max(BB.x1, x + r); BB.y1 = Math.max(BB.y1, y + r); }
  }
  const bbRect = () => (BB ? { x: BB.x0 - 2, y: BB.y0 - 2, w: BB.x1 - BB.x0 + 4, h: BB.y1 - BB.y0 + 4 } : null);
  function drawStampAt(g, x, y, f, idx, pr) {
    const s = Math.max(0.6, STAMP_O.size * f);
    g.globalAlpha = STAMP_O.flow;
    if (STAMP_O.clone) { // copy pixels from the source spot through the round brush tip
      const tg = CLN.tg;
      tg.globalCompositeOperation = 'source-over'; tg.clearRect(0, 0, CLN.tmp.width, CLN.tmp.height); tg.drawImage(STAMP, 0, 0, s, s);
      tg.globalCompositeOperation = 'source-in'; tg.drawImage(CLN.src, x + CLN.dx - s / 2, y + CLN.dy - s / 2, s, s, 0, 0, s, s);
      g.drawImage(CLN.tmp, 0, 0, s, s, x - s / 2, y - s / 2, s, s); bbAdd(x, y, s / 2 + 1);
      return;
    }
    if (STAMP_O.pixel) { // pixel art: whole pixels only, never blurry
      const n = Math.max(1, Math.round(s));
      for (const [px, py] of symPoints(x, y)) { const qx = Math.round(px - n / 2), qy = Math.round(py - n / 2); g.drawImage(STAMP, 0, 0, STAMP.width, STAMP.height, qx, qy, n, n); bbAdd(qx + n / 2, qy + n / 2, n / 2 + 1); }
      return;
    }
    if (STAMP_O.scatter) { // spray can: tiny dots scattered inside the brush circle
      const rr = s / 2, dot = Math.max(1, s / 22), cnt = clamp(Math.round(s / 3), 4, 60), rnd = SPRAY_RND;
      g.globalAlpha = 1;
      for (const [px, py] of symPoints(x, y)) {
        for (let k = 0; k < cnt; k++) { const t = rnd() * Math.PI * 2, q = Math.sqrt(rnd()) * rr; g.drawImage(STAMP, px + Math.cos(t) * q - dot / 2, py + Math.sin(t) * q - dot / 2, dot, dot); }
        bbAdd(px, py, rr + dot + 1);
      }
      return;
    }
    if (STAMP_O.dyn) { drawDynStamp(g, x, y, s, idx || 0, pr); return; }
    for (const [px, py] of symPoints(x, y)) { g.drawImage(STAMP, px - s / 2, py - s / 2, s, s); bbAdd(px, py, s / 2 + 1); }
  }
  // Crayon: a paper grain stays put on the canvas and shows through the stroke (like Krita's textured brushes)
  let GRAIN = null;
  function grainPattern(g) {
    if (!GRAIN) {
      const n = 128; GRAIN = mkCanvas(n, n); const gg = GRAIN.getContext('2d'), img = gg.createImageData(n, n), r = rng(7);
      for (let k = 0; k < n * n; k++) { const v = r(), v2 = r(); const a = v > 0.5 ? ((v - 0.5) / 0.5) * 230 : 0; img.data[k * 4 + 3] = Math.max(a, v2 > 0.97 ? 255 : 0); }
      gg.putImageData(img, 0, 0);
    }
    return g.createPattern(GRAIN, 'repeat');
  }
  function grainBuf() {
    const d = S.doc, t = wctx('grainBuf'); t.globalCompositeOperation = 'source-over'; t.globalAlpha = 1;
    t.clearRect(0, 0, d.w, d.h); t.drawImage(work('buf'), 0, 0);
    t.globalCompositeOperation = 'destination-out'; t.fillStyle = grainPattern(t); t.fillRect(0, 0, d.w, d.h); t.globalCompositeOperation = 'source-over';
    return W.grainBuf;
  }
  const SPRAY_RND = (() => { let a = 12345; return () => { a = (a * 1103515245 + 12345) & 0x7fffffff; return a / 0x7fffffff; }; })();
  const CLN = { tmp: null, tg: null, src: null, dx: 0, dy: 0 };
  const ease = (t) => t * t * (3 - 2 * t);
  const taperLen = (o, total) => Math.min(clamp(o.size * 3, 6, 140), total * 0.45);
  const taperF = (d, tl) => (tl <= 0 ? 1 : 0.15 + 0.85 * ease(Math.min(1, d / tl)));
  function prepStamp(o) {
    STAMP_O = o; BB = null;
    STAMP = o.scatter ? makeStamp(8, 1, o.color) : makeStamp(o.square ? Math.max(1, Math.round(o.size)) : o.size, o.hardness, o.color, { square: o.square });
    if (o.clone) { const n = Math.ceil(o.size) + 2; if (!CLN.tmp || CLN.tmp.width < n) { CLN.tmp = mkCanvas(n, n); CLN.tg = CLN.tmp.getContext('2d'); } }
    DYN.mask = null;
    if (o.dyn && (o.dyn.wet > 0 || o.dyn.hueJit > 0) && !o.scatter) { // a colorless copy of the tip, re-colored for every dab
      DYN.mask = makeStamp(o.square ? Math.max(1, Math.round(o.size)) : o.size, o.hardness, '#000000', { square: o.square });
      if (!DYN.tmp || DYN.tmp.width !== DYN.mask.width || DYN.tmp.height !== DYN.mask.height) { DYN.tmp = mkCanvas(DYN.mask.width, DYN.mask.height); DYN.tg = DYN.tmp.getContext('2d'); }
    }
  }

  // ------------------------------------------------------------------
  // Ruler (like FlipaClip): a guide you place on the canvas. While it is on, Draw and Eraser
  // strokes follow it — a straight line, a circle / oval, a box or a triangle.
  // ------------------------------------------------------------------
  const RULER_TYPES = [
    { v: 'line', label: 'Line', icon: 'fa-slash', tip: 'Line ruler|Your strokes follow a straight line (it keeps going past the dots, like a real ruler)' },
    { v: 'circle', label: 'Circle', icon: 'fa-regular fa-circle', tip: 'Circle ruler|Your strokes follow a circle or an oval' },
    { v: 'box', label: 'Box', icon: 'fa-regular fa-square', tip: 'Box ruler|Your strokes follow the sides of a box' },
    { v: 'triangle', label: 'Triangle', icon: 'fa-caret-up', tip: 'Triangle ruler|Your strokes follow the sides of a triangle' },
  ];
  const RULER_TOOLS = ['brush', 'eraser'];
  const RULER_COL = '#8b5cf6'; // Paint Studio purple, same as the Move tool's box
  function rulerShown() {
    if (!(S.ruler.on && S.doc && RULER_TOOLS.includes(S.tool))) return false;
    if (S.ruler.doc !== S.doc.id) rulerReset(); // a different canvas: start in its middle
    return true;
  }
  function rulerReset() {
    const d = S.doc, r = S.ruler; if (!d) return;
    const m = Math.min(d.w, d.h);
    r.cx = d.w / 2; r.cy = d.h / 2; r.rot = 0; r.doc = d.id;
    if (r.type === 'line') { r.w = d.w * 0.6; r.h = 0; }
    else if (r.type === 'circle') { r.w = r.h = m * 0.5; }
    else if (r.type === 'box') { r.w = d.w * 0.5; r.h = d.h * 0.5; }
    else { r.w = m * 0.55; r.h = m * 0.5; }
  }
  function setRuler(on) {
    S.ruler.on = !!on;
    if (on && (S.ruler.doc !== S.doc.id || !S.ruler.w)) rulerReset();
    buildContext(); updateHint(); requestRender();
    toast(on ? 'Ruler on — your lines follow it. Drag its dots to move, resize or turn it.' : 'Ruler off');
  }
  function setRulerType(t) {
    const r = S.ruler; if (r.type === t) return;
    if (r.doc !== S.doc.id || !r.w) { r.type = t; rulerReset(); }
    else {
      const big = Math.max(r.w, r.h);
      r.type = t;
      if (t === 'line') { r.w = big; r.h = 0; }
      else if (t === 'circle') { r.w = r.h = r.h > 4 ? Math.min(r.w, r.h) : big * 0.6; }
      else if (r.h < 4) { r.h = big * 0.6; r.w = big * 0.6; }
    }
    try { localStorage.setItem('ctsPaintRulerType', t); } catch (e) { /* ignore */ }
    buildContext(); requestRender();
  }
  // document <-> ruler coordinates (the ruler's middle is 0,0 and it is not turned)
  function rulerLocal(p) {
    const r = S.ruler, c = Math.cos(-r.rot), s = Math.sin(-r.rot), dx = p.x - r.cx, dy = p.y - r.cy;
    return { x: dx * c - dy * s, y: dx * s + dy * c };
  }
  function rulerWorld(x, y) {
    const r = S.ruler, c = Math.cos(r.rot), s = Math.sin(r.rot);
    return { x: r.cx + x * c - y * s, y: r.cy + x * s + y * c };
  }
  function rulerVerts() {
    const r = S.ruler, w = r.w / 2, hh = r.h / 2;
    return r.type === 'triangle' ? [{ x: 0, y: -hh }, { x: w, y: hh }, { x: -w, y: hh }] : [{ x: -w, y: -hh }, { x: w, y: -hh }, { x: w, y: hh }, { x: -w, y: hh }];
  }
  function closestOnSeg(p, a, b) {
    const vx = b.x - a.x, vy = b.y - a.y, l2 = vx * vx + vy * vy || 1;
    const t = clamp(((p.x - a.x) * vx + (p.y - a.y) * vy) / l2, 0, 1);
    return { x: a.x + vx * t, y: a.y + vy * t };
  }
  // the spot on the ruler closest to p (keeps p's pressure & screen position)
  function rulerSnap(p) {
    const r = S.ruler, l = rulerLocal(p); let q;
    if (r.type === 'line') q = { x: l.x, y: 0 };
    else if (r.type === 'circle') {
      const rx = Math.max(1, r.w / 2), ry = Math.max(1, r.h / 2), t = Math.atan2(l.y / ry, l.x / rx);
      q = { x: rx * Math.cos(t), y: ry * Math.sin(t) };
    } else {
      const v = rulerVerts(); let bd = Infinity;
      for (let i = 0; i < v.length; i++) { const c = closestOnSeg(l, v[i], v[(i + 1) % v.length]), d = Math.hypot(c.x - l.x, c.y - l.y); if (d < bd) { bd = d; q = c; } }
    }
    const w = rulerWorld(q.x, q.y);
    return { ...p, x: w.x, y: w.y };
  }
  // follow the ruler between two pointer events too, so circles stay round and corners stay sharp
  function rulerStrokeTo(p) {
    const q = rulerSnap(p), a = DR && DR.rlast;
    if (a) {
      const d = Math.hypot(q.x - a.x, q.y - a.y), n = Math.min(80, Math.floor((d * S.view.zoom) / 3));
      for (let i = 1; i < n; i++) { const t = i / n; strokeMove(rulerSnap({ ...q, x: a.x + (q.x - a.x) * t, y: a.y + (q.y - a.y) * t })); }
    }
    strokeMove(q);
    if (DR) DR.rlast = q;
  }
  function rulerScreen(x, y) { const w = rulerWorld(x, y); return docToScreen(w.x, w.y); }
  function rulerHandles() {
    const r = S.ruler, sc = (q) => docToScreen(q.x, q.y), out = { move: sc({ x: r.cx, y: r.cy }) };
    if (r.type === 'line') { out.endA = sc(rulerWorld(-r.w / 2, 0)); out.endB = sc(rulerWorld(r.w / 2, 0)); return out; }
    const k = r.type === 'circle' ? Math.SQRT1_2 : 1; // the circle's dot sits on the line itself
    out.size = sc(rulerWorld((r.w / 2) * k, (r.h / 2) * k));
    const top = sc(rulerWorld(0, -r.h / 2)), dx = Math.sin(r.rot), dy = -Math.cos(r.rot);
    out.rot = { sx: top.sx + dx * 30, sy: top.sy + dy * 30, mx: top.sx, my: top.sy };
    return out;
  }
  function rulerHit(p) {
    const hs = rulerHandles();
    for (const k of ['endA', 'endB', 'size', 'rot', 'move']) { const q = hs[k]; if (q && Math.hypot(p.sx - q.sx, p.sy - q.sy) < 12) return k; }
    return null;
  }
  function startRulerDrag(p, part) {
    const r = S.ruler;
    DR = { kind: 'ruler', part, start: p, r0: { ...r }, a0: Math.atan2(p.y - r.cy, p.x - r.cx) };
  }
  function rulerDragTo(p, e) {
    const r = S.ruler, r0 = DR.r0, snapA = (a) => (e.shiftKey ? Math.round(a / (Math.PI / 12)) * (Math.PI / 12) : a);
    if (DR.part === 'move') { r.cx = r0.cx + (p.x - DR.start.x); r.cy = r0.cy + (p.y - DR.start.y); }
    else if (DR.part === 'endA' || DR.part === 'endB') { // the other end stays put
      const c = Math.cos(r0.rot), s = Math.sin(r0.rot), k = DR.part === 'endA' ? 1 : -1;
      const fx = r0.cx + (k * r0.w / 2) * c, fy = r0.cy + (k * r0.w / 2) * s; // fixed end
      let a = Math.atan2(p.y - fy, p.x - fx); a = snapA(a);
      const len = Math.max(4, Math.hypot(p.x - fx, p.y - fy));
      const ex = fx + Math.cos(a) * len, ey = fy + Math.sin(a) * len;
      r.cx = (fx + ex) / 2; r.cy = (fy + ey) / 2; r.w = len; r.rot = DR.part === 'endB' ? a : a + Math.PI;
      r.rot = normRot(r.rot);
    } else if (DR.part === 'size') { // the middle stays put
      const c = Math.cos(-r0.rot), s = Math.sin(-r0.rot), dx = p.x - r0.cx, dy = p.y - r0.cy;
      const f = r0.type === 'circle' ? 2 * Math.SQRT2 : 2; // circle: the dot is on the oval, at 45°
      let w = Math.max(4, f * Math.abs(dx * c - dy * s)), hh = Math.max(4, f * Math.abs(dx * s + dy * c));
      if (e.shiftKey) { const k = Math.max(w / Math.max(1, r0.w), hh / Math.max(1, r0.h)); w = Math.max(4, r0.w * k); hh = Math.max(4, r0.h * k); }
      r.w = w; r.h = hh;
    } else if (DR.part === 'rot') {
      let a = r0.rot + Math.atan2(p.y - r0.cy, p.x - r0.cx) - DR.a0;
      a = e.shiftKey ? snapA(a) : snapRot(a, true);
      const q = Math.PI / 2, k = Math.round(a / q); if (!e.shiftKey && Math.abs(a - k * q) < (2 * Math.PI) / 180) a = k * q; // clicks into straight
      r.rot = normRot(a);
    }
    requestRender();
  }
  function drawRuler(g) {
    const r = S.ruler, z = S.view.zoom, c = docToScreen(r.cx, r.cy);
    g.save();
    const trace = () => {
      g.beginPath();
      if (r.type === 'line') {
        const far = (S.doc.w + S.doc.h) * 2, a = rulerScreen(-far, 0), b = rulerScreen(far, 0);
        g.moveTo(a.sx, a.sy); g.lineTo(b.sx, b.sy);
      } else if (r.type === 'circle') g.ellipse(c.sx, c.sy, Math.max(0.5, (r.w / 2) * z), Math.max(0.5, (r.h / 2) * z), r.rot, 0, Math.PI * 2);
      else { rulerVerts().forEach((v, i) => { const q = rulerScreen(v.x, v.y); if (i) g.lineTo(q.sx, q.sy); else g.moveTo(q.sx, q.sy); }); g.closePath(); }
    };
    // same look as the Move tool's box: purple dashed border, square handles, round turn dot on a stem
    const hs = rulerHandles();
    g.lineWidth = 1.5; g.setLineDash([7, 5]);
    if (r.type === 'line') { // the part between the end dots, then the rest of the (endless) line, fainter
      g.globalAlpha = 0.45; trace(); g.strokeStyle = RULER_COL; g.stroke(); g.globalAlpha = 1;
      g.beginPath(); g.moveTo(hs.endA.sx, hs.endA.sy); g.lineTo(hs.endB.sx, hs.endB.sy); g.stroke();
    } else { trace(); g.strokeStyle = RULER_COL; g.stroke(); }
    g.setLineDash([]);
    const sq = (q, rad) => { g.fillStyle = RULER_COL; g.fillRect(Math.round(q.sx - rad), Math.round(q.sy - rad), rad * 2, rad * 2); };
    if (hs.rot) { g.beginPath(); g.moveTo(hs.rot.mx, hs.rot.my); g.lineTo(hs.rot.sx, hs.rot.sy); g.strokeStyle = RULER_COL; g.lineWidth = 2.5; g.stroke(); }
    const dot = (q, rad) => { g.beginPath(); g.arc(q.sx, q.sy, rad, 0, Math.PI * 2); g.fillStyle = RULER_COL; g.fill(); };
    for (const k of ['endA', 'endB', 'size']) if (hs[k]) dot(hs[k], 7);
    if (hs.rot) dot(hs.rot, 7.5);
    // middle: move handle (plain square)
    sq(hs.move, 7);
    g.restore();
  }
  function rulerControls() {
    const grp = h('div', { class: 'ps-ctx-group' },
      toggleBtn('Ruler', 'fa-ruler', S.ruler.on, () => setRuler(!S.ruler.on), 'Ruler (like FlipaClip)|Put a guide on the canvas — a line, circle, box or triangle. While it is on, your strokes follow it. Drag its dots to move, resize or turn it (Shift = steps of 15°).'));
    if (S.ruler.on) {
      grp.appendChild(ctxChips(RULER_TYPES, S.ruler.type, (v) => setRulerType(v)));
      grp.appendChild(ctxBtn(null, 'fa-crosshairs', () => { rulerReset(); requestRender(); }, 'Reset ruler|Put the ruler back in the middle of the canvas'));
    }
    return grp;
  }
  function beginStroke(L, p, kind) {
    const o = brushOptions(kind);
    beforeEdit();
    ST.textBefore = L.text; snapshotLayer(L); rasterizeText(L);
    if (o.clone) {
      const c = S.clone;
      if (!c.aligned || !c.off) c.off = { dx: c.src.x - p.x, dy: c.src.y - p.y };
      CLN.dx = c.off.dx; CLN.dy = c.off.dy;
      if (c.sample === 'all') { const g = wctx('cloneSrc'); g.clearRect(0, 0, S.doc.w, S.doc.h); drawStack(g, { skipRef: true }); CLN.src = W.cloneSrc; }
      else CLN.src = W.pre;
    }
    if (o.fx) { // Blur / Sharpen brush: make the blurred (or sharpened) version of the layer once, then paint it in
      const bb = S.blurBrush, zero = { bright: 0, contrast: 0, sat: 0, vibrance: 0, hue: 0, warmth: 0, shadows: 0, highlights: 0, blur: 0, sharpen: 0, posterize: 0, threshold: 0 };
      const a = bb.mode === 'sharpen' ? { ...zero, sharpen: 100 } : { ...zero, blur: clamp(Math.round(bb.size / 6), 4, 24) };
      adjustCanvas(L.canvas, a, 'fxSrc');
    }
    DYN.seed = (Math.random() * 2147483647) | 0; DYN.wet = null;
    if (o.dyn && o.dyn.wet > 0) { try { DYN.wet = { data: L.ctx.getImageData(0, 0, S.doc.w, S.doc.h).data, w: S.doc.w, h: S.doc.h }; } catch (e) { DYN.wet = null; } }
    prepStamp(o); bufBegin();
    const now = performance.now();
    Object.assign(ST, { active: true, layer: L, o, kind, stamps: [], total: 0, since: 0, last: null, smooth: { x: p.x, y: p.y }, raw: { x: p.x, y: p.y }, moved: false, gotEvent: false,
      pr: p.pr == null ? 1 : p.pr, lastPr: p.pr == null ? 1 : p.pr, usePr: S.brush.pressure && p.pr != null && !o.pixel,
      cols: [], load: null, path: [{ x: p.x, y: p.y }], still: { x: p.sx, y: p.sy }, stillT: now, qs: null, qsTried: false, noSmooth: false });
    LIVE.on = true; LIVE.alpha = o.alpha; LIVE.erase = o.erase; LIVE.tone = !!o.tone; LIVE.fx = !!o.fx; LIVE.grain = !!o.texture; LIVE.behind = false; LIVE.bmode = o.erase ? null : o.bmode || null;
    warnIfOutsideSelection(p);
    stampTo(p);
    liveChanged();
    const tick = () => {
      if (!ST.active) return;
      if (!ST.qs && !ST.gotEvent && ST.o.smoothing > 0 && !ST.noSmooth) smoothStep(1);
      if (!ST.qs && !ST.qsTried && S.brushFx.quickShape && (ST.kind === 'brush' || ST.kind === 'eraser') && performance.now() - ST.stillT > 650 && ST.path.length > 4) tryQuickShape();
      ST.gotEvent = false;
      ST.raf = requestAnimationFrame(tick);
    };
    ST.raf = requestAnimationFrame(tick);
  }
  function smoothK() { return 1 - (ST.o.smoothing / 100) * 0.9; }
  function smoothStep(times) {
    const k = smoothK();
    for (let i = 0; i < times; i++) {
      const dx = ST.raw.x - ST.smooth.x, dy = ST.raw.y - ST.smooth.y;
      if (Math.abs(dx) < 0.05 && Math.abs(dy) < 0.05) break;
      ST.smooth.x += dx * k; ST.smooth.y += dy * k;
      stampTo(ST.smooth);
    }
    liveChanged();
  }
  function strokeMove(p) {
    if (ST.qs) { adjustQuickShape(p); return; }
    if (p.sx != null && Math.hypot(p.sx - ST.still.x, p.sy - ST.still.y) > 4) { ST.still = { x: p.sx, y: p.sy }; ST.stillT = performance.now(); }
    { const lp = ST.path[ST.path.length - 1]; if (Math.hypot(p.x - lp.x, p.y - lp.y) * S.view.zoom > 1.5) ST.path.push({ x: p.x, y: p.y }); }
    ST.raw = { x: p.x, y: p.y }; ST.gotEvent = true; ST.moved = true;
    if (p.pr != null) ST.pr = p.pr;
    if (ST.o.smoothing <= 0 || ST.noSmooth) { ST.smooth = { x: p.x, y: p.y }; stampTo(p); liveChanged(); }
    else smoothStep(1);
  }
  function stampTo(p) {
    const o = ST.o, g = W.buf._ctx, step = Math.max(0.5, o.size * o.spacing);
    if (!ST.last) { ST.last = { x: p.x, y: p.y }; putStamp(g, p.x, p.y, 0, ST.pr); ST.lastPr = ST.pr; return; }
    const dx = p.x - ST.last.x, dy = p.y - ST.last.y, dist = Math.hypot(dx, dy);
    if (dist < 1e-3) return;
    let t = step - ST.since;
    const p0 = ST.lastPr, p1 = ST.pr;
    while (t <= dist) { const k = t / dist; putStamp(g, ST.last.x + dx * k, ST.last.y + dy * k, ST.total + t, p0 + (p1 - p0) * k); t += step; }
    ST.since = dist - (t - step); ST.total += dist; ST.last = { x: p.x, y: p.y }; ST.lastPr = p1;
  }
  // pen pressure (drawing tablet / pen screen): pressing lightly makes a thinner line
  const pressF = (pr) => (ST.usePr ? 0.12 + 0.88 * clamp(pr, 0, 1) : 1);
  function putStamp(g, x, y, dist, pr) {
    const idx = ST.stamps.length / 4;
    ST.stamps.push(x, y, dist, pr == null ? 1 : pr);
    const f = (ST.o.taper ? taperF(dist, clamp(ST.o.size * 3, 6, 140)) : 1) * (ST.o.dyn && ST.o.dyn.prOpacity ? 1 : pressF(pr));
    drawStampAt(g, x, y, f, idx, pr);
  }
  function endStroke() {
    if (!ST.active) return;
    cancelAnimationFrame(ST.raf);
    const o = ST.o, L = ST.layer;
    if (ST.qs) { // QuickShape: the snapped shape is already in the buffer
      ST.active = false; DYN.wet = null;
      commitBuffer(L, o.alpha, o.erase);
      recordPixelEdit(L, bbRect(), 'QuickShape: ' + ST.qs.name, ST.textBefore);
      if (!o.erase) addRecent(S.color);
      return;
    }
    if (o.smoothing > 0) { for (let i = 0; i < 80; i++) { const before = ST.total; smoothStep(1); if (ST.total - before < 0.3) break; } stampTo(ST.raw); }
    if (o.taper && ST.total > 2) {
      const g = bufBegin(); BB = null; const tl = taperLen(o, ST.total), st = ST.stamps;
      for (let i = 0; i < st.length; i += 4) drawStampAt(g, st[i], st[i + 1], taperF(st[i + 2], tl) * taperF(ST.total - st[i + 2], tl) * (o.dyn && o.dyn.prOpacity ? 1 : pressF(st[i + 3])), i / 4, st[i + 3]);
    }
    ST.active = false; DYN.wet = null;
    commitBuffer(L, o.alpha, o.erase);
    recordPixelEdit(L, bbRect(), o.erase ? 'Erase' : o.clone ? 'Clone' : o.fx ? (S.blurBrush.mode === 'sharpen' ? 'Sharpen' : 'Blur') : o.tone ? (o.color === '#ffffff' ? 'Lighten' : 'Darken') : 'Brush stroke', ST.textBefore);
    if (!o.erase && !o.clone && !o.tone && !o.fx) addRecent(S.color);
  }
  // ---- QuickShape (Procreate / Adobe Fresco): draw a shape and hold still at the end —
  // the wobbly stroke snaps into a clean line, circle, ellipse, rectangle, triangle or polygon.
  // Keep holding and move to resize it; let go to keep it.
  function resamplePath(pts, n) {
    let len = 0; for (let i = 1; i < pts.length; i++) len += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
    if (len <= 0) return pts.slice();
    const step = len / (n - 1), out = [{ ...pts[0] }]; let acc = 0, next = step;
    for (let i = 1; i < pts.length && out.length < n; i++) {
      const a = pts[i - 1], b = pts[i], l = Math.hypot(b.x - a.x, b.y - a.y);
      while (l > 0 && next <= acc + l && out.length < n) { const k = (next - acc) / l; out.push({ x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k }); next += step; }
      acc += l;
    }
    while (out.length < n) out.push({ ...pts[pts.length - 1] });
    return out;
  }
  function rdp(pts, eps) {
    if (pts.length < 3) return pts.slice();
    const a = pts[0], b = pts[pts.length - 1]; let best = -1, bd = 0;
    for (let i = 1; i < pts.length - 1; i++) { const dd = Math.sqrt(segDist2(pts[i], a, b)); if (dd > bd) { bd = dd; best = i; } }
    if (bd <= eps) return [a, b];
    const l = rdp(pts.slice(0, best + 1), eps), r = rdp(pts.slice(best), eps);
    return l.slice(0, -1).concat(r);
  }
  function recognizeShape(raw) {
    if (raw.length < 4) return null;
    const pts = resamplePath(raw, 96), bb = boxOf(raw), diag = Math.hypot(bb.w, bb.h);
    if (diag * S.view.zoom < 24) return null;
    let len = 0; for (let i = 1; i < pts.length; i++) len += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
    const a = raw[0], b = raw[raw.length - 1], chord = Math.hypot(b.x - a.x, b.y - a.y);
    // straight line
    let maxDev = 0; for (const q of pts) maxDev = Math.max(maxDev, Math.sqrt(segDist2(q, a, b)));
    if (chord > len * 0.8 && maxDev < Math.max(2 / S.view.zoom, chord * 0.07)) return { name: 'Line', kind: 'line', pts: [{ ...a }, { ...b }], closed: false };
    const closed = chord < Math.max(len * 0.16, 14 / S.view.zoom);
    if (closed) {
      // corners first (a hand-drawn square should stay a square, not become a circle)
      const far = pts.reduce((m, q, i) => (Math.hypot(q.x - pts[0].x, q.y - pts[0].y) > Math.hypot(pts[m].x - pts[0].x, pts[m].y - pts[0].y) ? i : m), 0);
      const eps = diag * 0.055;
      const ring = rdp(pts.slice(0, far + 1), eps).slice(0, -1).concat(rdp(pts.slice(far).concat([pts[0]]), eps).slice(0, -1));
      // merge corners that ended up very close together
      const corners = [];
      for (const q of ring) if (!corners.some((c) => Math.hypot(c.x - q.x, c.y - q.y) < diag * 0.12)) corners.push(q);
      // ellipse fit (principal axes)
      let cx = 0, cy = 0; for (const q of pts) { cx += q.x; cy += q.y; } cx /= pts.length; cy /= pts.length;
      let sxx = 0, syy = 0, sxy = 0; for (const q of pts) { const dx = q.x - cx, dy = q.y - cy; sxx += dx * dx; syy += dy * dy; sxy += dx * dy; }
      let th = 0.5 * Math.atan2(2 * sxy, sxx - syy);
      const ct = Math.cos(th), st = Math.sin(th);
      let su = 0, sv = 0; const uv = pts.map((q) => { const dx = q.x - cx, dy = q.y - cy, u = dx * ct + dy * st, v = -dx * st + dy * ct; su += u * u; sv += v * v; return [u, v]; });
      let ra = Math.sqrt((2 * su) / pts.length), rb = Math.sqrt((2 * sv) / pts.length);
      let err = 0; for (const [u, v] of uv) err += Math.abs(Math.sqrt((u / ra) ** 2 + (v / rb) ** 2) - 1); err /= uv.length;
      if (corners.length >= 3 && corners.length <= 5 && err > 0.07) {
        if (corners.length === 4) { // nearly square corners → a clean rectangle
          const ang = (p, q, r) => { const v1x = p.x - q.x, v1y = p.y - q.y, v2x = r.x - q.x, v2y = r.y - q.y; return Math.abs((Math.atan2(v1x * v2y - v1y * v2x, v1x * v2x + v1y * v2y) * 180) / Math.PI); };
          const right = corners.every((q, i) => Math.abs(ang(corners[(i + 3) % 4], q, corners[(i + 1) % 4]) - 90) < 22);
          if (right) {
            let rt = Math.atan2(corners[1].y - corners[0].y, corners[1].x - corners[0].x);
            rt = ((rt % (Math.PI / 2)) + Math.PI / 2) % (Math.PI / 2); if (rt > Math.PI / 4) rt -= Math.PI / 2;
            if (Math.abs(rt) < (10 * Math.PI) / 180) rt = 0;
            const c2 = Math.cos(rt), s2 = Math.sin(rt);
            let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
            for (const q of corners) { const u = (q.x - cx) * c2 + (q.y - cy) * s2, v = -(q.x - cx) * s2 + (q.y - cy) * c2; u0 = Math.min(u0, u); u1 = Math.max(u1, u); v0 = Math.min(v0, v); v1 = Math.max(v1, v); }
            const toW = (u, v) => ({ x: cx + u * c2 - v * s2, y: cy + u * s2 + v * c2 });
            const r = [toW(u0, v0), toW(u1, v0), toW(u1, v1), toW(u0, v1)];
            const sq = Math.abs((u1 - u0) - (v1 - v0)) < Math.max(u1 - u0, v1 - v0) * 0.1;
            return { name: sq ? 'Square' : 'Rectangle', kind: 'poly', pts: [...r, { ...r[0] }], closed: true, c: { x: cx, y: cy } };
          }
        }
        return { name: corners.length === 3 ? 'Triangle' : corners.length === 4 ? 'Four-sided shape' : 'Pentagon', kind: 'poly', pts: [...corners, { ...corners[0] }], closed: true, c: { x: cx, y: cy } };
      }
      if (err < 0.16) {
        const circle = Math.min(ra, rb) / Math.max(ra, rb) > 0.84;
        if (circle) { ra = rb = (ra + rb) / 2; th = 0; } else { const deg = (th * 180) / Math.PI; for (const sn of [-90, 0, 90]) if (Math.abs(deg - sn) < 8) th = (sn * Math.PI) / 180; }
        const out = [], n = 120, c3 = Math.cos(th), s3 = Math.sin(th);
        for (let i = 0; i <= n; i++) { const t = (i / n) * Math.PI * 2, u = Math.cos(t) * ra, v = Math.sin(t) * rb; out.push({ x: cx + u * c3 - v * s3, y: cy + u * s3 + v * c3 }); }
        return { name: circle ? 'Circle' : 'Ellipse', kind: 'poly', pts: out, closed: true, c: { x: cx, y: cy } };
      }
      return null;
    }
    // open stroke made of a few straight parts → a clean polyline
    const v = rdp(pts, diag * 0.05);
    if (v.length >= 3 && v.length <= 5) return { name: 'Polyline', kind: 'poly', pts: v, closed: false, c: { x: (bb.x + bb.w / 2), y: (bb.y + bb.h / 2) } };
    // gentle curve → a clean arc through start, middle and end
    const m = pts[Math.floor(pts.length / 2)], ax = a.x, ay = a.y, bx = m.x, by = m.y, cx2 = b.x, cy2 = b.y;
    const dd = 2 * (ax * (by - cy2) + bx * (cy2 - ay) + cx2 * (ay - by));
    if (Math.abs(dd) > 1e-6) {
      const ux = ((ax * ax + ay * ay) * (by - cy2) + (bx * bx + by * by) * (cy2 - ay) + (cx2 * cx2 + cy2 * cy2) * (ay - by)) / dd;
      const uy = ((ax * ax + ay * ay) * (cx2 - bx) + (bx * bx + by * by) * (ax - cx2) + (cx2 * cx2 + cy2 * cy2) * (bx - ax)) / dd;
      const R0 = Math.hypot(ax - ux, ay - uy);
      let e2 = 0; for (const q of pts) e2 = Math.max(e2, Math.abs(Math.hypot(q.x - ux, q.y - uy) - R0));
      if (R0 < diag * 4 && e2 < Math.max(3 / S.view.zoom, R0 * 0.08)) {
        let t0 = Math.atan2(ay - uy, ax - ux), t1 = Math.atan2(by - uy, bx - ux), t2 = Math.atan2(cy2 - uy, cx2 - ux);
        const norm = (t) => ((t - t0) % (Math.PI * 2) + Math.PI * 2) % (Math.PI * 2);
        let sweep = norm(t2); if (norm(t1) > sweep) sweep -= Math.PI * 2;
        const out = [], n = 80; for (let i = 0; i <= n; i++) { const t = t0 + (sweep * i) / n; out.push({ x: ux + Math.cos(t) * R0, y: uy + Math.sin(t) * R0 }); }
        return { name: 'Arc', kind: 'poly', pts: out, closed: false, c: { x: ux, y: uy } };
      }
    }
    return null;
  }
  function stampShape(shape) { stampPolyline(shape.pts, shape.closed ? { ...ST.o, taper: false } : ST.o); }
  function tryQuickShape() {
    ST.qsTried = true;
    let shape = null;
    try { shape = recognizeShape(ST.path.concat([{ ...ST.raw }])); } catch (e) { shape = null; }
    if (!shape) return;
    ST.qs = shape; ST.qs.base = shape.pts.map((q) => ({ ...q })); ST.qs.grab = { ...ST.raw };
    stampShape(shape); liveChanged();
    toast(`QuickShape: ${shape.name} — keep holding and move to resize, let go to keep it`);
  }
  function adjustQuickShape(p) {
    const q = ST.qs;
    if (q.kind === 'line') { q.pts = [q.base[0], { x: p.x, y: p.y }]; }
    else {
      const c = q.c, d0 = Math.hypot(q.grab.x - c.x, q.grab.y - c.y) || 1, k = clamp(Math.hypot(p.x - c.x, p.y - c.y) / d0, 0.05, 20);
      q.pts = q.base.map((v) => ({ x: c.x + (v.x - c.x) * k, y: c.y + (v.y - c.y) * k }));
    }
    stampShape(q); liveChanged();
  }
  // ---- Smudge (Krita / Photoshop / ibisPaint): drags the paint along like a wet finger ----
  const SM = { active: false };
  function beginSmudge(L, p) {
    beforeEdit(); SM.textBefore = L.text; snapshotLayer(L); rasterizeText(L);
    const sz = clamp(Math.round(S.smudge.size), 3, 300);
    Object.assign(SM, { active: true, layer: L, size: sz, last: { x: p.x, y: p.y }, since: 0 });
    SM.carry = mkCanvas(sz, sz); SM.cg = SM.carry.getContext('2d');
    SM.mix = mkCanvas(sz, sz); SM.mg = SM.mix.getContext('2d');
    SM.tmp = mkCanvas(sz, sz); SM.tg = SM.tmp.getContext('2d');
    SM.tip = makeStamp(sz, 0.3, '#000000');
    BB = null;
    SM.cg.drawImage(L.canvas, p.x - sz / 2, p.y - sz / 2, sz, sz, 0, 0, sz, sz);
    warnIfOutsideSelection(p);
  }
  function smudgeDab(x0, y0) {
    const L = SM.layer, sz = SM.size, x = Math.round(x0 - sz / 2), y = Math.round(y0 - sz / 2), k = clamp(S.smudge.strength / 100, 0.05, 0.98);
    // 1) put the carried paint down through a soft round tip
    const tg = SM.tg; tg.globalCompositeOperation = 'source-over'; tg.clearRect(0, 0, sz, sz); tg.drawImage(SM.carry, 0, 0);
    tg.globalCompositeOperation = 'destination-in'; tg.drawImage(SM.tip, 0, 0, sz, sz); tg.globalCompositeOperation = 'source-over';
    const g = L.ctx; g.save();
    if (S.sel) g.clip(S.sel.path, S.sel.rule);
    g.globalAlpha = k; g.globalCompositeOperation = L.alphaLock ? 'source-atop' : 'source-over'; g.drawImage(SM.tmp, x, y); g.restore();
    // 2) pick up a mix of what is carried and what is here now
    const mg = SM.mg; mg.globalCompositeOperation = 'source-over'; mg.globalAlpha = 1; mg.clearRect(0, 0, sz, sz);
    mg.globalAlpha = k; mg.drawImage(SM.carry, 0, 0);
    mg.globalCompositeOperation = 'lighter'; mg.globalAlpha = 1 - k; mg.drawImage(L.canvas, x, y, sz, sz, 0, 0, sz, sz);
    mg.globalCompositeOperation = 'source-over'; mg.globalAlpha = 1;
    SM.cg.clearRect(0, 0, sz, sz); SM.cg.drawImage(SM.mix, 0, 0);
    bbAdd(x0, y0, sz / 2 + 2);
  }
  function smudgeTo(p) {
    if (!SM.active) return;
    const step = Math.max(1, SM.size * 0.1), a = SM.last, dx = p.x - a.x, dy = p.y - a.y, dist = Math.hypot(dx, dy);
    if (dist < 0.5) return;
    let t = step - SM.since;
    while (t <= dist) { const k = t / dist; smudgeDab(a.x + dx * k, a.y + dy * k); t += step; }
    SM.since = dist - (t - step); SM.last = { x: p.x, y: p.y };
    SM.layer.version++; liveChanged();
  }
  function endSmudge() {
    if (!SM.active) return;
    SM.active = false; const L = SM.layer;
    bumpLayer(L); if (BB) recordPixelEdit(L, bbRect(), 'Smudge', SM.textBefore);
    SM.carry = SM.mix = SM.tmp = SM.tip = null;
  }
  // ---- Liquify (Procreate / Adobe Fresco / ibisPaint / Krita): push, twirl, pinch and bloat the pixels
  // like they are made of soft clay. "Restore" paints the layer back to how it was before you liquified it.
  const LQ = { active: false, base: null, baseLayer: null, baseVer: -1 };
  function beginLiquify(L, p) {
    beforeEdit(); LQ.textBefore = L.text; snapshotLayer(L); rasterizeText(L);
    const d = S.doc;
    let img; try { img = L.ctx.getImageData(0, 0, d.w, d.h); } catch (e) { toast('Liquify could not read this layer'); return false; }
    if (LQ.baseLayer !== L || LQ.baseVer !== L.version || !LQ.base || LQ.base.length !== img.data.length) { LQ.base = new Uint8ClampedArray(img.data); LQ.baseLayer = L; }
    let mask = null;
    if (S.sel) { try { mask = selMask().getContext('2d').getImageData(0, 0, d.w, d.h).data; } catch (e) { mask = null; } }
    BB = null;
    Object.assign(LQ, { active: true, layer: L, img, mask, last: { x: p.x, y: p.y }, cur: { x: p.x, y: p.y }, since: 0, dirty: null, t0: performance.now(), tLast: performance.now() });
    warnIfOutsideSelection(p);
    if (S.liquify.mode !== 'push') liquifyDab(p.x, p.y, 0, 0, 1);
    const tick = () => { // twirl / pinch / bloat / restore keep working while you hold still
      if (!LQ.active) return;
      const now = performance.now(), dt = Math.min(3, (now - LQ.tLast) / 16.7); LQ.tLast = now;
      if (S.liquify.mode !== 'push') { liquifyDab(LQ.cur.x, LQ.cur.y, 0, 0, dt); liquifyFlush(); }
      LQ.raf = requestAnimationFrame(tick);
    };
    LQ.raf = requestAnimationFrame(tick);
    return true;
  }
  function liquifyDab(cx, cy, mx, my, amount) {
    const o = S.liquify, d = S.doc, w = d.w, hh = d.h, R0 = Math.max(2, o.size / 2), k = (o.strength / 100) * amount;
    const x0 = Math.max(0, Math.floor(cx - R0)), y0 = Math.max(0, Math.floor(cy - R0)), x1 = Math.min(w - 1, Math.ceil(cx + R0)), y1 = Math.min(hh - 1, Math.ceil(cy + R0));
    if (x1 < x0 || y1 < y0) return;
    const data = LQ.img.data, base = LQ.base, mask = LQ.mask, mode = o.mode;
    // sample from a copy (premultiplied) of the area around the brush so pixels don't read their own new values
    const pad = Math.ceil(R0 * 0.6) + 2, sx0 = Math.max(0, x0 - pad), sy0 = Math.max(0, y0 - pad), sx1 = Math.min(w - 1, x1 + pad), sy1 = Math.min(hh - 1, y1 + pad);
    const sw = sx1 - sx0 + 1, sh = sy1 - sy0 + 1, src = new Float32Array(sw * sh * 4);
    for (let y = 0; y < sh; y++) for (let x = 0; x < sw; x++) {
      const i = ((y + sy0) * w + x + sx0) * 4, j = (y * sw + x) * 4, a = data[i + 3] / 255;
      src[j] = data[i] * a; src[j + 1] = data[i + 1] * a; src[j + 2] = data[i + 2] * a; src[j + 3] = data[i + 3];
    }
    const samp = (fx, fy, out) => {
      fx = clamp(fx - sx0, 0, sw - 1.001); fy = clamp(fy - sy0, 0, sh - 1.001);
      const ix = fx | 0, iy = fy | 0, tx = fx - ix, ty = fy - iy, i00 = (iy * sw + ix) * 4, i10 = i00 + 4, i01 = i00 + sw * 4, i11 = i01 + 4;
      for (let c = 0; c < 4; c++) out[c] = (src[i00 + c] * (1 - tx) + src[i10 + c] * tx) * (1 - ty) + (src[i01 + c] * (1 - tx) + src[i11 + c] * tx) * ty;
    };
    const px = [0, 0, 0, 0], R2 = R0 * R0;
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      const dx = x + 0.5 - cx, dy = y + 0.5 - cy, d2 = dx * dx + dy * dy; if (d2 >= R2) continue;
      const i = (y * w + x) * 4;
      let f = 1 - d2 / R2; f *= f;
      if (mask) f *= mask[i + 3] / 255;
      if (f <= 0.001) continue;
      if (mode === 'restore') {
        const t = Math.min(1, f * k * 0.25);
        for (let c = 0; c < 4; c++) data[i + c] = data[i + c] + (base[i + c] - data[i + c]) * t;
        continue;
      }
      let fx, fy;
      if (mode === 'push') { fx = x - mx * f * k; fy = y - my * f * k; }
      else if (mode === 'twirl' || mode === 'twirlL') {
        const th = (mode === 'twirl' ? -1 : 1) * 0.09 * k * f, c = Math.cos(th), s2 = Math.sin(th);
        fx = cx + dx * c - dy * s2 - 0.5; fy = cy + dx * s2 + dy * c - 0.5;
      } else { // pinch pulls toward the middle, bloat pushes out
        const sc = mode === 'pinch' ? 1 + 0.06 * k * f : 1 - 0.06 * k * f;
        fx = cx + dx * sc - 0.5; fy = cy + dy * sc - 0.5;
      }
      samp(fx, fy, px);
      const a = px[3];
      if (a < 0.5) { data[i] = data[i + 1] = data[i + 2] = data[i + 3] = 0; continue; }
      const ia = 255 / a; data[i] = px[0] * ia; data[i + 1] = px[1] * ia; data[i + 2] = px[2] * ia; data[i + 3] = a;
    }
    bbAdd(cx, cy, R0 + 1);
    const r = { x0, y0, x1, y1 };
    LQ.dirty = LQ.dirty ? { x0: Math.min(LQ.dirty.x0, x0), y0: Math.min(LQ.dirty.y0, y0), x1: Math.max(LQ.dirty.x1, x1), y1: Math.max(LQ.dirty.y1, y1) } : r;
  }
  function liquifyFlush() {
    const r = LQ.dirty; if (!r || !LQ.active) return;
    LQ.layer.ctx.putImageData(LQ.img, 0, 0, r.x0, r.y0, r.x1 - r.x0 + 1, r.y1 - r.y0 + 1);
    LQ.dirty = null; LQ.layer.version++; liveChanged();
  }
  function liquifyTo(p) {
    if (!LQ.active) return;
    LQ.cur = { x: p.x, y: p.y };
    if (S.liquify.mode !== 'push') return;
    const step = Math.max(1, S.liquify.size * 0.08), a = LQ.last, dx = p.x - a.x, dy = p.y - a.y, dist = Math.hypot(dx, dy);
    if (dist < 0.5) return;
    let t = step - LQ.since;
    const mx = (dx / dist) * step, my = (dy / dist) * step;
    while (t <= dist) { const k = t / dist; liquifyDab(a.x + dx * k, a.y + dy * k, mx, my, 1); t += step; }
    LQ.since = dist - (t - step); LQ.last = { x: p.x, y: p.y };
    liquifyFlush();
  }
  function endLiquify() {
    if (!LQ.active) return;
    cancelAnimationFrame(LQ.raf); liquifyFlush();
    LQ.active = false; const L = LQ.layer; LQ.img = null; LQ.mask = null;
    bumpLayer(L); if (BB) recordPixelEdit(L, bbRect(), 'Liquify', LQ.textBefore);
    LQ.baseVer = L.version;
  }
  function commitBuffer(L, alpha, erase, ring) {
    const tone = LIVE.tone;
    if (S.sel) { const bg = W.buf._ctx; bg.save(); bg.setTransform(1, 0, 0, 1, 0, 0); bg.globalAlpha = 1; bg.globalCompositeOperation = 'destination-in'; bg.drawImage(selMask(), 0, 0); bg.restore(); }
    if (tone) {
      const d = S.doc, t = wctx('tone'); t.clearRect(0, 0, d.w, d.h); t.drawImage(L.canvas, 0, 0);
      t.globalAlpha = alpha; t.globalCompositeOperation = 'soft-light'; t.drawImage(W.buf, 0, 0);
      t.globalAlpha = 1; t.globalCompositeOperation = 'destination-in'; t.drawImage(L.canvas, 0, 0); t.globalCompositeOperation = 'source-over';
      L.ctx.clearRect(0, 0, d.w, d.h); L.ctx.drawImage(W.tone, 0, 0);
    } else if (LIVE.fx) {
      drawFxThroughBuffer(L.ctx, alpha);
    } else if (LIVE.bmode && !erase && !LIVE.behind) {
      const d = S.doc, t = wctx('tone'); t.globalAlpha = 1; t.globalCompositeOperation = 'source-over'; t.clearRect(0, 0, d.w, d.h); t.drawImage(L.canvas, 0, 0);
      blendDraw(t, LIVE.grain ? grainBuf() : W.buf, alpha, LIVE.bmode);
      if (L.alphaLock) { t.globalCompositeOperation = 'destination-in'; t.drawImage(L.canvas, 0, 0); t.globalCompositeOperation = 'source-over'; }
      L.ctx.clearRect(0, 0, d.w, d.h); L.ctx.drawImage(W.tone, 0, 0);
    } else {
      const g = L.ctx; g.save(); g.globalAlpha = alpha;
      g.globalCompositeOperation = erase ? 'destination-out' : (L.alphaLock ? 'source-atop' : (LIVE.behind ? 'destination-over' : 'source-over'));
      g.drawImage(LIVE.grain ? grainBuf() : W.buf, 0, 0);
      if (ring && !L.alphaLock && !erase) { g.globalCompositeOperation = 'destination-over'; g.drawImage(W.buf2, 0, 0); }
      g.restore();
    }
    bufEnd(); LIVE.on = false; LIVE.tone = false; LIVE.behind = false; LIVE.fx = false; LIVE.grain = false; LIVE.bmode = null; bumpLayer(L);
  }
  function warnIfOutsideSelection(p) {
    if (!S.sel || S.selWarned) return false;
    const g = selMask().getContext('2d');
    const x = Math.floor(p.x), y = Math.floor(p.y);
    if (x < 0 || y < 0 || x >= S.doc.w || y >= S.doc.h) return false;
    try {
      if (g.getImageData(x, y, 1, 1).data[3] === 0) { S.selWarned = true; toast('You have a selection — you can only paint inside it. Press Ctrl+D to deselect.'); return true; }
    } catch (e) { /* ignore */ }
    return false;
  }
  // Stamp a whole polyline at once (line & curve tools)
  function stampPolyline(pts, o) {
    const g = bufBegin(); prepStamp(o);
    let total = 0; for (let i = 1; i < pts.length; i++) total += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
    const tl = o.taper ? taperLen(o, total) : 0, step = Math.max(0.5, o.size * o.spacing);
    const f = (dd) => (o.taper && total > 2 ? taperF(dd, tl) * taperF(total - dd, tl) : 1);
    if (total < 0.5) { drawStampAt(g, pts[0].x, pts[0].y, 1, 0, 1); return; }
    let next = 0, acc = 0, n = 0;
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1], b = pts[i], len = Math.hypot(b.x - a.x, b.y - a.y);
      if (len <= 0) continue;
      while (next <= acc + len) { const k = (next - acc) / len; drawStampAt(g, a.x + (b.x - a.x) * k, a.y + (b.y - a.y) * k, f(next), n++, 1); next += step; }
      acc += len;
    }
  }

  // ------------------------------------------------------------------
  // Fill (with tolerance & gap closing)
  // ------------------------------------------------------------------
  function dilate(src, w, hh, r) {
    if (r <= 0) return src;
    const tmp = new Uint8Array(w * hh), out = new Uint8Array(w * hh);
    for (let y = 0; y < hh; y++) {
      const o = y * w; let c = 0;
      for (let x = 0; x < Math.min(r, w); x++) c += src[o + x];
      for (let x = 0; x < w; x++) { if (x + r < w) c += src[o + x + r]; if (x - r - 1 >= 0) c -= src[o + x - r - 1]; tmp[o + x] = c > 0 ? 1 : 0; }
    }
    for (let x = 0; x < w; x++) {
      let c = 0;
      for (let y = 0; y < Math.min(r, hh); y++) c += tmp[y * w + x];
      for (let y = 0; y < hh; y++) { if (y + r < hh) c += tmp[(y + r) * w + x]; if (y - r - 1 >= 0) c -= tmp[(y - r - 1) * w + x]; out[y * w + x] = c > 0 ? 1 : 0; }
    }
    return out;
  }
  function flood(pass, w, hh, sx, sy) {
    const out = new Uint8Array(w * hh); const stack = [sx, sy];
    while (stack.length) {
      const y = stack.pop(), x = stack.pop(); const row = y * w;
      if (!pass[row + x] || out[row + x]) continue;
      let xl = x, xr = x;
      while (xl > 0 && pass[row + xl - 1] && !out[row + xl - 1]) xl--;
      while (xr < w - 1 && pass[row + xr + 1] && !out[row + xr + 1]) xr++;
      for (let k = xl; k <= xr; k++) out[row + k] = 1;
      for (const ny of [y - 1, y + 1]) {
        if (ny < 0 || ny >= hh) continue;
        let inSpan = false; const nr = ny * w;
        for (let k = xl; k <= xr; k++) {
          if (pass[nr + k] && !out[nr + k]) { if (!inSpan) { stack.push(k, ny); inSpan = true; } } else inSpan = false;
        }
      }
    }
    return out;
  }
  const fillOpts = () => S.fill[S.fill.mode === 'erase' ? 'erase' : 'fill'];
  function sampleSource(L, mode) {
    if ((mode || fillOpts().sample) === 'layer') return L.canvas;
    const g = wctx('sample', { willReadFrequently: true }); g.clearRect(0, 0, S.doc.w, S.doc.h);
    drawStack(g, { skipRef: true });
    return W.sample;
  }
  // How different a pixel is from the clicked one (0 = same, 255 = completely different)
  function colorDiff(data, k, sr, sg, sb, sa) {
    const a = data[k + 3];
    if (sa < 8 && a < 8) return 0;
    if (sa < 8 || a < 8) return Math.abs(a - sa);
    return Math.max(Math.abs(data[k] - sr), Math.abs(data[k + 1] - sg), Math.abs(data[k + 2] - sb), Math.abs(a - sa));
  }
  // Works out which pixels a click at (x, y) reaches. Shared by Fill and Erase color.
  function fillRegion(data, w, hh, x, y, o) {
    const i0 = (y * w + x) * 4, sr = data[i0], sg = data[i0 + 1], sb = data[i0 + 2], sa = data[i0 + 3];
    const tol = Math.round(o.tolerance * 2.55), n = w * hh;
    const pass = new Uint8Array(n);
    for (let j = 0, k = 0; j < n; j++, k += 4) pass[j] = colorDiff(data, k, sr, sg, sb, sa) <= tol ? 1 : 0;
    if (o.contiguous === false) return { region: pass, seed: [sr, sg, sb, sa], tol };
    let r = GAP_PX[o.gap] || 0, region;
    if (r > 0) {
      const blocked = new Uint8Array(n); for (let j = 0; j < n; j++) blocked[j] = pass[j] ? 0 : 1;
      const grown = dilate(blocked, w, hh, r);
      const narrow = new Uint8Array(n); for (let j = 0; j < n; j++) narrow[j] = pass[j] && !grown[j] ? 1 : 0;
      if (narrow[y * w + x]) {
        region = dilate(flood(narrow, w, hh, x, y), w, hh, r);
        for (let j = 0; j < n; j++) if (!pass[j]) region[j] = 0;
      } else r = 0;
    }
    if (!region) region = flood(pass, w, hh, x, y);
    return { region, seed: [sr, sg, sb, sa], tol };
  }
  // Bucket erase (Photoshop's Magic Eraser): click a color and it disappears from the current layer —
  // only the touching area, or that color everywhere on the layer.
  function doEraseFill(L, p) {
    if (!canEdit(L)) return;
    const d = S.doc, w = d.w, hh = d.h, x = Math.floor(p.x), y = Math.floor(p.y), o = S.fill.erase;
    if (x < 0 || y < 0 || x >= w || y >= hh) return;
    beforeEdit();
    if (S.sel) { S.selWarned = false; if (warnIfOutsideSelection(p)) return; }
    const src = sampleSource(L, o.sample);
    const sdata = src.getContext('2d').getImageData(0, 0, w, hh).data;
    const { region, seed, tol } = fillRegion(sdata, w, hh, x, y, o);
    const [sr, sg, sb, sa] = seed;
    if (sa < 8) { toast('That spot is already see-through — click on a color to erase it'); return; }
    let full = region;
    if (o.grow > 0) full = dilate(region, w, hh, o.grow);
    // soft edges: the blended pixels just outside the area fade out a bit instead of leaving a hard rim
    let ring = null;
    if (o.smooth) { ring = dilate(full, w, hh, 2); for (let j = 0; j < ring.length; j++) if (full[j]) ring[j] = 0; }
    const sel = S.sel ? selMask().getContext('2d').getImageData(0, 0, w, hh).data : null;
    const img = L.ctx.getImageData(0, 0, w, hh), px = img.data, soft = Math.max(24, tol * 0.9 + 30);
    let x0 = w, y0 = hh, x1 = -1, y1 = -1, count = 0;
    for (let j = 0, k = 0; j < full.length; j++, k += 4) {
      const a = px[k + 3]; if (!a) continue;
      let keep;
      if (full[j]) keep = 0;
      else if (ring && ring[j]) {
        const df = colorDiff(sdata, k, sr, sg, sb, sa);
        if (df >= tol + soft) continue;
        keep = clamp((df - tol) / soft, 0, 1);
      } else continue;
      if (sel) { const m = sel[k + 3] / 255; if (!m) continue; keep = keep * m + (1 - m); }
      const na = Math.round(a * keep); if (na === a) continue;
      px[k + 3] = na; count++;
      const qx = j % w, qy = (j / w) | 0;
      if (qx < x0) x0 = qx; if (qx > x1) x1 = qx; if (qy < y0) y0 = qy; if (qy > y1) y1 = qy;
    }
    if (!count) { toast(o.sample === 'all' ? 'Nothing on this layer matches that color here — try "Look at: This layer"' : 'Nothing to erase there'); return; }
    const tb = L.text; snapshotLayer(L); rasterizeText(L);
    L.ctx.putImageData(img, 0, 0); bumpLayer(L);
    recordPixelEdit(L, { x: x0 - 1, y: y0 - 1, w: x1 - x0 + 3, h: y1 - y0 + 3 }, o.contiguous ? 'Erase color' : 'Erase color everywhere', tb);
  }
  // Lasso fill / lasso erase (Krita & ibisPaint): draw around an area and it is filled (or erased) when you let go
  function lassoFillPreview(dr) {
    const g = bufBegin(); if (dr.pts.length < 2) return;
    g.beginPath(); dr.pts.forEach((q, i) => (i ? g.lineTo(q.x, q.y) : g.moveTo(q.x, q.y))); g.closePath();
    g.fillStyle = dr.erase ? '#000' : S.color; g.fill();
    LIVE.on = true; LIVE.alpha = 1; LIVE.erase = dr.erase; LIVE.tone = false; LIVE.fx = false; LIVE.behind = false; liveChanged();
  }
  function finishLassoFill(dr) {
    const L = activeLayer();
    if (dr.pts.length < 3 || boxOf(dr.pts).w * S.view.zoom < 3 || boxOf(dr.pts).h * S.view.zoom < 3) { cancelLive(); toast('Draw around the area you want to ' + (dr.erase ? 'erase' : 'fill')); return; }
    lassoFillPreview(dr);
    rasterizeText(L); commitBuffer(L, 1, dr.erase);
    const b = boxOf(dr.pts);
    recordPixelEdit(L, { x: b.x - 2, y: b.y - 2, w: b.w + 4, h: b.h + 4 }, dr.erase ? 'Lasso erase' : 'Lasso fill', dr.tb);
    if (!dr.erase) addRecent(S.color);
  }
  function doFill(L, p) {
    if (S.fill.mode === 'erase') { doEraseFill(L, p); return; }
    if (!canEdit(L)) return;
    const d = S.doc, w = d.w, hh = d.h, x = Math.floor(p.x), y = Math.floor(p.y), o = S.fill.fill;
    if (x < 0 || y < 0 || x >= w || y >= hh) return;
    beforeEdit();
    if (S.sel) { S.selWarned = false; if (warnIfOutsideSelection(p)) return; }
    const src = sampleSource(L, o.sample);
    const data = src.getContext('2d').getImageData(0, 0, w, hh).data;
    const { region } = fillRegion(data, w, hh, x, y, o);
    const n = w * hh;
    // "Grow" (ibisPaint's Expand): the color also goes this many pixels under the lines, so no thin gaps show
    const ringSrc = o.grow > 0 ? dilate(region, w, hh, o.grow) : region;
    const tb = L.text; snapshotLayer(L); rasterizeText(L);
    const { r: cr, g: cg, b: cb } = hexToRgb(S.color);
    const main = new ImageData(w, hh), ring = new ImageData(w, hh), md = main.data, rd = ring.data;
    let x0 = w, y0 = hh, x1 = -1, y1 = -1, count = 0;
    for (let j = 0, k = 0; j < n; j++, k += 4) {
      if (region[j]) { md[k] = cr; md[k + 1] = cg; md[k + 2] = cb; md[k + 3] = 255; count++; }
      else if (ringSrc[j]) { rd[k] = cr; rd[k + 1] = cg; rd[k + 2] = cb; rd[k + 3] = 255; } else continue;
      const px = j % w, py = (j / w) | 0;
      if (px < x0) x0 = px; if (px > x1) x1 = px; if (py < y0) y0 = py; if (py > y1) y1 = py;
    }
    if (!count) return;
    bufBegin(); bufEnd();
    W.buf._ctx.putImageData(main, 0, 0);
    wctx('buf2').putImageData(ring, 0, 0);
    if (S.sel) { const g2 = W.buf2._ctx; g2.save(); g2.globalCompositeOperation = 'destination-in'; g2.drawImage(selMask(), 0, 0); g2.restore(); }
    commitBuffer(L, 1, false, true);
    recordPixelEdit(L, { x: x0 - 1, y: y0 - 1, w: x1 - x0 + 3, h: y1 - y0 + 3 }, 'Fill', tb);
    addRecent(S.color);
  }

  // ------------------------------------------------------------------
  // Color picking
  // ------------------------------------------------------------------
  function pickAt(p) {
    const x = Math.floor(p.x), y = Math.floor(p.y);
    if (x < 0 || y < 0 || x >= S.doc.w || y >= S.doc.h) return;
    if (R.compDirty) composeDoc();
    const c = mkCanvas(1, 1), g = c.getContext('2d', { willReadFrequently: true });
    g.drawImage(W.comp, x, y, 1, 1, 0, 0, 1, 1);
    const px = g.getImageData(0, 0, 1, 1).data;
    if (px[3] < 10) { toast('Nothing there to pick (it\'s transparent)'); return; }
    setColor(rgbToHex(px[0], px[1], px[2]));
  }

  // ------------------------------------------------------------------
  // Shapes, line & curve
  // ------------------------------------------------------------------
  // ------------------------------------------------------------------
  // Shape library (like PowerPoint's Insert › Shapes). Every shape is drawn
  // inside the box you drag; "line" shapes go from the start point to the end point.
  // A shape is a list of parts: { p: Path2D, rule, open, head, shade, detail }.
  // ------------------------------------------------------------------
  const TAU = Math.PI * 2;
  function shapeBuilder(x, y, w, hh) {
    const parts = []; let cur = null;
    const X = (u) => x + u * w, Y = (v) => y + v * hh, m = Math.max(1, Math.min(w, hh));
    const b = {
      x, y, w, h: hh, m, parts,
      ku: (f) => (m * f) / Math.max(1, w), kv: (f) => (m * f) / Math.max(1, hh), // absolute size (fraction of the short side) in box units
      part(o) { cur = Object.assign({ p: new Path2D() }, o || {}); parts.push(cur); return b; },
      M(u, v) { cur.p.moveTo(X(u), Y(v)); return b; },
      L(u, v) { cur.p.lineTo(X(u), Y(v)); return b; },
      Q(a, c, u, v) { cur.p.quadraticCurveTo(X(a), Y(c), X(u), Y(v)); return b; },
      C(a, c, d, e, u, v) { cur.p.bezierCurveTo(X(a), Y(c), X(d), Y(e), X(u), Y(v)); return b; },
      Z() { cur.p.closePath(); return b; },
      arc(cu, cv, ru, rv, a0, a1, ccw) { cur.p.ellipse(X(cu), Y(cv), Math.max(0.01, ru * w), Math.max(0.01, rv * hh), 0, a0, a1, !!ccw); return b; },
      O(cu, cv, ru, rv) { cur.p.moveTo(X(cu + ru), Y(cv)); cur.p.ellipse(X(cu), Y(cv), Math.max(0.01, ru * w), Math.max(0.01, rv * hh), 0, 0, TAU); cur.p.closePath(); return b; },
      poly(pts) { pts.forEach(([u, v], i) => (i ? b.L(u, v) : b.M(u, v))); return b.Z(); },
      line(pts) { pts.forEach(([u, v], i) => (i ? b.L(u, v) : b.M(u, v))); return b; },
      R(u, v, uw, vh) { return b.poly([[u, v], [u + uw, v], [u + uw, v + vh], [u, v + vh]]); },
      RR(u, v, uw, vh, radii) { cur.p.roundRect(X(u), Y(v), uw * w, vh * hh, radii); return b; },
      // list of commands: ['M',u,v] ['L',u,v] ['Q',a,c,u,v] ['C',a,c,d,e,u,v] ['Z']; fx mirrors left/right
      cmds(list, fx) {
        const f = (u) => (fx ? 1 - u : u);
        for (const c of list) {
          if (c[0] === 'M') b.M(f(c[1]), c[2]); else if (c[0] === 'L') b.L(f(c[1]), c[2]); else if (c[0] === 'Z') b.Z();
          else if (c[0] === 'Q') b.Q(f(c[1]), c[2], f(c[3]), c[4]); else b.C(f(c[1]), c[2], f(c[3]), c[4], f(c[5]), c[6]);
        }
        return b;
      },
      raw(fn) { fn(cur.p, x, y, w, hh, m); return b; },
    };
    b.part();
    return b;
  }
  // regular polygons & stars, stretched to fill the box
  const _regCache = new Map();
  function fitPts(pts) {
    const xs = pts.map((q) => q[0]), ys = pts.map((q) => q[1]);
    const x0 = Math.min(...xs), y0 = Math.min(...ys), sx = Math.max(...xs) - x0 || 1, sy = Math.max(...ys) - y0 || 1;
    return pts.map(([u, v]) => [(u - x0) / sx, (v - y0) / sy]);
  }
  function regPts(n, start, inner) {
    const key = n + '|' + start + '|' + inner;
    if (!_regCache.has(key)) {
      const cnt = inner ? n * 2 : n, pts = [];
      for (let i = 0; i < cnt; i++) { const r = inner && i % 2 ? inner : 1, a = start + (i / cnt) * TAU; pts.push([Math.cos(a) * r, Math.sin(a) * r]); }
      _regCache.set(key, fitPts(pts));
    }
    return _regCache.get(key);
  }
  function seal(radii, inner, turn) { // jagged "explosion" outline
    const n = radii.length, pts = [];
    for (let i = 0; i < n; i++) {
      const a = -Math.PI / 2 + (i / n) * TAU + (turn ? turn[i % turn.length] : 0), a2 = a + Math.PI / n;
      pts.push([Math.cos(a) * radii[i], Math.sin(a) * radii[i]], [Math.cos(a2) * inner, Math.sin(a2) * inner]);
    }
    return fitPts(pts);
  }
  const rotPts = (pts, ang) => fitPts(pts.map(([u, v]) => [(u - 0.5) * Math.cos(ang) - (v - 0.5) * Math.sin(ang), (u - 0.5) * Math.sin(ang) + (v - 0.5) * Math.cos(ang)]));
  const flipY = (pts) => pts.map(([u, v]) => [u, 1 - v]);
  // block arrows are built along/across in pixels, then turned to face r / l / u / d
  function arrowPolys(b, dir, fn) {
    const horiz = dir === 'r' || dir === 'l', A = horiz ? b.w : b.h, T = horiz ? b.h : b.w;
    for (const poly of fn(Math.max(1, A), Math.max(1, T))) {
      b.poly(poly.map(([a, t]) => {
        const px = dir === 'r' ? a : dir === 'l' ? A - a : t, py = dir === 'r' || dir === 'l' ? t : dir === 'd' ? a : A - a;
        return [px / Math.max(1, b.w), py / Math.max(1, b.h)];
      }));
    }
  }
  const arrowSingle = (A, T) => { const hl = Math.min(T * 0.5, A * 0.6); return [[[0, 0.25 * T], [A - hl, 0.25 * T], [A - hl, 0], [A, 0.5 * T], [A - hl, T], [A - hl, 0.75 * T], [0, 0.75 * T]]]; };
  const arrowDouble = (A, T) => { const hl = Math.min(T * 0.5, A * 0.4); return [[[0, 0.5 * T], [hl, 0], [hl, 0.25 * T], [A - hl, 0.25 * T], [A - hl, 0], [A, 0.5 * T], [A - hl, T], [A - hl, 0.75 * T], [hl, 0.75 * T], [hl, T]]]; };
  const arrowCallout = (A, T) => { const hl = Math.min(T * 0.25, A * 0.2), bw = A * 0.64; return [[[0, 0], [bw, 0], [bw, 0.375 * T], [A - hl, 0.375 * T], [A - hl, 0.25 * T], [A, 0.5 * T], [A - hl, 0.75 * T], [A - hl, 0.625 * T], [bw, 0.625 * T], [bw, T], [0, T]]]; };
  function bevelButton(b, icon) { // PowerPoint action button: raised square with an icon
    const tu = b.ku(0.09), tv = b.kv(0.09);
    b.R(0, 0, 1, 1);
    b.part({ shade: 'light' }).poly([[0, 0], [1, 0], [1 - tu, tv], [tu, tv]]).poly([[0, 0], [tu, tv], [tu, 1 - tv], [0, 1]]);
    b.part({ shade: 'dark' }).poly([[0, 1], [tu, 1 - tv], [1 - tu, 1 - tv], [1, 1]]).poly([[1, 0], [1, 1], [1 - tu, 1 - tv], [1 - tu, tv]]);
    if (icon) { b.part({ shade: 'dark2' }); icon(b); }
  }
  function docShape(b, u0, v0, uw, vh) {
    const X = (u) => u0 + u * uw, Y = (v) => v0 + v * vh;
    b.M(X(0), Y(0)).L(X(1), Y(0)).L(X(1), Y(0.84)).C(X(0.72), Y(0.66), X(0.42), Y(1.08), X(0), Y(0.9)).Z();
  }
  function cloudCmds(b, u0, v0, uw, vh) {
    const n = 10, jit = [1, 0.9, 1, 0.94, 1, 0.88, 1, 0.95, 1, 0.92], P = (i) => { const a = -Math.PI / 2 + (i / n) * TAU, r = jit[i % n]; return [0.5 + Math.cos(a) * 0.4 * r, 0.5 + Math.sin(a) * 0.36 * r]; };
    const X = (u) => u0 + u * uw, Y = (v) => v0 + v * vh;
    let p0 = P(0); b.M(X(p0[0]), Y(p0[1]));
    for (let i = 0; i < n; i++) {
      const p1 = P(i + 1), am = -Math.PI / 2 + ((i + 0.5) / n) * TAU;
      b.Q(X(0.5 + Math.cos(am) * 0.62), Y(0.5 + Math.sin(am) * 0.6), X(p1[0]), Y(p1[1]));
    }
    return b.Z();
  }
  const PLUS = [[0.38, 0.1], [0.62, 0.1], [0.62, 0.38], [0.9, 0.38], [0.9, 0.62], [0.62, 0.62], [0.62, 0.9], [0.38, 0.9], [0.38, 0.62], [0.1, 0.62], [0.1, 0.38], [0.38, 0.38]];
  const CROSS = [[0.25, 0], [0.75, 0], [0.75, 0.25], [1, 0.25], [1, 0.75], [0.75, 0.75], [0.75, 1], [0.25, 1], [0.25, 0.75], [0, 0.75], [0, 0.25], [0.25, 0.25]];
  const BRACE = [['M', 0.18, 0], ['Q', 0.06, 0, 0.06, 0.1], ['L', 0.06, 0.4], ['Q', 0.06, 0.5, 0, 0.5], ['Q', 0.06, 0.5, 0.06, 0.6], ['L', 0.06, 0.9], ['Q', 0.06, 1, 0.18, 1]];
  const BRACKET = [['M', 0.14, 0], ['Q', 0, 0, 0, 0.12], ['L', 0, 0.88], ['Q', 0, 1, 0.14, 1]];
  const RIBBON = {
    tails: [[[0, 0.28], [0.22, 0.28], [0.22, 0.88], [0, 0.88], [0.08, 0.58]], [[1, 0.28], [0.78, 0.28], [0.78, 0.88], [1, 0.88], [0.92, 0.58]]],
    folds: [[[0.12, 0.72], [0.22, 0.72], [0.22, 0.88]], [[0.88, 0.72], [0.78, 0.72], [0.78, 0.88]]],
    body: [[0.12, 0.1], [0.88, 0.1], [0.88, 0.72], [0.12, 0.72]],
  };
  function ribbon(b, up) {
    const f = up ? flipY : (q) => q;
    b.parts.length = 0;
    for (const t of RIBBON.tails) b.part().poly(f(t));
    for (const t of RIBBON.folds) b.part({ shade: 'dark' }).poly(f(t));
    b.part().poly(f(RIBBON.body));
  }
  // [key, category, label, draw(b) | {line:true}]
  const SHAPE_LIST = [
    // Lines
    ['line', 'lines', 'Line', 'line'], ['arrowLine', 'lines', 'Arrow', 'line'], ['dblArrowLine', 'lines', 'Double arrow', 'line'],
    ['elbow', 'lines', 'Elbow connector', 'line'], ['elbowArrow', 'lines', 'Elbow arrow', 'line'], ['curve', 'lines', 'Curved connector', 'line'], ['curveArrow', 'lines', 'Curved arrow', 'line'],
    // Rectangles
    ['rect', 'rects', 'Rectangle', (b) => b.R(0, 0, 1, 1)],
    ['roundRect', 'rects', 'Rounded rectangle', (b) => b.RR(0, 0, 1, 1, [b.m * 0.17])],
    ['snip1', 'rects', 'Snip single corner', (b) => { const u = b.ku(0.2), v = b.kv(0.2); b.poly([[0, 0], [1 - u, 0], [1, v], [1, 1], [0, 1]]); }],
    ['snip2same', 'rects', 'Snip same side corners', (b) => { const u = b.ku(0.2), v = b.kv(0.2); b.poly([[u, 0], [1 - u, 0], [1, v], [1, 1], [0, 1], [0, v]]); }],
    ['snip2diag', 'rects', 'Snip diagonal corners', (b) => { const u = b.ku(0.2), v = b.kv(0.2); b.poly([[0, 0], [1 - u, 0], [1, v], [1, 1], [u, 1], [0, 1 - v]]); }],
    ['snipRound', 'rects', 'Snip and round corner', (b) => { const u = b.ku(0.2), v = b.kv(0.2); b.M(u, 0).L(1 - u, 0).L(1, v).L(1, 1).L(0, 1).L(0, v).Q(0, 0, u, 0).Z(); }],
    ['round1', 'rects', 'Round single corner', (b) => b.RR(0, 0, 1, 1, [0, b.m * 0.2, 0, 0])],
    ['round2same', 'rects', 'Round same side corners', (b) => b.RR(0, 0, 1, 1, [b.m * 0.2, b.m * 0.2, 0, 0])],
    ['round2diag', 'rects', 'Round diagonal corners', (b) => b.RR(0, 0, 1, 1, [b.m * 0.2, 0, b.m * 0.2, 0])],
    // Basic shapes
    ['ellipse', 'basic', 'Oval', (b) => b.O(0.5, 0.5, 0.5, 0.5)],
    ['triangle', 'basic', 'Triangle', (b) => b.poly([[0.5, 0], [1, 1], [0, 1]])],
    ['rtTriangle', 'basic', 'Right triangle', (b) => b.poly([[0, 0], [1, 1], [0, 1]])],
    ['parallelogram', 'basic', 'Parallelogram', (b) => b.poly([[0.25, 0], [1, 0], [0.75, 1], [0, 1]])],
    ['trapezoid', 'basic', 'Trapezoid', (b) => b.poly([[0.25, 0], [0.75, 0], [1, 1], [0, 1]])],
    ['diamond', 'basic', 'Diamond', (b) => b.poly([[0.5, 0], [1, 0.5], [0.5, 1], [0, 0.5]])],
    ['pentagon', 'basic', 'Pentagon', (b) => b.poly(regPts(5, -Math.PI / 2))],
    ['hexagon', 'basic', 'Hexagon', (b) => b.poly(regPts(6, 0))],
    ['heptagon', 'basic', 'Heptagon', (b) => b.poly(regPts(7, -Math.PI / 2))],
    ['octagon', 'basic', 'Octagon', (b) => b.poly(regPts(8, Math.PI / 8))],
    ['decagon', 'basic', 'Decagon', (b) => b.poly(regPts(10, 0))],
    ['dodecagon', 'basic', 'Dodecagon', (b) => b.poly(regPts(12, Math.PI / 12))],
    ['polygon', 'basic', 'Polygon (pick the sides)', (b) => b.poly(regPts(S.shape.sides, -Math.PI / 2))],
    ['pie', 'basic', 'Pie', (b) => b.M(0.5, 0.5).arc(0.5, 0.5, 0.5, 0.5, 0, Math.PI * 1.5).Z()],
    ['chord', 'basic', 'Chord', (b) => b.M(1, 0.5).arc(0.5, 0.5, 0.5, 0.5, 0, Math.PI * 1.5).Z()],
    ['teardrop', 'basic', 'Teardrop', (b) => b.M(1, 0).L(1, 0.5).arc(0.5, 0.5, 0.5, 0.5, 0, Math.PI * 1.5).Z()],
    ['frame', 'basic', 'Frame', (b) => { const u = b.ku(0.14), v = b.kv(0.14); b.part({ rule: 'evenodd' }); b.parts.shift(); b.R(0, 0, 1, 1).R(u, v, 1 - 2 * u, 1 - 2 * v); }],
    ['halfFrame', 'basic', 'Half frame', (b) => { const u = b.ku(0.18), v = b.kv(0.18); b.poly([[0, 0], [1, 0], [1 - u, v], [u, v], [u, 1 - v], [0, 1]]); }],
    ['lShape', 'basic', 'L-shape', (b) => { const u = b.ku(0.45), v = b.kv(0.45); b.poly([[0, 0], [u, 0], [u, 1 - v], [1, 1 - v], [1, 1], [0, 1]]); }],
    ['diagStripe', 'basic', 'Diagonal stripe', (b) => b.poly([[0, 0.5], [0.5, 0], [1, 0], [0, 1]])],
    ['cross', 'basic', 'Cross', (b) => b.poly(CROSS)],
    ['plaque', 'basic', 'Plaque', (b) => b.raw((p, x, y, w, hh, m) => {
      const r = m * 0.16; p.moveTo(x + r, y); p.lineTo(x + w - r, y); p.arc(x + w, y, r, Math.PI, Math.PI / 2, true); p.lineTo(x + w, y + hh - r);
      p.arc(x + w, y + hh, r, Math.PI * 1.5, Math.PI, true); p.lineTo(x + r, y + hh); p.arc(x, y + hh, r, 0, -Math.PI / 2, true); p.lineTo(x, y + r); p.arc(x, y, r, Math.PI / 2, 0, true); p.closePath();
    })],
    ['can', 'basic', 'Can', (b) => b.raw((p, x, y, w, hh) => {
      const ry = Math.min(hh * 0.12, w * 0.25); p.moveTo(x, y + ry); p.lineTo(x, y + hh - ry); p.ellipse(x + w / 2, y + hh - ry, w / 2, ry, 0, Math.PI, 0, true);
      p.lineTo(x + w, y + ry); p.ellipse(x + w / 2, y + ry, w / 2, ry, 0, 0, -Math.PI, true); p.closePath();
    }).part({ shade: 'light' }).raw((p, x, y, w, hh) => { const ry = Math.min(hh * 0.12, w * 0.25); p.ellipse(x + w / 2, y + ry, w / 2, ry, 0, 0, TAU); })],
    ['cube', 'basic', 'Cube', (b) => { const u = b.ku(0.25), v = b.kv(0.25); b.R(0, v, 1 - u, 1 - v); b.part({ shade: 'light' }).poly([[0, v], [u, 0], [1, 0], [1 - u, v]]); b.part({ shade: 'dark' }).poly([[1 - u, v], [1, 0], [1, 1 - v], [1 - u, 1]]); }],
    ['bevel', 'basic', 'Bevel', (b) => bevelButton(b, null)],
    ['donut', 'basic', 'Donut', (b) => { b.parts.length = 0; b.part({ rule: 'evenodd' }).O(0.5, 0.5, 0.5, 0.5).O(0.5, 0.5, 0.5 - b.ku(0.25), 0.5 - b.kv(0.25)); }],
    ['noSymbol', 'basic', '"No" symbol', (b) => {
      b.parts.length = 0;
      const ru = 0.5 - b.ku(0.18), rv = 0.5 - b.kv(0.18), P = (deg) => [0.5 + Math.cos((deg * Math.PI) / 180) * ru, 0.5 + Math.sin((deg * Math.PI) / 180) * rv];
      b.part({ rule: 'evenodd' }).O(0.5, 0.5, 0.5, 0.5).O(0.5, 0.5, ru, rv).poly([P(30), P(60), P(210), P(240)]);
    }],
    ['blockArc', 'basic', 'Block arc', (b) => { const iu = 0.5 - b.ku(0.25), iv = 1 - b.kv(0.25); b.arc(0.5, 1, 0.5, 1, Math.PI, TAU).L(0.5 + iu, 1).arc(0.5, 1, iu, iv, 0, -Math.PI, true).Z(); }],
    ['foldedCorner', 'basic', 'Folded corner', (b) => { const u = b.ku(0.2), v = b.kv(0.2); b.poly([[0, 0], [1, 0], [1, 1 - v], [1 - u, 1], [0, 1]]); b.part({ shade: 'dark' }).poly([[1 - u, 1], [1, 1 - v], [1 - u * 0.8, 1 - v * 0.8]]); }],
    ['smiley', 'basic', 'Smiley face', (b) => { b.parts.length = 0; b.part({ rule: 'evenodd' }).O(0.5, 0.5, 0.5, 0.5).O(0.34, 0.37, 0.065, 0.065).O(0.66, 0.37, 0.065, 0.065).M(0.27, 0.64).Q(0.5, 0.9, 0.73, 0.64).Q(0.5, 0.8, 0.27, 0.64).Z(); }],
    ['heart', 'basic', 'Heart', (b) => b.cmds([['M', 0.5, 0.25], ['C', 0.5, 0.05, 0.28, -0.02, 0.13, 0.08], ['C', -0.04, 0.2, -0.02, 0.5, 0.18, 0.68], ['C', 0.3, 0.8, 0.45, 0.9, 0.5, 1],
      ['C', 0.55, 0.9, 0.7, 0.8, 0.82, 0.68], ['C', 1.02, 0.5, 1.04, 0.2, 0.87, 0.08], ['C', 0.72, -0.02, 0.5, 0.05, 0.5, 0.25], ['Z']])],
    ['lightning', 'basic', 'Lightning bolt', (b) => b.poly([[0.39, 0], [0.6, 0.27], [0.52, 0.31], [0.79, 0.56], [0.7, 0.6], [1, 1], [0.46, 0.68], [0.56, 0.63], [0.22, 0.43], [0.32, 0.38], [0, 0.17]])],
    ['sun', 'basic', 'Sun', (b) => {
      b.O(0.5, 0.5, 0.23, 0.23);
      for (let i = 0; i < 8; i++) { const a = (i * Math.PI) / 4, P = (r, d) => [0.5 + Math.cos(a + d) * r, 0.5 + Math.sin(a + d) * r]; b.poly([P(0.5, 0), P(0.31, 0.2), P(0.31, -0.2)]); }
    }],
    ['moon', 'basic', 'Moon', (b) => b.M(1, 0).arc(1, 0.5, 1, 0.5, -Math.PI / 2, Math.PI / 2, true).arc(1, 0.5, 0.55, 0.5, Math.PI / 2, Math.PI * 1.5).Z()],
    ['cloud', 'basic', 'Cloud', (b) => cloudCmds(b, 0, 0, 1, 1)],
    ['arc', 'basic', 'Arc', (b) => { b.parts.length = 0; b.part({ open: true }).M(0, 0).arc(0, 1, 1, 1, -Math.PI / 2, 0); }],
    ['dblBracket', 'basic', 'Double bracket', (b) => { b.parts.length = 0; b.part({ open: true }).cmds(BRACKET).cmds(BRACKET, true); }],
    ['dblBrace', 'basic', 'Double brace', (b) => { b.parts.length = 0; b.part({ open: true }).cmds(BRACE).cmds(BRACE, true); }],
    ['leftBracket', 'basic', 'Left bracket', (b) => { b.parts.length = 0; b.part({ open: true }).M(1, 0).Q(0, 0, 0, 0.1).L(0, 0.9).Q(0, 1, 1, 1); }],
    ['rightBracket', 'basic', 'Right bracket', (b) => { b.parts.length = 0; b.part({ open: true }).M(0, 0).Q(1, 0, 1, 0.1).L(1, 0.9).Q(1, 1, 0, 1); }],
    ['leftBrace', 'basic', 'Left brace', (b) => { b.parts.length = 0; b.part({ open: true }).cmds([['M', 1, 0], ['Q', 0.5, 0, 0.5, 0.08], ['L', 0.5, 0.42], ['Q', 0.5, 0.5, 0, 0.5], ['Q', 0.5, 0.5, 0.5, 0.58], ['L', 0.5, 0.92], ['Q', 0.5, 1, 1, 1]]); }],
    ['rightBrace', 'basic', 'Right brace', (b) => { b.parts.length = 0; b.part({ open: true }).cmds([['M', 1, 0], ['Q', 0.5, 0, 0.5, 0.08], ['L', 0.5, 0.42], ['Q', 0.5, 0.5, 0, 0.5], ['Q', 0.5, 0.5, 0.5, 0.58], ['L', 0.5, 0.92], ['Q', 0.5, 1, 1, 1]], true); }],
    // Block arrows
    ['arrowRight', 'arrows', 'Right arrow', (b) => arrowPolys(b, 'r', arrowSingle)],
    ['arrowLeft', 'arrows', 'Left arrow', (b) => arrowPolys(b, 'l', arrowSingle)],
    ['arrowUp', 'arrows', 'Up arrow', (b) => arrowPolys(b, 'u', arrowSingle)],
    ['arrowDown', 'arrows', 'Down arrow', (b) => arrowPolys(b, 'd', arrowSingle)],
    ['arrowLeftRight', 'arrows', 'Left-right arrow', (b) => arrowPolys(b, 'r', arrowDouble)],
    ['arrowUpDown', 'arrows', 'Up-down arrow', (b) => arrowPolys(b, 'd', arrowDouble)],
    ['arrowQuad', 'arrows', 'Quad arrow', (b) => b.poly([[0.5, 0], [0.7, 0.2], [0.6, 0.2], [0.6, 0.4], [0.8, 0.4], [0.8, 0.3], [1, 0.5], [0.8, 0.7], [0.8, 0.6], [0.6, 0.6], [0.6, 0.8], [0.7, 0.8], [0.5, 1], [0.3, 0.8], [0.4, 0.8], [0.4, 0.6], [0.2, 0.6], [0.2, 0.7], [0, 0.5], [0.2, 0.3], [0.2, 0.4], [0.4, 0.4], [0.4, 0.2], [0.3, 0.2]])],
    ['arrowLRUp', 'arrows', 'Left-right-up arrow', (b) => b.poly([[0.5, 0], [0.7, 0.22], [0.6, 0.22], [0.6, 0.62], [0.8, 0.62], [0.8, 0.5], [1, 0.75], [0.8, 1], [0.8, 0.88], [0.2, 0.88], [0.2, 1], [0, 0.75], [0.2, 0.5], [0.2, 0.62], [0.4, 0.62], [0.4, 0.22], [0.3, 0.22]])],
    ['arrowBent', 'arrows', 'Bent arrow', (b) => b.cmds([['M', 0, 1], ['L', 0, 0.45], ['Q', 0, 0.2, 0.25, 0.2], ['L', 0.7, 0.2], ['L', 0.7, 0], ['L', 1, 0.35], ['L', 0.7, 0.7], ['L', 0.7, 0.5], ['L', 0.35, 0.5], ['Q', 0.25, 0.5, 0.25, 0.6], ['L', 0.25, 1], ['Z']])],
    ['arrowUTurn', 'arrows', 'U-turn arrow', (b) => b.cmds([['M', 0, 1], ['L', 0, 0.4], ['Q', 0, 0, 0.4, 0], ['L', 0.45, 0], ['Q', 0.85, 0, 0.85, 0.4], ['L', 0.85, 0.55], ['L', 1, 0.55], ['L', 0.725, 0.85], ['L', 0.45, 0.55], ['L', 0.6, 0.55], ['L', 0.6, 0.4], ['Q', 0.6, 0.25, 0.45, 0.25], ['L', 0.4, 0.25], ['Q', 0.25, 0.25, 0.25, 0.4], ['L', 0.25, 1], ['Z']])],
    ['arrowLeftUp', 'arrows', 'Left-up arrow', (b) => b.poly([[0, 0.775], [0.3, 0.55], [0.3, 0.65], [0.65, 0.65], [0.65, 0.3], [0.55, 0.3], [0.775, 0], [1, 0.3], [0.9, 0.3], [0.9, 0.9], [0.3, 0.9], [0.3, 1]])],
    ['arrowBentUp', 'arrows', 'Bent-up arrow', (b) => b.poly([[0, 0.7], [0.65, 0.7], [0.65, 0.3], [0.55, 0.3], [0.775, 0], [1, 0.3], [0.9, 0.3], [0.9, 1], [0, 1]])],
    ['arrowStriped', 'arrows', 'Striped right arrow', (b) => arrowPolys(b, 'r', (A, T) => { const hl = Math.min(T * 0.5, A * 0.5), s = A * 0.2; return [[[0, 0.25 * T], [A * 0.04, 0.25 * T], [A * 0.04, 0.75 * T], [0, 0.75 * T]], [[A * 0.08, 0.25 * T], [A * 0.14, 0.25 * T], [A * 0.14, 0.75 * T], [A * 0.08, 0.75 * T]], [[s, 0.25 * T], [A - hl, 0.25 * T], [A - hl, 0], [A, 0.5 * T], [A - hl, T], [A - hl, 0.75 * T], [s, 0.75 * T]]]; })],
    ['arrowNotched', 'arrows', 'Notched right arrow', (b) => arrowPolys(b, 'r', (A, T) => { const hl = Math.min(T * 0.5, A * 0.5); return [[[0, 0.25 * T], [A - hl, 0.25 * T], [A - hl, 0], [A, 0.5 * T], [A - hl, T], [A - hl, 0.75 * T], [0, 0.75 * T], [Math.min(T * 0.25, A * 0.2), 0.5 * T]]]; })],
    ['homePlate', 'arrows', 'Pentagon arrow', (b) => arrowPolys(b, 'r', (A, T) => { const hl = Math.min(T * 0.5, A * 0.5); return [[[0, 0], [A - hl, 0], [A, 0.5 * T], [A - hl, T], [0, T]]]; })],
    ['chevron', 'arrows', 'Chevron', (b) => arrowPolys(b, 'r', (A, T) => { const hl = Math.min(T * 0.5, A * 0.45); return [[[0, 0], [A - hl, 0], [A, 0.5 * T], [A - hl, T], [0, T], [hl, 0.5 * T]]]; })],
    ['calloutRight', 'arrows', 'Right arrow callout', (b) => arrowPolys(b, 'r', arrowCallout)],
    ['calloutLeft', 'arrows', 'Left arrow callout', (b) => arrowPolys(b, 'l', arrowCallout)],
    ['calloutUp', 'arrows', 'Up arrow callout', (b) => arrowPolys(b, 'u', arrowCallout)],
    ['calloutDown', 'arrows', 'Down arrow callout', (b) => arrowPolys(b, 'd', arrowCallout)],
    // Equation shapes
    ['mathPlus', 'math', 'Plus', (b) => b.poly(PLUS)],
    ['mathMinus', 'math', 'Minus', (b) => b.R(0.1, 0.38, 0.8, 0.24)],
    ['mathMultiply', 'math', 'Multiply', (b) => b.poly(rotPts(PLUS, Math.PI / 4).map(([u, v]) => [0.1 + u * 0.8, 0.1 + v * 0.8]))],
    ['mathDivide', 'math', 'Divide', (b) => b.R(0.1, 0.42, 0.8, 0.16).O(0.5, 0.2, 0.1, 0.1).O(0.5, 0.8, 0.1, 0.1)],
    ['mathEqual', 'math', 'Equal', (b) => b.R(0.1, 0.24, 0.8, 0.18).R(0.1, 0.58, 0.8, 0.18)],
    ['mathNotEqual', 'math', 'Not equal', (b) => b.R(0.1, 0.24, 0.8, 0.18).R(0.1, 0.58, 0.8, 0.18).poly([[0.62, 0.06], [0.73, 0.12], [0.38, 0.94], [0.27, 0.88]])],
    // Flowchart
    ['fcProcess', 'flow', 'Process', (b) => b.R(0, 0, 1, 1)],
    ['fcAltProcess', 'flow', 'Alternate process', (b) => b.RR(0, 0, 1, 1, [b.m * 0.15])],
    ['fcDecision', 'flow', 'Decision', (b) => b.poly([[0.5, 0], [1, 0.5], [0.5, 1], [0, 0.5]])],
    ['fcData', 'flow', 'Data', (b) => b.poly([[0.2, 0], [1, 0], [0.8, 1], [0, 1]])],
    ['fcPredefined', 'flow', 'Predefined process', (b) => { b.R(0, 0, 1, 1); b.part({ detail: true }).line([[0.12, 0], [0.12, 1]]).line([[0.88, 0], [0.88, 1]]); }],
    ['fcInternal', 'flow', 'Internal storage', (b) => { b.R(0, 0, 1, 1); b.part({ detail: true }).line([[0.15, 0], [0.15, 1]]).line([[0, 0.15], [1, 0.15]]); }],
    ['fcDocument', 'flow', 'Document', (b) => docShape(b, 0, 0, 1, 1)],
    ['fcMultiDoc', 'flow', 'Multidocument', (b) => { docShape(b, 0.2, 0, 0.8, 0.8); b.part(); docShape(b, 0.1, 0.1, 0.8, 0.8); b.part(); docShape(b, 0, 0.2, 0.8, 0.8); }],
    ['fcTerminator', 'flow', 'Terminator', (b) => b.RR(0, 0, 1, 1, [b.m / 2])],
    ['fcPreparation', 'flow', 'Preparation', (b) => b.poly([[0.2, 0], [0.8, 0], [1, 0.5], [0.8, 1], [0.2, 1], [0, 0.5]])],
    ['fcManualInput', 'flow', 'Manual input', (b) => b.poly([[0, 0.2], [1, 0], [1, 1], [0, 1]])],
    ['fcManualOp', 'flow', 'Manual operation', (b) => b.poly([[0, 0], [1, 0], [0.8, 1], [0.2, 1]])],
    ['fcConnector', 'flow', 'Connector', (b) => b.O(0.5, 0.5, 0.5, 0.5)],
    ['fcOffPage', 'flow', 'Off-page connector', (b) => b.poly([[0, 0], [1, 0], [1, 0.8], [0.5, 1], [0, 0.8]])],
    ['fcCard', 'flow', 'Card', (b) => b.poly([[0.2, 0], [1, 0], [1, 1], [0, 1], [0, 0.2]])],
    ['fcPunchedTape', 'flow', 'Punched tape', (b) => b.cmds([['M', 0, 0.1], ['Q', 0.25, 0.3, 0.5, 0.1], ['Q', 0.75, -0.1, 1, 0.1], ['L', 1, 0.9], ['Q', 0.75, 0.7, 0.5, 0.9], ['Q', 0.25, 1.1, 0, 0.9], ['Z']])],
    ['fcSumming', 'flow', 'Summing junction', (b) => { b.O(0.5, 0.5, 0.5, 0.5); const k = 0.3536; b.part({ detail: true }).line([[0.5 - k, 0.5 - k], [0.5 + k, 0.5 + k]]).line([[0.5 + k, 0.5 - k], [0.5 - k, 0.5 + k]]); }],
    ['fcOr', 'flow', 'Or', (b) => { b.O(0.5, 0.5, 0.5, 0.5); b.part({ detail: true }).line([[0.5, 0], [0.5, 1]]).line([[0, 0.5], [1, 0.5]]); }],
    ['fcCollate', 'flow', 'Collate', (b) => b.poly([[0, 0], [1, 0], [0, 1], [1, 1]])],
    ['fcSort', 'flow', 'Sort', (b) => { b.poly([[0.5, 0], [1, 0.5], [0.5, 1], [0, 0.5]]); b.part({ detail: true }).line([[0, 0.5], [1, 0.5]]); }],
    ['fcExtract', 'flow', 'Extract', (b) => b.poly([[0.5, 0], [1, 1], [0, 1]])],
    ['fcMerge', 'flow', 'Merge', (b) => b.poly([[0, 0], [1, 0], [0.5, 1]])],
    ['fcStoredData', 'flow', 'Stored data', (b) => b.cmds([['M', 0.17, 0], ['L', 1, 0], ['Q', 0.66, 0.5, 1, 1], ['L', 0.17, 1], ['Q', -0.17, 0.5, 0.17, 0], ['Z']])],
    ['fcDelay', 'flow', 'Delay', (b) => b.M(0, 0).L(0.5, 0).arc(0.5, 0.5, 0.5, 0.5, -Math.PI / 2, Math.PI / 2).L(0, 1).Z()],
    ['fcDisplay', 'flow', 'Display', (b) => b.cmds([['M', 0, 0.5], ['L', 0.17, 0], ['L', 0.8, 0], ['Q', 1, 0, 1, 0.5], ['Q', 1, 1, 0.8, 1], ['L', 0.17, 1], ['Z']])],
    ['fcMagDisk', 'flow', 'Magnetic disk', (b) => b.raw((p, x, y, w, hh) => {
      const ry = Math.min(hh * 0.15, w * 0.25); p.moveTo(x, y + ry); p.lineTo(x, y + hh - ry); p.ellipse(x + w / 2, y + hh - ry, w / 2, ry, 0, Math.PI, 0, true);
      p.lineTo(x + w, y + ry); p.ellipse(x + w / 2, y + ry, w / 2, ry, 0, 0, -Math.PI, true); p.closePath();
    }).part({ detail: true }).raw((p, x, y, w, hh) => { const ry = Math.min(hh * 0.15, w * 0.25); p.moveTo(x, y + ry); p.ellipse(x + w / 2, y + ry, w / 2, ry, 0, Math.PI, 0, true); })],
    ['fcDirectAccess', 'flow', 'Direct access storage', (b) => b.raw((p, x, y, w, hh) => {
      const rx = Math.min(w * 0.12, hh * 0.25); p.moveTo(x + rx, y); p.lineTo(x + w - rx, y); p.ellipse(x + w - rx, y + hh / 2, rx, hh / 2, 0, -Math.PI / 2, Math.PI / 2);
      p.lineTo(x + rx, y + hh); p.ellipse(x + rx, y + hh / 2, rx, hh / 2, 0, Math.PI / 2, Math.PI * 1.5); p.closePath();
    }).part({ detail: true }).raw((p, x, y, w, hh) => { const rx = Math.min(w * 0.12, hh * 0.25); p.moveTo(x + w - rx, y); p.ellipse(x + w - rx, y + hh / 2, rx, hh / 2, 0, -Math.PI / 2, Math.PI / 2, true); })],
    ['fcSequential', 'flow', 'Sequential access storage', (b) => { b.O(0.5, 0.5, 0.5, 0.5); b.part({ open: true }).line([[0.5, 1], [1, 1]]); }],
    // Stars and banners
    ['explosion1', 'stars', 'Explosion 1', (b) => b.poly(seal([1, 0.78, 0.96, 0.7, 1, 0.82, 0.9, 0.74, 1, 0.8, 0.94, 0.72], 0.52, [0, 0.08, -0.05, 0.1, 0, -0.08, 0.06, 0, -0.04, 0.09, 0, -0.06]))],
    ['explosion2', 'stars', 'Explosion 2', (b) => b.poly(seal([1, 0.66, 0.9, 0.78, 0.6, 0.95, 0.7, 0.85, 0.62, 1, 0.74, 0.88, 0.68, 0.92], 0.45, [0.05, -0.1, 0.12, 0, -0.07, 0.1, -0.04, 0.08, 0, -0.1, 0.07, 0, -0.06, 0.04]))],
    ['star4', 'stars', 'Star: 4 points', (b) => b.poly(regPts(4, -Math.PI / 2, 0.38))],
    ['star5', 'stars', 'Star: 5 points', (b) => b.poly(regPts(5, -Math.PI / 2, 0.42))],
    ['star6', 'stars', 'Star: 6 points', (b) => b.poly(regPts(6, -Math.PI / 2, 0.58))],
    ['star7', 'stars', 'Star: 7 points', (b) => b.poly(regPts(7, -Math.PI / 2, 0.62))],
    ['star8', 'stars', 'Star: 8 points', (b) => b.poly(regPts(8, -Math.PI / 2, 0.7))],
    ['star10', 'stars', 'Star: 10 points', (b) => b.poly(regPts(10, -Math.PI / 2, 0.75))],
    ['star12', 'stars', 'Star: 12 points', (b) => b.poly(regPts(12, -Math.PI / 2, 0.77))],
    ['star16', 'stars', 'Star: 16 points', (b) => b.poly(regPts(16, -Math.PI / 2, 0.8))],
    ['star24', 'stars', 'Star: 24 points', (b) => b.poly(regPts(24, -Math.PI / 2, 0.84))],
    ['star32', 'stars', 'Star: 32 points', (b) => b.poly(regPts(32, -Math.PI / 2, 0.87))],
    ['star', 'stars', 'Star (pick the points)', (b) => b.poly(regPts(S.shape.sides, -Math.PI / 2, 0.45))],
    ['ribbonDown', 'stars', 'Ribbon: tilted down', (b) => ribbon(b, false)],
    ['ribbonUp', 'stars', 'Ribbon: tilted up', (b) => ribbon(b, true)],
    ['scrollV', 'stars', 'Scroll: vertical', (b) => { b.R(0.1, 0.07, 0.8, 0.86); b.part({ shade: 'light' }).RR(0, 0, 1, 0.14, [b.m * 0.07]); b.part({ shade: 'light' }).RR(0, 0.86, 1, 0.14, [b.m * 0.07]); }],
    ['scrollH', 'stars', 'Scroll: horizontal', (b) => { b.R(0.07, 0.1, 0.86, 0.8); b.part({ shade: 'light' }).RR(0, 0, 0.14, 1, [b.m * 0.07]); b.part({ shade: 'light' }).RR(0.86, 0, 0.14, 1, [b.m * 0.07]); }],
    ['wave', 'stars', 'Wave', (b) => b.cmds([['M', 0, 0.15], ['C', 0.33, -0.15, 0.67, 0.45, 1, 0.15], ['L', 1, 0.85], ['C', 0.67, 1.15, 0.33, 0.55, 0, 0.85], ['Z']])],
    ['doubleWave', 'stars', 'Double wave', (b) => b.cmds([['M', 0, 0.15], ['C', 0.17, -0.1, 0.33, 0.4, 0.5, 0.15], ['C', 0.67, -0.1, 0.83, 0.4, 1, 0.15], ['L', 1, 0.85], ['C', 0.83, 1.1, 0.67, 0.6, 0.5, 0.85], ['C', 0.33, 1.1, 0.17, 0.6, 0, 0.85], ['Z']])],
    // Callouts
    ['callRect', 'callouts', 'Speech bubble: rectangle', (b) => b.poly([[0, 0], [1, 0], [1, 0.75], [0.42, 0.75], [0.18, 1], [0.27, 0.75], [0, 0.75]])],
    ['callRound', 'callouts', 'Speech bubble: rounded', (b) => b.raw((p, x, y, w, hh, m) => {
      const bh = hh * 0.75, r = Math.min(m * 0.14, bh / 2), X = (u) => x + u * w;
      p.moveTo(x + r, y); p.arcTo(x + w, y, x + w, y + bh, r); p.arcTo(x + w, y + bh, x, y + bh, r);
      p.lineTo(X(0.42), y + bh); p.lineTo(X(0.18), y + hh); p.lineTo(X(0.27), y + bh);
      p.arcTo(x, y + bh, x, y, r); p.arcTo(x, y, x + w, y, r); p.closePath();
    })],
    ['callOval', 'callouts', 'Speech bubble: oval', (b) => { const a0 = 2.3, a1 = 1.9; b.M(0.5 + Math.cos(a0) * 0.5, 0.375 + Math.sin(a0) * 0.375).arc(0.5, 0.375, 0.5, 0.375, a0, a1 + TAU).L(0.17, 1).Z(); }],
    ['callCloud', 'callouts', 'Thought bubble: cloud', (b) => { cloudCmds(b, 0, 0, 1, 0.78); b.O(0.25, 0.84, 0.055, 0.045).O(0.13, 0.95, 0.035, 0.03); }],
    ['callLine1', 'callouts', 'Line callout', (b) => { b.R(0.3, 0, 0.7, 0.7); b.part({ open: true }).line([[0.3, 0.45], [0, 1]]); }],
    ['callLine2', 'callouts', 'Line callout (bent)', (b) => { b.R(0.3, 0, 0.7, 0.7); b.part({ open: true }).line([[0.3, 0.35], [0.14, 0.35], [0, 1]]); }],
    // Action buttons
    ['btnBlank', 'buttons', 'Button: blank', (b) => bevelButton(b, null)],
    ['btnBack', 'buttons', 'Button: back', (b) => bevelButton(b, (q) => q.poly([[0.28, 0.5], [0.72, 0.26], [0.72, 0.74]]))],
    ['btnForward', 'buttons', 'Button: forward / play', (b) => bevelButton(b, (q) => q.poly([[0.72, 0.5], [0.28, 0.26], [0.28, 0.74]]))],
    ['btnBeginning', 'buttons', 'Button: beginning', (b) => bevelButton(b, (q) => q.R(0.26, 0.26, 0.08, 0.48).poly([[0.36, 0.5], [0.74, 0.26], [0.74, 0.74]]))],
    ['btnEnd', 'buttons', 'Button: end', (b) => bevelButton(b, (q) => q.R(0.66, 0.26, 0.08, 0.48).poly([[0.64, 0.5], [0.26, 0.26], [0.26, 0.74]]))],
    ['btnHome', 'buttons', 'Button: home', (b) => bevelButton(b, (q) => q.poly([[0.5, 0.22], [0.78, 0.48], [0.69, 0.48], [0.69, 0.76], [0.31, 0.76], [0.31, 0.48], [0.22, 0.48]]))],
    ['btnStop', 'buttons', 'Button: stop', (b) => bevelButton(b, (q) => q.R(0.3, 0.3, 0.4, 0.4))],
    ['btnPause', 'buttons', 'Button: pause', (b) => bevelButton(b, (q) => q.R(0.3, 0.28, 0.14, 0.44).R(0.56, 0.28, 0.14, 0.44))],
  ];
  const SHAPE_CATS = [['lines', 'Lines'], ['rects', 'Rectangles'], ['basic', 'Basic shapes'], ['arrows', 'Block arrows'], ['math', 'Equation shapes'],
    ['flow', 'Flowchart'], ['stars', 'Stars and banners'], ['callouts', 'Callouts'], ['buttons', 'Action buttons']];
  const SHAPES = {};
  for (const [key, cat, label, draw] of SHAPE_LIST) SHAPES[key] = { key, cat, label, line: draw === 'line', draw: draw === 'line' ? null : draw };
  const isLineShape = (k) => !!(SHAPES[k] && SHAPES[k].line);
  // Line-type shapes: from point a to point c, with optional arrow heads
  function lineShapeParts(kind, a, c, lw) {
    const parts = [], hs = Math.max(9, lw * 3.2);
    const endHead = ['arrowLine', 'dblArrowLine', 'elbowArrow', 'curveArrow'].includes(kind), startHead = kind === 'dblArrowLine';
    const bent = kind === 'elbow' || kind === 'elbowArrow' || kind === 'curve' || kind === 'curveArrow', mx = (a.x + c.x) / 2;
    let endFrom = bent ? { x: mx, y: c.y } : a, startTo = bent ? { x: mx, y: a.y } : c;
    if (Math.hypot(c.x - endFrom.x, c.y - endFrom.y) < 1) endFrom = { x: c.x, y: a.y };
    if (Math.hypot(startTo.x - a.x, startTo.y - a.y) < 1) startTo = { x: a.x, y: c.y };
    const pull = (tip, from, on) => { // stop the line a bit before an arrow head so the tip stays sharp
      const d = Math.hypot(tip.x - from.x, tip.y - from.y); if (!on || d < 0.5) return tip;
      const k = Math.min(hs * 0.7, d * 0.9) / d; return { x: tip.x - (tip.x - from.x) * k, y: tip.y - (tip.y - from.y) * k };
    };
    const e = pull(c, endFrom, endHead), s = pull(a, startTo, startHead), p = new Path2D();
    p.moveTo(s.x, s.y);
    if (kind === 'elbow' || kind === 'elbowArrow') { p.lineTo(mx, s.y); p.lineTo(mx, e.y); p.lineTo(e.x, e.y); }
    else if (kind === 'curve' || kind === 'curveArrow') p.bezierCurveTo(mx, s.y, mx, e.y, e.x, e.y);
    else p.lineTo(e.x, e.y);
    parts.push({ p, open: true });
    const head = (tip, from) => {
      if (Math.hypot(tip.x - from.x, tip.y - from.y) < 0.5) return;
      const ang = Math.atan2(tip.y - from.y, tip.x - from.x), hp = new Path2D();
      hp.moveTo(tip.x, tip.y); hp.lineTo(tip.x - Math.cos(ang - 0.42) * hs, tip.y - Math.sin(ang - 0.42) * hs); hp.lineTo(tip.x - Math.cos(ang + 0.42) * hs, tip.y - Math.sin(ang + 0.42) * hs); hp.closePath();
      parts.push({ p: hp, head: true });
    };
    if (endHead) head(c, endFrom);
    if (startHead) head(a, startTo);
    return parts;
  }
  function shapeBox(a, b, shift, alt) {
    let dx = b.x - a.x, dy = b.y - a.y;
    if (shift) { const s = Math.max(Math.abs(dx), Math.abs(dy)); dx = Math.sign(dx || 1) * s; dy = Math.sign(dy || 1) * s; }
    let x0 = a.x, y0 = a.y;
    if (alt) { x0 = a.x - dx; y0 = a.y - dy; dx *= 2; dy *= 2; }
    return { x: Math.min(x0, x0 + dx), y: Math.min(y0, y0 + dy), w: Math.abs(dx), h: Math.abs(dy) };
  }
  function shapePartsInBox(kind, box) {
    const def = SHAPES[kind] || SHAPES.rect, b = shapeBuilder(box.x, box.y, Math.max(0.5, box.w), Math.max(0.5, box.h));
    def.draw(b);
    return b.parts.filter((pt) => pt.p);
  }
  function shapePath(a, b, shift, alt) {
    const sh = S.shape;
    if (isLineShape(sh.kind)) {
      const e = shift ? snapAngle(a, b) : b, hs = Math.max(9, sh.width * 3.2);
      return { parts: lineShapeParts(sh.kind, a, e, sh.width), bounds: boxOf([a, e]), pad: hs };
    }
    const box = shapeBox(a, b, shift, alt);
    return { parts: shapePartsInBox(sh.kind, box), bounds: box, pad: 0 };
  }
  // fill / outline / shading for a list of parts. g's transform is already set.
  function paintShapeParts(g, parts, o) {
    g.lineJoin = 'round'; g.lineCap = 'round';
    const fill = o.style !== 'outline' && !o.line, stroke = o.style !== 'fill' || o.line;
    const strokeColor = o.style === 'both' && !o.line ? o.outlineColor : o.color;
    for (const pt of parts) {
      const rule = pt.rule || 'nonzero';
      if (pt.head) { g.fillStyle = strokeColor; g.fill(pt.p); continue; }
      if (pt.open) { g.lineWidth = o.width; g.strokeStyle = o.line ? o.color : strokeColor; g.stroke(pt.p); continue; }
      if (pt.detail) { g.lineWidth = fill && !stroke ? Math.max(1.5, Math.min(o.width, 6)) : o.width; g.strokeStyle = fill && !stroke ? 'rgba(0,0,0,0.35)' : strokeColor; g.stroke(pt.p); continue; }
      if (fill) {
        g.fillStyle = o.color; g.fill(pt.p, rule);
        if (pt.shade) { g.fillStyle = pt.shade === 'light' ? 'rgba(255,255,255,0.3)' : pt.shade === 'dark2' ? 'rgba(0,0,0,0.45)' : 'rgba(0,0,0,0.22)'; g.fill(pt.p, rule); }
      }
      if (stroke) { g.lineWidth = o.width; g.strokeStyle = strokeColor; g.stroke(pt.p); }
    }
  }
  function drawShapePreview(a, b, shift, alt) {
    const g = bufBegin(), sh = S.shape, r = shapePath(a, b, shift, alt);
    paintShapeParts(g, r.parts, { style: sh.style, width: sh.width, color: S.color, outlineColor: sh.outlineColor, line: isLineShape(sh.kind) });
    const m = sh.width + 2 + r.pad, bd = r.bounds;
    return { x: bd.x - m, y: bd.y - m, w: bd.w + m * 2, h: bd.h + m * 2 };
  }
  // small picture of a shape for the gallery
  function shapeIcon(kind, css, color) {
    const dpr = Math.max(1, window.devicePixelRatio || 1), n = Math.round(css * dpr), c = mkCanvas(n, n), g = c.getContext('2d');
    c.style.width = css + 'px'; c.style.height = css + 'px';
    const pad = 3 * dpr, lw = 1.4 * dpr;
    let parts;
    if (isLineShape(kind)) parts = lineShapeParts(kind, { x: pad, y: n - pad }, { x: n - pad, y: pad }, lw);
    else parts = shapePartsInBox(kind, { x: pad, y: pad, w: n - pad * 2, h: n - pad * 2 });
    paintShapeParts(g, parts, { style: 'outline', width: lw, color, outlineColor: color, line: isLineShape(kind) });
    return c;
  }
  function snapAngle(a, b) {
    const dx = b.x - a.x, dy = b.y - a.y, len = Math.hypot(dx, dy), step = Math.PI / 12;
    const ang = Math.round(Math.atan2(dy, dx) / step) * step;
    return { x: a.x + Math.cos(ang) * len, y: a.y + Math.sin(ang) * len };
  }
  function splinePoints(pts) {
    if (pts.length < 3) return pts.slice();
    const out = [];
    for (let i = 0; i < pts.length - 1; i++) {
      const p0 = pts[i - 1] || pts[i], p1 = pts[i], p2 = pts[i + 1], p3 = pts[i + 2] || p2;
      const steps = Math.max(6, Math.ceil(Math.hypot(p2.x - p1.x, p2.y - p1.y) / 3));
      for (let s = 0; s < steps; s++) {
        const t = s / steps, t2 = t * t, t3 = t2 * t;
        out.push({
          x: 0.5 * (2 * p1.x + (-p0.x + p2.x) * t + (2 * p0.x - 5 * p1.x + 4 * p2.x - p3.x) * t2 + (-p0.x + 3 * p1.x - 3 * p2.x + p3.x) * t3),
          y: 0.5 * (2 * p1.y + (-p0.y + p2.y) * t + (2 * p0.y - 5 * p1.y + 4 * p2.y - p3.y) * t2 + (-p0.y + 3 * p1.y - 3 * p2.y + p3.y) * t3),
        });
      }
    }
    out.push(pts[pts.length - 1]);
    return out;
  }
  const CV = { active: false, pts: [], hover: null };
  function curvePreview() {
    const L = activeLayer(); if (!L) return;
    const pts = CV.hover ? [...CV.pts, CV.hover] : CV.pts;
    const o = brushOptions('brush');
    stampPolyline(splinePoints(pts), o);
    LIVE.on = true; LIVE.alpha = o.alpha; LIVE.erase = false; LIVE.grain = !!o.texture; LIVE.bmode = o.bmode || null; liveChanged();
  }
  function finishCurve() {
    if (!CV.active) return;
    const L = activeLayer();
    let pts = CV.pts.slice();
    if (pts.length >= 2) { const a = pts[pts.length - 1], b = pts[pts.length - 2]; if (Math.hypot(a.x - b.x, a.y - b.y) < 2) pts.pop(); }
    CV.active = false; CV.hover = null; CV.pts = [];
    if (pts.length < 2 || !L) { cancelLive(); buildContext(); return; }
    const o = brushOptions('brush');
    const tb = L.text; snapshotLayer(L); rasterizeText(L);
    stampPolyline(splinePoints(pts), o);
    commitBuffer(L, o.alpha, false);
    recordPixelEdit(L, bbRect(), 'Curve', tb); addRecent(S.color); buildContext();
  }
  function cancelCurve() { if (!CV.active) return; CV.active = false; CV.pts = []; CV.hover = null; cancelLive(); buildContext(); }
  function cancelLive() { if (LIVE.on) { bufEnd(); LIVE.on = false; LIVE.tone = false; LIVE.behind = false; LIVE.fx = false; LIVE.grain = false; LIVE.bmode = null; liveChanged(); } }
  function drawCurveGuide(g) {
    const pts = CV.hover ? [...CV.pts, CV.hover] : CV.pts;
    g.save();
    for (const p of CV.pts) { const s = docToScreen(p.x, p.y); g.beginPath(); g.arc(s.sx, s.sy, 4, 0, Math.PI * 2); g.fillStyle = '#fff'; g.fill(); g.strokeStyle = '#8b5cf6'; g.lineWidth = 2; g.stroke(); }
    g.setLineDash([3, 3]); g.strokeStyle = 'rgba(139,92,246,0.7)'; g.lineWidth = 1; g.beginPath();
    pts.forEach((p, i) => { const s = docToScreen(p.x, p.y); if (i) g.lineTo(s.sx, s.sy); else g.moveTo(s.sx, s.sy); });
    g.stroke(); g.restore();
  }

  // ------------------------------------------------------------------
  // Move / transform
  // ------------------------------------------------------------------
  const TR = { active: false };
  function contentBounds(L) {
    const d = S.doc; let data;
    try { data = L.ctx.getImageData(0, 0, d.w, d.h).data; } catch (e) { return fullRect(); }
    let x0 = d.w, y0 = d.h, x1 = -1, y1 = -1;
    for (let y = 0; y < d.h; y++) {
      const row = y * d.w * 4;
      for (let x = 0; x < d.w; x++) if (data[row + x * 4 + 3]) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; y1 = y; }
    }
    return x1 < 0 ? null : { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
  }
  // The last move / rotate is remembered (the untouched original piece + where it went), so moving or
  // rotating the same thing again starts from the original pixels. Turning something many times in a row
  // never makes it blurrier or more broken — it is always rebuilt from the original in one go.
  let TRK = null;
  function resumeTransform(L, opts) {
    const k = TRK; TRK = null;
    if (!k || k.layer !== L || k.doc !== S.doc || L.version !== k.ver || L.canvas.width !== k.base.width || L.canvas.height !== k.base.height) return false;
    if (k.fromSel ? S.sel !== k.selObj : !!S.sel || L.mask) return false;
    beforeEdit();
    snapshotLayer(L);
    L.ctx.save(); L.ctx.globalCompositeOperation = 'copy'; L.ctx.drawImage(k.base, 0, 0); L.ctx.restore();
    Object.assign(TR, { active: true, layer: L, float: k.float, b: k.b, cx: k.cx, cy: k.cy, tx: k.tx, ty: k.ty, sx: k.sx, sy: k.sy, rot: k.rot, fromSel: k.fromSel, sel0: k.sel0, resumed: k,
      autoDeselect: !!(opts && opts.autoDeselect), persp: false, quad: null, warp: null, warpDirty: true, fdata: null });
    L.thumbDirty = true; invalidate(); buildContext();
    return true;
  }
  function beginTransform(opts) {
    const L = activeLayer(); if (!canEdit(L)) return false;
    if (L.text) return false;
    if (resumeTransform(L, opts)) return true;
    let b;
    if (S.sel) { b = clipRect(S.sel.bounds); if (!b) { toast('The selection is outside the canvas'); return false; } }
    else { b = contentBounds(L); if (!b) { toast('This layer is empty — nothing to move'); return false; } }
    beforeEdit();
    snapshotLayer(L);
    const fl = mkCanvas(b.w, b.h), fg = fl.getContext('2d');
    fg.drawImage(L.canvas, b.x, b.y, b.w, b.h, 0, 0, b.w, b.h);
    if (S.sel) {
      fg.globalCompositeOperation = 'destination-in'; fg.drawImage(selMask(), b.x, b.y, b.w, b.h, 0, 0, b.w, b.h);
      L.ctx.save(); L.ctx.globalCompositeOperation = 'destination-out'; L.ctx.drawImage(selMask(), 0, 0); L.ctx.restore();
    } else L.ctx.clearRect(b.x, b.y, b.w, b.h);
    Object.assign(TR, { active: true, layer: L, float: fl, b, cx: b.x + b.w / 2, cy: b.y + b.h / 2, tx: 0, ty: 0, sx: 1, sy: 1, rot: 0, fromSel: !!S.sel,
      sel0: S.sel ? { path: S.sel.path, outline: S.sel.outline, rule: S.sel.rule } : null, resumed: null, autoDeselect: !!(opts && opts.autoDeselect), persp: false, quad: null, warp: null, warpDirty: true, fdata: null });
    L.thumbDirty = true; invalidate(); buildContext();
    return true;
  }
  function trMatrix() {
    return new DOMMatrix().translateSelf(TR.cx + TR.tx, TR.cy + TR.ty).rotateSelf((TR.rot * 180) / Math.PI).scaleSelf(TR.sx, TR.sy).translateSelf(-TR.b.w / 2, -TR.b.h / 2);
  }
  // straight (0 / 90 / 180 / 270°)?
  function trIsRight() { const k = TR.rot / (Math.PI / 2); return Math.abs(k - Math.round(k)) < 1e-6; }
  // Same as trMatrix, but when the piece is straight its edges are put exactly on whole pixels
  // (a half-pixel offset is what made moved / turned drawings blurry)
  function trDrawMatrix() {
    const m = trMatrix();
    if (!trIsRight()) return m;
    const p = m.transformPoint(new DOMPoint(0, 0)), q = m.transformPoint(new DOMPoint(TR.b.w, TR.b.h));
    const x0 = Math.min(p.x, q.x), y0 = Math.min(p.y, q.y);
    m.e += Math.round(x0) - x0; m.f += Math.round(y0) - y0;
    return m;
  }
  // Pixel-exact copy (no blending of pixels) when turned by a right angle at the same size, or when "Sharp" edges are picked
  function trCrisp() { return S.rotSharp || (trIsRight() && Math.abs(Math.abs(TR.sx) - 1) < 1e-9 && Math.abs(Math.abs(TR.sy) - 1) < 1e-9); }
  function drawFloat(g) {
    g.save(); g.setTransform(trDrawMatrix()); g.imageSmoothingEnabled = !trCrisp(); g.imageSmoothingQuality = 'high'; g.drawImage(TR.float, 0, 0); g.restore();
  }
  // ---- Rotation steps (turn by 45°, 15°, 5°…) ----
  const ROT_STEPS = [0, 1, 5, 15, 30, 45, 90];
  function setRotStep(v) { S.rotStep = v; try { localStorage.setItem('ctsPaintRotStep', String(v)); } catch (e) { /* ignore */ } buildContext(); }
  function setRotSharp(on) { S.rotSharp = !!on; try { localStorage.setItem('ctsPaintRotSharp', on ? '1' : '0'); } catch (e) { /* ignore */ } liveChanged(); buildContext(); }
  // tidy an angle: keep it in -180..180 and make almost-straight angles exactly straight
  function normRot(r) {
    r = Math.atan2(Math.sin(r), Math.cos(r));
    const q = Math.PI / 2, k = Math.round(r / q);
    if (Math.abs(r - k * q) < 1e-3) r = k * q;
    return r;
  }
  function snapRot(r, free) {
    const st = S.rotStep;
    if (free) return normRot(r);
    if (st > 0) { const s = (st * Math.PI) / 180; return normRot(Math.round(r / s) * s); }
    // free turning still clicks into straight angles when you are within 1°
    const q = Math.PI / 2, k = Math.round(r / q);
    return normRot(Math.abs(r - k * q) < Math.PI / 180 ? k * q : r);
  }
  function rotateSelectionBy(deg) {
    if (!TR.active) { if (S.tool !== 'move') setTool('move'); if (!beginTransform()) return; }
    if (TR.persp) return;
    TR.rot = normRot(TR.rot + (deg * Math.PI) / 180); liveChanged(); syncTransformInputs(); buildContext();
  }
  function setRotationDeg(deg) {
    if (!TR.active || TR.persp || !isFinite(deg)) return;
    TR.rot = normRot((deg * Math.PI) / 180); liveChanged();
  }
  const rotDeg = () => { const d = Math.round(((TR.rot * 180) / Math.PI) * 10) / 10; return Object.is(d, -0) ? 0 : d; };
  function rotateControls() {
    const step = S.rotStep || 15;
    const inp = h('input', { type: 'number', min: -360, max: 360, step: S.rotStep || 1, class: 'ps-ctx-num', style: 'width:64px' });
    inp.value = TR.active ? rotDeg() : 0; TRI.rot = inp;
    inp.addEventListener('input', () => { if (inp.value !== '' && TR.active) setRotationDeg(+inp.value); });
    inp.addEventListener('change', () => {
      if (!TR.active && inp.value !== '' && +inp.value) { const v = +inp.value; rotateSelectionBy(v); return; } // not moving yet: start, turned by that much
      syncTransformInputs();
    });
    const sel = h('select', { class: 'ps-ctx-select' });
    for (const v of ROT_STEPS) sel.appendChild(h('option', { value: v }, v ? v + '°' : 'Free'));
    sel.value = String(S.rotStep);
    sel.addEventListener('change', () => setRotStep(+sel.value));
    return h('div', { class: 'ps-ctx-group' },
      h('span', { class: 'ps-ctx-label', 'data-tip': 'Angle|How much the selection is turned. Type an exact angle in degrees.' }, 'Angle'), inp, ctxLabel('°'),
      ctxBtn(null, 'fa-rotate-left', () => rotateSelectionBy(-step), `Turn left ${step}°`),
      ctxBtn(null, 'fa-rotate-right', () => rotateSelectionBy(step), `Turn right ${step}°`),
      h('span', { class: 'ps-ctx-label', 'data-tip': 'Rotate step|The top dot turns in steps of this many degrees (like 45°, 15° or 5°). Free = any angle. Hold Shift while turning to do the opposite.' }, 'Step'), sel,
      ctxChips([{ v: false, label: 'Smooth', tip: 'Smooth edges|Turned pictures get soft, clean edges (best for drawings and photos)' },
        { v: true, label: 'Sharp', icon: 'fa-chess-board', tip: 'Sharp pixels|No blending — every pixel stays a solid color (best for pixel art)' }], !!S.rotSharp, (v) => setRotSharp(v)));
  }
  // corners in document coordinates: top-left, top-right, bottom-right, bottom-left
  function trCornersDoc() {
    if (TR.persp && TR.quad) return TR.quad.map((q) => ({ x: q.x, y: q.y }));
    const m = trMatrix(), w = TR.b.w, hh = TR.b.h;
    return [[0, 0], [w, 0], [w, hh], [0, hh]].map(([x, y]) => { const p = m.transformPoint(new DOMPoint(x, y)); return { x: p.x, y: p.y }; });
  }
  function trCorners() { return trCornersDoc().map((p) => docToScreen(p.x, p.y)); }
  function pointInPoly(pt, poly) {
    let inside = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const a = poly[i], b = poly[j];
      if ((a.y > pt.y) !== (b.y > pt.y) && pt.x < ((b.x - a.x) * (pt.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
    }
    return inside;
  }
  // ---- Perspective (4 free corners, like FlipaClip) ----
  // Homography that maps the unit square (0,0)(1,0)(1,1)(0,1) onto quad q (Heckbert's square-to-quad).
  function squareToQuad(q) {
    const [p0, p1, p2, p3] = q;
    const dx1 = p1.x - p2.x, dx2 = p3.x - p2.x, dx3 = p0.x - p1.x + p2.x - p3.x;
    const dy1 = p1.y - p2.y, dy2 = p3.y - p2.y, dy3 = p0.y - p1.y + p2.y - p3.y;
    let g = 0, hh = 0;
    if (Math.abs(dx3) > 1e-9 || Math.abs(dy3) > 1e-9) {
      const den = dx1 * dy2 - dx2 * dy1 || 1e-9;
      g = (dx3 * dy2 - dx2 * dy3) / den; hh = (dx1 * dy3 - dx3 * dy1) / den;
    }
    return [p1.x - p0.x + g * p1.x, p3.x - p0.x + hh * p3.x, p0.x, p1.y - p0.y + g * p1.y, p3.y - p0.y + hh * p3.y, p0.y, g, hh, 1];
  }
  function inv3(m) {
    const [a, b, c, d, e, f, g, hh, i] = m;
    const A = e * i - f * hh, B = -(d * i - f * g), C = d * hh - e * g;
    const det = a * A + b * B + c * C; if (Math.abs(det) < 1e-12) return null;
    const k = 1 / det;
    return [A * k, -(b * i - c * hh) * k, (b * f - c * e) * k, B * k, (a * i - c * g) * k, -(a * f - c * d) * k, C * k, -(a * hh - b * g) * k, (a * e - b * d) * k];
  }
  // Render the floating piece warped onto TR.quad. hq = smooth (bilinear); otherwise fast preview.
  function computeWarp(hq) {
    const w = TR.b.w, hh = TR.b.h, d = S.doc, q = TR.quad;
    if (!TR.fdata) TR.fdata = TR.float.getContext('2d').getImageData(0, 0, w, hh).data;
    const xs = q.map((p) => p.x), ys = q.map((p) => p.y);
    const x0 = clamp(Math.floor(Math.min(...xs)), 0, d.w), y0 = clamp(Math.floor(Math.min(...ys)), 0, d.h);
    const x1 = clamp(Math.ceil(Math.max(...xs)), 0, d.w), y1 = clamp(Math.ceil(Math.max(...ys)), 0, d.h);
    const bw = x1 - x0, bh = y1 - y0; TR.warpDirty = false;
    const M = inv3(squareToQuad(q));
    if (bw < 1 || bh < 1 || !M) { TR.warp = null; return null; }
    const st = hq ? 1 : Math.max(1, Math.ceil(Math.sqrt((bw * bh) / 900000))); // preview at lower res on big areas
    const ow = Math.ceil(bw / st), oh = Math.ceil(bh / st);
    const out = new ImageData(ow, oh), od = out.data, sd = TR.fdata;
    const [m0, m1, m2, m3, m4, m5, m6, m7, m8] = M;
    const px = (ix, iy) => (ix < 0 || iy < 0 || ix >= w || iy >= hh ? -1 : (iy * w + ix) * 4);
    for (let yy = 0; yy < oh; yy++) {
      const Y = y0 + (yy + 0.5) * st;
      for (let xx = 0; xx < ow; xx++) {
        const X = x0 + (xx + 0.5) * st;
        const W = m6 * X + m7 * Y + m8; if (W <= 1e-9) continue;
        const u = ((m0 * X + m1 * Y + m2) / W) * w, v = ((m3 * X + m4 * Y + m5) / W) * hh;
        if (u < -0.5 || v < -0.5 || u > w + 0.5 || v > hh + 0.5) continue;
        const o = (yy * ow + xx) * 4;
        if (!hq) { const k = px(clamp(u | 0, 0, w - 1), clamp(v | 0, 0, hh - 1)); od[o] = sd[k]; od[o + 1] = sd[k + 1]; od[o + 2] = sd[k + 2]; od[o + 3] = sd[k + 3]; continue; }
        const fx = u - 0.5, fy = v - 0.5, ix = Math.floor(fx), iy = Math.floor(fy), tx = fx - ix, ty = fy - iy;
        let A = 0, Rr = 0, G = 0, Bb = 0;
        const add = (k, wt) => { if (k < 0 || wt <= 0) return; const a = sd[k + 3] * wt; A += a; Rr += sd[k] * a; G += sd[k + 1] * a; Bb += sd[k + 2] * a; };
        add(px(ix, iy), (1 - tx) * (1 - ty)); add(px(ix + 1, iy), tx * (1 - ty)); add(px(ix, iy + 1), (1 - tx) * ty); add(px(ix + 1, iy + 1), tx * ty);
        if (A <= 0) continue;
        od[o] = Rr / A; od[o + 1] = G / A; od[o + 2] = Bb / A; od[o + 3] = A;
      }
    }
    const c = mkCanvas(ow, oh); c.getContext('2d').putImageData(out, 0, 0);
    TR.warp = { c, x: x0, y: y0, w: bw, h: bh };
    return TR.warp;
  }
  function setPerspective(on) {
    if (!TR.active) return;
    if (on && !TR.persp) { TR.quad = trCornersDoc(); TR.persp = true; TR.warpDirty = true; toast('Perspective: drag any corner on its own to tilt it. Edge squares move a whole side.'); }
    else if (!on && TR.persp) { TR.persp = false; TR.quad = null; TR.warp = null; toast('Back to normal resize'); }
    liveChanged(); buildContext();
  }
  function trRotHandle(c) {
    const mx = (c[0].sx + c[1].sx) / 2, my = (c[0].sy + c[1].sy) / 2, cx = (c[0].sx + c[2].sx) / 2, cy = (c[0].sy + c[2].sy) / 2;
    let vx = mx - cx, vy = my - cy; const len = Math.hypot(vx, vy) || 1; vx /= len; vy /= len;
    return { sx: mx + vx * 28, sy: my + vy * 28, mx, my };
  }
  // edge-middle handles (top, right, bottom, left), in document coordinates
  function trSidesDoc() {
    if (TR.persp && TR.quad) { const q = TR.quad; return [0, 1, 2, 3].map((i) => { const a = q[i], b = q[(i + 1) % 4]; return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }; }); }
    const m = trMatrix(), w = TR.b.w, hh = TR.b.h;
    return [[w / 2, 0], [w, hh / 2], [w / 2, hh], [0, hh / 2]].map(([x, y]) => m.transformPoint(new DOMPoint(x, y)));
  }
  function trHit(p) {
    const c = trCorners(), rh = trRotHandle(c);
    if (!TR.persp && Math.hypot(p.sx - rh.sx, p.sy - rh.sy) < 11) return 'rotate';
    for (let i = 0; i < 4; i++) if (Math.hypot(p.sx - c[i].sx, p.sy - c[i].sy) < 11) { TR.hitCorner = i; return 'scale'; }
    const sd = trSidesDoc();
    for (let i = 0; i < 4; i++) { const q = docToScreen(sd[i].x, sd[i].y); if (Math.hypot(p.sx - q.sx, p.sy - q.sy) < 10) { TR.hitSide = i; return 'side'; } }
    if (TR.persp) return pointInPoly(p, TR.quad) ? 'move' : null;
    const lp = trMatrix().inverse().transformPoint(new DOMPoint(p.x, p.y));
    if (lp.x >= 0 && lp.y >= 0 && lp.x <= TR.b.w && lp.y <= TR.b.h) return 'move';
    return null;
  }
  // PowerPoint-style handle set: outline, 4 corner + 4 edge handles, rotate dot on a stem
  function drawHandleSet(g, c, sides, rh, persp) {
    g.save();
    const col = '#8b5cf6'; // Paint Studio purple: dashed border + square handles (normal resize and perspective look the same)
    g.strokeStyle = col; g.lineWidth = 1.5; g.setLineDash([7, 5]);
    g.beginPath(); c.forEach((p, i) => (i ? g.lineTo(p.sx, p.sy) : g.moveTo(p.sx, p.sy))); g.closePath(); g.stroke(); g.setLineDash([]);
    const sq = (p, r) => { g.fillStyle = col; g.fillRect(Math.round(p.sx - r), Math.round(p.sy - r), r * 2, r * 2); };
    if (rh) { g.beginPath(); g.moveTo(rh.mx, rh.my); g.lineTo(rh.sx, rh.sy); g.strokeStyle = col; g.lineWidth = 2.5; g.stroke(); }
    for (const p of sides) sq(p, 4.5);
    for (const p of c) sq(p, 6.5);
    if (rh) { g.beginPath(); g.arc(rh.sx, rh.sy, 7.5, 0, Math.PI * 2); g.fillStyle = col; g.fill(); }
    g.restore();
  }
  function drawTransformHandles(g) {
    const c = trCorners(), sides = trSidesDoc().map((d) => docToScreen(d.x, d.y));
    drawHandleSet(g, c, sides, TR.persp ? null : trRotHandle(c), TR.persp);
  }
  // Handles shown right on a selection with the Select tool, so you can resize it straight away
  function selHandlePoints() {
    const b = S.sel && clipRect(S.sel.bounds); if (!b) return null;
    const c = [[b.x, b.y], [b.x + b.w, b.y], [b.x + b.w, b.y + b.h], [b.x, b.y + b.h]].map(([x, y]) => docToScreen(x, y));
    const sides = [[b.x + b.w / 2, b.y], [b.x + b.w, b.y + b.h / 2], [b.x + b.w / 2, b.y + b.h], [b.x, b.y + b.h / 2]].map(([x, y]) => docToScreen(x, y));
    return { c, sides, rh: trRotHandle(c) };
  }
  function drawSelHandles(g) { const hp = selHandlePoints(); if (hp) drawHandleSet(g, hp.c, hp.sides, hp.rh, false); }
  function selHandleHit(p) {
    const hp = selHandlePoints(); if (!hp) return false;
    return [...hp.c, ...hp.sides, { sx: hp.rh.sx, sy: hp.rh.sy }].some((q) => Math.hypot(p.sx - q.sx, p.sy - q.sy) < 11);
  }
  // start dragging one of the transform handles (shared by the Move tool and the selection handles)
  function startTrDrag(p, hit, L) {
    DR = { kind: 'tr-' + hit, side: TR.hitSide, corner: TR.hitCorner, start: p, tx: TR.tx, ty: TR.ty, sx: TR.sx, sy: TR.sy, rot: TR.rot,
      c0: trCornersDoc(), quad0: TR.quad ? TR.quad.map((q) => ({ ...q })) : null,
      d0: Math.hypot(p.x - (TR.cx + TR.tx), p.y - (TR.cy + TR.ty)) || 1, a0: Math.atan2(p.y - (TR.cy + TR.ty), p.x - (TR.cx + TR.tx)), targets: hit === 'move' ? guideTargets(L) : null };
  }
  function commitTransform() {
    if (!TR.active) return;
    const L = TR.layer; const identity = !TR.persp && !TR.tx && !TR.ty && TR.sx === 1 && TR.sy === 1 && !TR.rot;
    const m = trDrawMatrix();
    TRK = null;
    if (TR.persp) {
      const wp = computeWarp(true);
      if (wp) { L.ctx.save(); L.ctx.imageSmoothingQuality = 'high'; L.ctx.drawImage(wp.c, wp.x, wp.y, wp.w, wp.h); L.ctx.restore(); }
      TR.active = false;
      if (S.sel && TR.fromSel) {
        const q = TR.quad, np = new Path2D(); q.forEach((pt, i) => (i ? np.lineTo(pt.x, pt.y) : np.moveTo(pt.x, pt.y))); np.closePath();
        const xs = q.map((pt) => pt.x), ys = q.map((pt) => pt.y);
        setSelection(np, { x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) });
      }
      recordPixelEdit(L, fullRect(), 'Perspective', null);
      if (TR.autoDeselect) clearSelection();
      TR.float = null; TR.fdata = null; TR.warp = null; TR.persp = false; TR.quad = null; bumpLayer(L); buildContext();
      return;
    }
    const base = identity ? null : cropCanvas(L.canvas, fullRect()); // the layer with the piece lifted out (to start again from the original)
    drawFloat(L.ctx);
    TR.active = false;
    if (!identity) {
      if (S.sel && TR.fromSel) {
        const s0 = TR.sel0 || { path: S.sel.path, outline: S.sel.outline, rule: S.sel.rule };
        const delta = m.multiply(new DOMMatrix().translateSelf(-TR.b.x, -TR.b.y));
        const np = new Path2D(); np.addPath(s0.path, delta);
        let no = null; if (s0.outline) { no = new Path2D(); no.addPath(s0.outline, delta); }
        const cs = [[TR.b.x, TR.b.y], [TR.b.x + TR.b.w, TR.b.y], [TR.b.x + TR.b.w, TR.b.y + TR.b.h], [TR.b.x, TR.b.y + TR.b.h]].map(([x, y]) => delta.transformPoint(new DOMPoint(x, y)));
        const xs = cs.map((q) => q.x), ys = cs.map((q) => q.y);
        setSelection(np, { x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) }, s0.rule, null, no);
      }
      recordPixelEdit(L, fullRect(), 'Move / resize', null);
      if (!TR.fromSel && !L.isMask && L.mask) { // the mask is linked: it moves, turns and stretches with its layer
        const d = S.doc, mb = cropCanvas(L.mask, fullRect()), delta = m.multiply(new DOMMatrix().translateSelf(-TR.b.x, -TR.b.y));
        const mg = L.maskCtx; mg.save(); mg.setTransform(1, 0, 0, 1, 0, 0); mg.fillStyle = '#ffffff'; mg.fillRect(0, 0, d.w, d.h);
        mg.setTransform(delta); mg.imageSmoothingQuality = 'high'; mg.drawImage(mb, 0, 0); mg.restore();
        const ma = cropCanvas(L.mask, fullRect()), e1 = H.undo.pop(); H.bytes -= e1.bytes;
        const putMask = (c) => { if (!L.mask) return; L.maskCtx.clearRect(0, 0, d.w, d.h); L.maskCtx.drawImage(c, 0, 0); L.version++; L.thumbDirty = true; invalidate(); };
        pushHistory({ label: e1.label, bytes: e1.bytes + d.w * d.h * 8, undo() { e1.undo(); putMask(mb); }, redo() { e1.redo(); putMask(ma); } });
      }
    }
    if (TR.autoDeselect) clearSelection();
    bumpLayer(L);
    if (!identity && !(TR.fromSel && !S.sel)) { // remember it, so the next move / turn of the same thing starts from the original pixels
      TRK = { layer: L, doc: S.doc, ver: L.version, base, float: TR.float, b: TR.b, cx: TR.cx, cy: TR.cy, tx: TR.tx, ty: TR.ty, sx: TR.sx, sy: TR.sy, rot: TR.rot,
        fromSel: TR.fromSel, sel0: TR.sel0, selObj: S.sel };
    }
    TR.float = null; buildContext();
  }
  // Exact width / height boxes while moving / resizing (like PowerPoint's Size boxes)
  const TRI = { w: null, h: null, lock: null };
  function transformSizeInputs() {
    const mk = () => h('input', { type: 'number', min: 1, max: 16384, class: 'ps-ctx-num' });
    const w = mk(), hh = mk();
    const lock = h('input', { type: 'checkbox', checked: TRI.lockOn !== false });
    TRI.w = w; TRI.h = hh; TRI.lock = lock;
    const apply = (which) => {
      if (!TR.active) return;
      const cw = TR.b.w * Math.abs(TR.sx), ch = TR.b.h * Math.abs(TR.sy);
      let nw = Math.max(1, +w.value || cw), nh = Math.max(1, +hh.value || ch);
      if (lock.checked) { if (which === 'w') nh = (nw * ch) / cw; else nw = (nh * cw) / ch; }
      TR.sx = Math.sign(TR.sx || 1) * (nw / TR.b.w); TR.sy = Math.sign(TR.sy || 1) * (nh / TR.b.h);
      liveChanged(); syncTransformInputs(which);
    };
    w.addEventListener('input', () => apply('w')); hh.addEventListener('input', () => apply('h'));
    lock.addEventListener('change', () => { TRI.lockOn = lock.checked; });
    setTimeout(() => syncTransformInputs(), 0);
    return h('div', { class: 'ps-ctx-group', 'data-tip': 'Size|Type an exact width or height. Untick "Keep shape" to stretch it wider or taller. You can also drag the dots on the edges.' },
      ctxLabel('W'), w, ctxLabel('H'), hh, h('label', { class: 'ps-check', style: 'margin-left:4px' }, lock, ' Keep shape'));
  }
  function syncTransformInputs(skip) {
    if (!TR.active || !TRI.w || !TRI.w.isConnected) return;
    const cw = Math.round(TR.b.w * Math.abs(TR.sx)), ch = Math.round(TR.b.h * Math.abs(TR.sy));
    if (skip !== 'w' && document.activeElement !== TRI.w) TRI.w.value = cw;
    if (skip !== 'h' && document.activeElement !== TRI.h) TRI.h.value = ch;
    if (TRI.rot && TRI.rot.isConnected && document.activeElement !== TRI.rot) TRI.rot.value = rotDeg();
  }
  function cancelTransform() {
    if (!TR.active) return;
    const L = TR.layer; L.ctx.clearRect(0, 0, S.doc.w, S.doc.h); L.ctx.drawImage(W.pre, 0, 0);
    TR.active = false; TR.float = null; TR.fdata = null; TR.warp = null; TR.persp = false; TR.quad = null;
    if (TR.autoDeselect) clearSelection();
    bumpLayer(L);
    const k = TR.resumed; TR.resumed = null;
    if (k && (k.fromSel ? S.sel === k.selObj : !S.sel)) { k.ver = L.version; TRK = k; } // cancelled: the remembered original is still good
    buildContext();
  }
  function trBBox() {
    const ps = trCornersDoc();
    const xs = ps.map((q) => q.x), ys = ps.map((q) => q.y), x0 = Math.min(...xs), y0 = Math.min(...ys);
    return { x: x0, y: y0, w: Math.max(...xs) - x0, h: Math.max(...ys) - y0 };
  }

  // ------------------------------------------------------------------
  // Smart guides (like PowerPoint): line up with the canvas & other layers
  // ------------------------------------------------------------------
  const BC = new Map(); // layer content-bounds cache
  function cachedBounds(L) {
    if (L.text && L.textBounds) return L.textBounds;
    const c = BC.get(L.id);
    if (c && c.ver === L.version && c.w === L.canvas.width && c.h === L.canvas.height) return c.b;
    const b = contentBounds(L); BC.set(L.id, { ver: L.version, w: L.canvas.width, h: L.canvas.height, b }); return b;
  }
  function guideTargets(skip) {
    if (!S.smartGuides || !S.doc) return null;
    const d = S.doc, xs = [], ys = [];
    const addBox = (b) => {
      xs.push({ v: b.x, a: b.y, b: b.y + b.h }, { v: b.x + b.w / 2, a: b.y, b: b.y + b.h }, { v: b.x + b.w, a: b.y, b: b.y + b.h });
      ys.push({ v: b.y, a: b.x, b: b.x + b.w }, { v: b.y + b.h / 2, a: b.x, b: b.x + b.w }, { v: b.y + b.h, a: b.x, b: b.x + b.w });
    };
    addBox({ x: 0, y: 0, w: d.w, h: d.h });
    for (const L of d.layers) {
      if (L === skip || L.isGroup || !L.visible || L.reference || ancestorHidden(L)) continue;
      const b = cachedBounds(L);
      if (b && !(b.x <= 0 && b.y <= 0 && b.w >= d.w && b.h >= d.h)) addBox(b); // skip full-canvas backgrounds (same as the canvas)
    }
    return { xs, ys };
  }
  const snapOff = (e) => !S.smartGuides || (e && (e.ctrlKey || e.metaKey));
  function snapThreshold() { return 7 / S.view.zoom; }
  function bestSnap(vals, list) {
    let best = null; const thr = snapThreshold();
    for (const m of vals) for (const t of list) { const dd = t.v - m; if (Math.abs(dd) <= thr && (!best || Math.abs(dd) < Math.abs(best))) best = dd; }
    return best || 0;
  }
  function guideLines(box, T) {
    const out = [], seen = new Set(), eps = 0.51;
    for (const m of [box.x, box.x + box.w / 2, box.x + box.w]) for (const t of T.xs) if (Math.abs(t.v - m) < eps && !seen.has('x' + t.v)) { seen.add('x' + t.v); out.push({ axis: 'x', v: t.v, a: Math.min(t.a, box.y), b: Math.max(t.b, box.y + box.h) }); }
    for (const m of [box.y, box.y + box.h / 2, box.y + box.h]) for (const t of T.ys) if (Math.abs(t.v - m) < eps && !seen.has('y' + t.v)) { seen.add('y' + t.v); out.push({ axis: 'y', v: t.v, a: Math.min(t.a, box.x), b: Math.max(t.b, box.x + box.w) }); }
    return out;
  }
  // Snap a moving box. Returns how much to shift it and sets the guide lines.
  function snapBox(box, T, e) {
    if (!T || snapOff(e)) { S.guides = []; return { dx: 0, dy: 0 }; }
    const dx = bestSnap([box.x, box.x + box.w / 2, box.x + box.w], T.xs), dy = bestSnap([box.y, box.y + box.h / 2, box.y + box.h], T.ys);
    S.guides = guideLines({ x: box.x + dx, y: box.y + dy, w: box.w, h: box.h }, T);
    return { dx, dy };
  }
  // Snap a single point (shape corners, crop box, gradient ends...)
  function snapPoint(p, T, e) {
    if (!T || snapOff(e)) { S.guides = []; return { x: p.x, y: p.y }; }
    const q = { x: p.x + bestSnap([p.x], T.xs), y: p.y + bestSnap([p.y], T.ys) };
    S.guides = guideLines({ x: q.x, y: q.y, w: 0, h: 0 }, T);
    return q;
  }
  function setSmartGuides(on, quiet) {
    S.smartGuides = !!on; S.guides = [];
    try { localStorage.setItem('ctsPaintSmartGuides', on ? '1' : '0'); } catch (e) { /* ignore */ }
    updateTopbar(); requestRender();
    if (!quiet) toast(on ? 'Smart guides on — things snap into line as you move them (hold Ctrl to skip)' : 'Smart guides off');
  }

  // ------------------------------------------------------------------
  // Gradient & crop
  // ------------------------------------------------------------------
  function drawGradient(a, b) {
    const g = bufBegin(), d = S.doc, gr = S.gradient;
    const { r, g: gg, b: bb } = hexToRgb(S.color);
    const c2 = gr.to === 'transparent' ? `rgba(${r},${gg},${bb},0)` : S.color2;
    let grad;
    if (gr.type === 'diamond') { // four linear gradients, one per quarter: the color depends on |x| + |y|
      const len = Math.max(1, Math.hypot(b.x - a.x, b.y - a.y)), ang = Math.atan2(b.y - a.y, b.x - a.x), far = Math.hypot(d.w, d.h) * 2;
      g.save(); g.translate(a.x, a.y); g.rotate(ang);
      for (let q = 0; q < 4; q++) {
        g.save(); g.rotate((q * Math.PI) / 2);
        const lg = g.createLinearGradient(0, 0, len, len);
        lg.addColorStop(0, S.color); lg.addColorStop(0.5, c2); lg.addColorStop(1, c2);
        g.beginPath(); g.moveTo(-1, -1); g.lineTo(far, -1); g.lineTo(far, far); g.lineTo(-1, far); g.closePath();
        g.fillStyle = lg; g.fill(); g.restore();
      }
      g.restore(); return;
    }
    if (gr.type === 'conic' && g.createConicGradient) {
      grad = g.createConicGradient(Math.atan2(b.y - a.y, b.x - a.x), a.x, a.y);
      grad.addColorStop(0, S.color); grad.addColorStop(1, c2);
      g.fillStyle = grad; g.fillRect(0, 0, d.w, d.h); return;
    }
    if (gr.type === 'radial') grad = g.createRadialGradient(a.x, a.y, 0, a.x, a.y, Math.max(1, Math.hypot(b.x - a.x, b.y - a.y)));
    else if (gr.type === 'reflect') { grad = g.createLinearGradient(2 * a.x - b.x, 2 * a.y - b.y, b.x, b.y); grad.addColorStop(0, c2); grad.addColorStop(0.5, S.color); grad.addColorStop(1, c2); }
    else grad = g.createLinearGradient(a.x, a.y, b.x, b.y);
    if (gr.type !== 'reflect') { grad.addColorStop(0, S.color); grad.addColorStop(1, c2); }
    g.fillStyle = grad; g.fillRect(0, 0, d.w, d.h);
  }
  // true when every pixel of the layer (or the selection on it) is fully opaque
  function layerIsSolid(L) {
    const d = S.doc, r = clipRect(S.sel ? S.sel.bounds : fullRect()); if (!r) return false;
    let data; try { data = L.ctx.getImageData(r.x, r.y, r.w, r.h).data; } catch (e) { return false; }
    const step = Math.max(1, Math.floor(Math.sqrt((r.w * r.h) / 40000)));
    for (let y = 0; y < r.h; y += step) for (let x = 0; x < r.w; x += step) if (data[(y * r.w + x) * 4 + 3] < 250) return false;
    return true;
  }
  let CR = null; // pending crop box
  const CROP_RATIOS = { free: 0, '1:1': 1, '16:9': 16 / 9, '4:3': 4 / 3 };
  function cropBoxFrom(a, b, shift) {
    let dx = b.x - a.x, dy = b.y - a.y; const r = CROP_RATIOS[S.crop.ratio] || (shift ? 1 : 0);
    if (r) { if (Math.abs(dx) / r > Math.abs(dy)) dy = Math.sign(dy || 1) * Math.abs(dx) / r; else dx = Math.sign(dx || 1) * Math.abs(dy) * r; }
    return { x: Math.min(a.x, a.x + dx), y: Math.min(a.y, a.y + dy), w: Math.abs(dx), h: Math.abs(dy) };
  }
  function applyCrop() {
    if (!CR) { toast('Drag a box on the canvas first'); return; }
    const r = CR; CR = null; cropDoc(r);
  }
  function cancelCrop() { if (!CR) return; CR = null; requestRender(); if (S.tool === 'crop') buildContext(); }
  function cropToSelection() {
    if (!S.sel) { toast('Select something first'); return; }
    finishInteractions('tool'); cropDoc(S.sel.bounds);
  }

  function flipActive(axis) {
    const L = activeLayer(); if (!canEdit(L)) return;
    if (L.text) rasterizeText(L);
    const was = TR.active;
    if (was && TR.persp) { const q = TR.quad; TR.quad = axis === 'x' ? [q[1], q[0], q[3], q[2]] : [q[3], q[2], q[1], q[0]]; TR.warpDirty = true; liveChanged(); return; }
    if (!was && !beginTransform()) return;
    if (axis === 'x') TR.sx *= -1; else TR.sy *= -1;
    if (!was) commitTransform(); else requestRender();
    invalidate();
  }

  // ------------------------------------------------------------------
  // Text layers
  // ------------------------------------------------------------------
  const TEXT_STYLES = {
    plain: { outlineK: 0, shadow: false, glow: false },
    outline: { outlineK: 0.07, shadow: false, glow: false },
    thumbnail: { outlineK: 0.1, shadow: true, glow: false },
    shadow: { outlineK: 0, shadow: true, glow: false },
    glow: { outlineK: 0, shadow: false, glow: true },
  };
  function defaultText(p) {
    const size = Math.round(clamp(Math.min(S.doc.w, S.doc.h) * 0.1, 16, 220));
    return { str: 'Your text', x: Math.round(p.x), y: Math.round(p.y - size / 2), font: 'Arial Black', size, color: S.color, outlineColor: '#000000', outline: Math.max(2, Math.round(size * 0.1)), shadow: true, glow: false, bold: false, align: 'left', style: 'thumbnail' };
  }
  function renderTextLayer(L, quiet) {
    const t = L.text, g = L.ctx, d = S.doc;
    g.clearRect(0, 0, d.w, d.h);
    if (!t || !t.str) { L.textBounds = null; if (!quiet) bumpLayer(L); else L.version++; return; }
    g.save();
    g.font = `${t.bold ? 'bold ' : ''}${t.size}px "${t.font}", Arial, sans-serif`;
    g.textBaseline = 'top'; g.textAlign = t.align; g.lineJoin = 'round'; g.miterLimit = 2;
    const lines = t.str.split('\n'), lh = t.size * 1.15;
    const maxW = Math.max(1, ...lines.map((s) => g.measureText(s).width));
    const ax = t.align === 'center' ? t.x + maxW / 2 : t.align === 'right' ? t.x + maxW : t.x;
    const pass = () => lines.forEach((s, i) => {
      const y = t.y + i * lh;
      if (t.outline > 0) { g.lineWidth = t.outline * 2; g.strokeStyle = t.outlineColor; g.strokeText(s, ax, y); }
      g.fillStyle = t.color; g.fillText(s, ax, y);
    });
    if (t.shadow) {
      g.save(); const off = Math.max(2, t.size * 0.06);
      g.shadowColor = 'rgba(0,0,0,0.55)'; g.shadowOffsetX = off; g.shadowOffsetY = off; g.shadowBlur = t.size * 0.08; pass(); g.restore();
    }
    if (t.glow) {
      g.save(); g.shadowColor = t.outlineColor; g.shadowBlur = t.size * 0.35; g.fillStyle = t.outlineColor;
      for (let k = 0; k < 2; k++) lines.forEach((s, i) => g.fillText(s, ax, t.y + i * lh));
      g.restore();
    }
    pass();
    g.restore();
    const pad = t.outline + (t.glow ? t.size * 0.4 : 0) + (t.shadow ? t.size * 0.14 : 0) + 2;
    L.textBounds = { x: t.x - pad, y: t.y - pad, w: maxW + pad * 2, h: lh * lines.length + pad * 2 };
    if (!quiet) bumpLayer(L); else { L.version++; L.thumbDirty = true; }
  }
  function textLayerAt(p) {
    const ls = S.doc.layers;
    for (let i = ls.length - 1; i >= 0; i--) {
      const L = ls[i], b = L.textBounds;
      if (L.visible && L.text && b && p.x >= b.x && p.y >= b.y && p.x <= b.x + b.w && p.y <= b.y + b.h) return L;
    }
    return null;
  }
  const TX = { layer: null, before: null, isNew: false };
  function openTextEditor(L, isNew) {
    TX.layer = L; TX.isNew = isNew; TX.before = JSON.stringify(L.text);
    E.textPanel.hidden = false;
    if (L.text && !FONTS.isReady(L.text.font)) FONTS.ensure(L.text.font).then((ok) => { if (ok && TX.layer === L) renderTextLayer(L); });
    syncTextPanel();
    setTimeout(() => { E.textInput.focus(); if (isNew) E.textInput.select(); }, 0);
    requestRender();
  }
  function syncTextPanel() {
    const t = TX.layer && TX.layer.text; if (!t) return;
    FONTS.ensureOption(E.textFont, t.font);
    E.textInput.value = t.str; E.textFont.value = t.font; E.textSize.value = t.size; E.textSizeVal.textContent = t.size;
    E.textOutline.value = t.outline; E.textOutlineVal.textContent = t.outline;
    E.textShadow.checked = !!t.shadow; E.textGlow.checked = !!t.glow;
    E.textColor.style.background = t.color; E.textOutlineColor.style.background = t.outlineColor;
    E.textBold.classList.toggle('ps-on', !!t.bold);
    E.panel.querySelectorAll('[data-ps-talign]').forEach((b) => b.classList.toggle('ps-on', b.dataset.psTalign === t.align));
    E.panel.querySelectorAll('[data-ps-tstyle]').forEach((b) => b.classList.toggle('ps-on', b.dataset.psTstyle === t.style));
    [E.textSize, E.textOutline].forEach(syncSlider);
  }
  function updateText(changes) {
    const L = TX.layer; if (!L || !L.text) return;
    Object.assign(L.text, changes);
    if (!('style' in changes) && ('outline' in changes || 'shadow' in changes || 'glow' in changes)) L.text.style = 'custom';
    renderTextLayer(L); syncTextPanel();
  }
  function closeTextEditor() {
    const L = TX.layer; if (!L) return;
    TX.layer = null; E.textPanel.hidden = true; closePicker();
    if (!S.doc || !S.doc.layers.includes(L)) return;
    const empty = !L.text || !L.text.str.trim();
    if (empty) {
      if (TX.isNew) { removeLayerObj(L); refreshLayers(); return; }
      L.text = JSON.parse(TX.before); renderTextLayer(L); deleteLayer(L); return;
    }
    if (TX.isNew) {
      const idx = S.doc.layers.indexOf(L);
      pushHistory({ label: 'Add text', bytes: S.doc.w * S.doc.h * 4, undo() { removeLayerObj(L); }, redo() { insertLayerObj(L, idx); } });
      addRecent(L.text.color);
    } else {
      const before = TX.before, after = JSON.stringify(L.text);
      if (before !== after) pushHistory({ label: 'Edit text', undo() { L.text = JSON.parse(before); renderTextLayer(L, true); }, redo() { L.text = JSON.parse(after); renderTextLayer(L, true); } });
    }
    renderLayerList(); requestRender();
  }

  // ------------------------------------------------------------------
  // Layer operations (with undo)
  // ------------------------------------------------------------------
  function insertLayerObj(L, idx) { const d = S.doc; d.layers.splice(clamp(idx, 0, d.layers.length), 0, L); d.active = d.layers.indexOf(L); d.editMask = false; R.cacheValid = false; }
  function removeLayerObj(L) {
    const d = S.doc, i = d.layers.indexOf(L); if (i < 0) return;
    d.layers.splice(i, 1); if (d.active >= i) d.active = Math.max(0, d.active - 1);
    d.active = clamp(d.active, 0, Math.max(0, d.layers.length - 1)); d.editMask = false; R.cacheValid = false;
  }
  function refreshLayers() { invalidate(); renderLayerList(); syncLayerProps(); }
  // Where a new layer goes: right above the picked one, in the same folder (or at the top inside a picked, open folder)
  function newLayerSpot() {
    const d = S.doc, C = d.layers[d.active];
    if (!C) return { idx: d.layers.length, parent: null };
    if (C.isGroup && !C.collapsed) return { idx: d.active, parent: C.id };
    return { idx: d.active + 1, parent: C.parent || null };
  }
  function placeNew(L) { const sp = newLayerSpot(); L.parent = sp.parent; insertLayerObj(L, sp.idx); return sp.idx; }
  // ---- whole-structure undo (order + folders), used by every folder operation ----
  function snapStruct() { const d = S.doc; return { list: d.layers.slice(), parents: d.layers.map((L) => L.parent || null), active: d.active, editMask: !!d.editMask }; }
  function applyStruct(st) {
    const d = S.doc; d.layers = st.list.slice(); st.list.forEach((L, i) => { L.parent = st.parents[i]; });
    d.active = clamp(st.active, 0, Math.max(0, d.layers.length - 1)); d.editMask = st.editMask; R.cacheValid = false; BC.clear();
  }
  function structEdit(label, fn, bytes) {
    finishInteractions('tool'); discardPreview();
    const before = snapStruct();
    if (fn() === false) { applyStruct(before); refreshLayers(); return false; }
    const after = snapStruct();
    pushHistory({ label, bytes: bytes || 4096, undo() { applyStruct(before); }, redo() { applyStruct(after); } });
    refreshLayers(); return true;
  }
  function addLayer(name, opts) {
    if (!canAddLayer()) return null;
    finishInteractions('tool');
    const d = S.doc, L = makeLayer(name || nextLayerName('Layer'), d.w, d.h), idx = placeNew(L);
    if (!(opts && opts.noHistory)) pushHistory({ label: 'New layer', bytes: 4096, undo() { removeLayerObj(L); }, redo() { insertLayerObj(L, idx); } });
    refreshLayers();
    return L;
  }
  function copyMaskTo(dst, src) { if (src.mask) { const c = mkCanvas(src.mask.width, src.mask.height); c.getContext('2d').drawImage(src.mask, 0, 0); dst.mask = c; dst.maskCtx = c.getContext('2d'); dst.maskOn = src.maskOn; } }
  function cloneNode(src, suffix) {
    const d = S.doc;
    let L;
    if (src.isGroup) { L = makeGroup(src.name + suffix); L.collapsed = src.collapsed; }
    else {
      L = makeLayer(src.name + suffix, d.w, d.h); L.ctx.drawImage(src.canvas, 0, 0);
      Object.assign(L, { alphaLock: src.alphaLock, reference: src.reference, text: src.text ? { ...src.text } : null, textBounds: src.textBounds ? { ...src.textBounds } : null });
    }
    Object.assign(L, { opacity: src.opacity, blend: src.blend, clip: src.clip, visible: src.visible, parent: src.parent || null });
    copyMaskTo(L, src);
    return L;
  }
  function duplicateLayer() {
    const src = curLayer(); if (!src) return;
    const d = S.doc, i = d.active, lo = unitLow(i), unit = d.layers.slice(lo, i + 1);
    if (!canAddLayer(unit.reduce((n, X) => n + (X.isGroup ? 0 : 1) + (X.mask ? 1 : 0), 0))) return;
    if (!src.isGroup) {
      finishInteractions('tool');
      const L = cloneNode(src, ' copy'), idx = i + 1;
      insertLayerObj(L, idx);
      pushHistory({ label: 'Duplicate layer', bytes: d.w * d.h * 4, undo() { removeLayerObj(L); }, redo() { insertLayerObj(L, idx); } });
      refreshLayers(); return;
    }
    structEdit('Duplicate folder', () => {
      const map = new Map(), copies = unit.map((X) => { const c = cloneNode(X, X === src ? ' copy' : ''); map.set(X.id, c.id); return c; });
      copies.forEach((c) => { if (map.has(c.parent)) c.parent = map.get(c.parent); });
      d.layers.splice(i + 1, 0, ...copies); d.active = i + copies.length; d.editMask = false;
    }, d.w * d.h * 4 * unit.length);
  }
  function deleteLayer(L) {
    L = L || curLayer(); const d = S.doc; if (!L) return;
    const i = d.layers.indexOf(L), lo = unitLow(i), unit = d.layers.slice(lo, i + 1);
    if (pixelLayers().length - pixelLayers(unit).length < 1) { toast('You need at least one layer — use Clear instead'); return; }
    if (!L.isGroup) {
      finishInteractions('tool');
      removeLayerObj(L);
      pushHistory({ label: 'Delete layer', bytes: d.w * d.h * 4, undo() { insertLayerObj(L, i); }, redo() { removeLayerObj(L); } });
      refreshLayers(); return;
    }
    structEdit('Delete folder', () => { d.layers.splice(lo, unit.length); d.active = clamp(lo - 1, 0, d.layers.length - 1); d.editMask = false; }, d.w * d.h * 4 * unit.length);
    toast(`Folder “${L.name}” deleted with ${unit.length - 1} thing${unit.length === 2 ? '' : 's'} inside (Undo brings it back)`);
  }
  function mergeDown() {
    const d = S.doc, a = d.active, up = d.layers[a]; if (!up) return;
    if (up.isGroup) { mergeGroup(); return; }
    const b = prevSibling(a);
    if (b < 0) { toast(up.parent ? 'This is the bottom layer of its folder — there is nothing below it to merge into' : 'There is no layer below to merge into'); return; }
    finishInteractions('tool');
    const low = d.layers[b];
    if (low.isGroup) { toast('Below this is a folder — use Merge folder on it first, or drag this layer into it'); return; }
    if (low.locked) { toast('The layer below is locked'); return; }
    if (low.mask) { toast('The layer below has a mask — apply or delete that mask first'); return; }
    const lowText = low.text; snapshotLayer(low);
    low.text = null; low.textBounds = null;
    let upSrc = up.canvas;
    if (up.mask && up.maskOn) { // the hidden parts of a masked layer stay hidden after merging
      const m = scratch('mergeMask'); m.drawImage(up.canvas, 0, 0); m.globalCompositeOperation = 'destination-in'; m.drawImage(maskAlpha(up, up.mask), 0, 0); m.globalCompositeOperation = 'source-over'; upSrc = W.mergeMask;
    }
    if (isClip(d.layers, a) && !isClip(d.layers, b)) { // clipped onto this very layer: only the part inside it
      const m = wctx('mergeClip'); m.globalCompositeOperation = 'source-over'; m.clearRect(0, 0, d.w, d.h); m.drawImage(upSrc, 0, 0);
      m.globalCompositeOperation = 'destination-in'; m.drawImage(low.canvas, 0, 0); m.globalCompositeOperation = 'source-over'; upSrc = W.mergeClip;
    }
    const g = low.ctx; g.save();
    if (up.visible) blendDraw(g, upSrc, up.opacity, up.blend); g.restore();
    const before = cropCanvas(W.pre, fullRect()); let after = null;
    removeLayerObj(up); d.active = d.layers.indexOf(low); bumpLayer(low);
    pushHistory({
      label: 'Merge down', bytes: d.w * d.h * 8,
      undo() { after = cropCanvas(low.canvas, fullRect()); putRect(low, fullRect(), before); low.text = lowText ? { ...lowText } : null; if (low.text) renderTextLayer(low, true); insertLayerObj(up, d.layers.indexOf(low) + 1); },
      redo() { if (after) putRect(low, fullRect(), after); low.text = null; removeLayerObj(up); d.active = d.layers.indexOf(low); },
    });
    refreshLayers();
  }
  // Move the picked layer (or folder with everything in it) one step up / down. Moving into an open folder
  // puts it inside; moving past the top / bottom of a folder takes it out — like Photoshop's Ctrl+] / Ctrl+[.
  function moveUnitStep(dir) {
    const d = S.doc, L = d.layers[d.active]; if (!L) return;
    structEdit('Reorder layers', () => {
      const ls = d.layers, i = ls.indexOf(L), lo = unitLow(i), unit = ls.slice(lo, i + 1);
      if (dir > 0) {
        const ns = nextSibling(i);
        if (ns < 0) { // top of its folder → out of the folder, right above it
          if (!L.parent) return false;
          const G = layerById(L.parent); ls.splice(lo, unit.length); ls.splice(ls.indexOf(G) + 1, 0, ...unit); L.parent = G.parent || null;
        } else if (ls[ns].isGroup && !ls[ns].collapsed) L.parent = ls[ns].id; // into the open folder above, at its bottom
        else { ls.splice(lo, unit.length); ls.splice(ns - unit.length + 1, 0, ...unit); }
      } else {
        const ps = prevSibling(i);
        if (ps < 0) { // bottom of its folder → out of the folder, right below it
          if (!L.parent) return false;
          const G = layerById(L.parent), glo = unitLow(ls.indexOf(G)); ls.splice(lo, unit.length); ls.splice(glo, 0, ...unit); L.parent = G.parent || null;
        } else if (ls[ps].isGroup && !ls[ps].collapsed) { ls.splice(lo, unit.length); ls.splice(ps, 0, ...unit); L.parent = ls[ps + unit.length].id; } // into the open folder below, at its top
        else { const plo = unitLow(ps); ls.splice(lo, unit.length); ls.splice(plo, 0, ...unit); }
      }
      d.active = ls.indexOf(L);
    });
  }
  // drag & drop in the Layers list: put L above / below target, or into a folder
  function moveUnitTo(L, target, where) {
    const d = S.doc; if (!L || !target || L === target) return;
    if (target.isGroup && isInside(target, L.id)) { toast('A folder can\'t go inside itself'); return; }
    if (isInside(target, L.id)) return;
    structEdit('Move layer', () => {
      const ls = d.layers, i = ls.indexOf(L), lo = unitLow(i), unit = ls.slice(lo, i + 1);
      ls.splice(lo, unit.length);
      const ti = ls.indexOf(target);
      if (where === 'into') { L.parent = target.id; ls.splice(ti, 0, ...unit); target.collapsed = false; }
      else if (where === 'above') { L.parent = target.parent || null; ls.splice(ti + 1, 0, ...unit); }
      else { L.parent = target.parent || null; ls.splice(unitLow(ti), 0, ...unit); }
      d.active = ls.indexOf(L);
    });
  }
  function moveLayer(from, to) { // kept for old callers: one step in that direction
    if (to === from) return; S.doc.active = from; moveUnitStep(to > from ? 1 : -1);
  }
  function nextFolderName() { const d = S.doc; d.folderCounter = (d.folderCounter || 0) + 1; return 'Folder ' + d.folderCounter; }
  // Put the picked layer (or folder) into a new folder — Ctrl+G
  function groupActive() {
    const d = S.doc, C = curLayer(); if (!C) return;
    let G = null;
    structEdit('New folder', () => {
      G = makeGroup(nextFolderName()); const i = d.layers.indexOf(C);
      G.parent = C.parent || null; d.layers.splice(i + 1, 0, G); C.parent = G.id; d.active = i + 1; d.editMask = false;
    });
    toast(`“${C.name}” is now in “${G.name}”. Drag more layers onto the folder to add them.`);
  }
  function ungroup() {
    const d = S.doc, G = curLayer(); if (!G || !G.isGroup) { toast('Pick a folder first'); return; }
    const lost = (G.mask ? 1 : 0) || G.opacity < 1 || (G.blend && G.blend !== 'pass-through');
    structEdit('Ungroup folder', () => {
      const gi = d.layers.indexOf(G);
      d.layers.forEach((X) => { if (X.parent === G.id) X.parent = G.parent || null; });
      d.layers.splice(gi, 1); d.active = clamp(gi - 1, 0, d.layers.length - 1); d.editMask = false;
    });
    toast(lost ? 'Folder removed — its opacity / blend / mask are gone too (Undo brings them back)' : 'Folder removed — its layers are still here');
  }
  // Squash a whole folder into one layer (keeps the folder's opacity, blend and mask)
  function mergeGroup() {
    const d = S.doc, G = curLayer(); if (!G || !G.isGroup) return;
    const gi = d.layers.indexOf(G), lo = unitLow(gi);
    if (gi === lo) { toast('This folder is empty'); return; }
    const M = makeLayer(G.name, d.w, d.h), kids = treeKids(d.layers);
    composeSibs(M.ctx, kids.get(G.id) || [], kids, null, (L) => L.reference, 0);
    Object.assign(M, { parent: G.parent || null, opacity: G.opacity, blend: nodeBlend(G), visible: G.visible, clip: G.clip });
    copyMaskTo(M, G);
    structEdit('Merge folder', () => { d.layers.splice(lo, gi - lo + 1, M); d.active = lo; d.editMask = false; }, d.w * d.h * 4);
    toast(`Folder “${G.name}” merged into one layer`);
  }
  function toggleCollapse(G) { G.collapsed = !G.collapsed; if (G.collapsed) { const C = curLayer(); if (C && isInside(C, G.id)) { S.doc.active = S.doc.layers.indexOf(G); S.doc.editMask = false; syncLayerProps(); invalidate(); } } renderLayerList(); }
  // ---- masks ----
  function setMask(L, c) { L.mask = c; L.maskCtx = c ? c.getContext('2d') : null; L._mA = null; L.version++; L.thumbDirty = true; R.cacheValid = false; invalidate(); }
  function addMask(mode) {
    const d = S.doc, L = curLayer(); if (!L) return;
    if (L.mask) { setMaskEdit(true); return; }
    if (!canAddLayer()) return;
    if (mode === 'sel' && !S.sel) { toast('Select something first — it stays visible, the rest gets hidden'); return; }
    finishInteractions('tool'); discardPreview();
    const c = mkCanvas(d.w, d.h), g = c.getContext('2d');
    g.fillStyle = mode === 'black' || mode === 'sel' ? '#000000' : '#ffffff'; g.fillRect(0, 0, d.w, d.h);
    if (mode === 'sel') { const t = mkCanvas(d.w, d.h), tg = t.getContext('2d'); tg.fillStyle = '#ffffff'; tg.fillRect(0, 0, d.w, d.h); tg.globalCompositeOperation = 'destination-in'; tg.drawImage(selMask(), 0, 0); g.drawImage(t, 0, 0); }
    setMask(L, c); L.maskOn = true; d.editMask = true;
    pushHistory({ label: 'Add mask', bytes: d.w * d.h * 4, undo() { setMask(L, null); d.editMask = false; }, redo() { setMask(L, c); d.editMask = true; } });
    setColor('#000000', true); setColor2('#ffffff');
    if (mode === 'sel') clearSelection();
    refreshLayers(); buildContext(); updateHint();
    toast(mode === 'black' ? 'Mask added — everything is hidden. Paint white to bring parts back.' : 'Mask added — paint black to hide, white to bring back (X swaps the colors)');
  }
  function deleteMask(apply) {
    const d = S.doc, L = curLayer(); if (!L || !L.mask) return;
    finishInteractions('tool'); discardPreview();
    const m = L.mask, wasOn = L.maskOn;
    if (apply) {
      if (L.isGroup) { toast('A folder\'s mask can\'t be applied — use Merge folder, then apply'); return; }
      if (L.locked) { toast('This layer is locked'); return; }
      const tb = L.text; snapshotLayer(L); rasterizeText(L);
      const before = cropCanvas(W.pre, fullRect());
      if (wasOn) { L.ctx.save(); L.ctx.globalCompositeOperation = 'destination-in'; L.ctx.drawImage(maskAlpha(L, m), 0, 0); L.ctx.restore(); }
      const after = cropCanvas(L.canvas, fullRect());
      setMask(L, null); d.editMask = false;
      pushHistory({ label: 'Apply mask', bytes: d.w * d.h * 12,
        undo() { putRect(L, fullRect(), before); L.text = tb ? { ...tb } : null; if (L.text) renderTextLayer(L, true); setMask(L, m); L.maskOn = wasOn; },
        redo() { putRect(L, fullRect(), after); L.text = null; setMask(L, null); d.editMask = false; } });
      toast('Mask applied — the hidden parts are now erased for real');
    } else {
      setMask(L, null); d.editMask = false;
      pushHistory({ label: 'Delete mask', bytes: d.w * d.h * 4, undo() { setMask(L, m); L.maskOn = wasOn; }, redo() { setMask(L, null); d.editMask = false; } });
      toast('Mask deleted — the whole layer shows again');
    }
    refreshLayers(); buildContext(); updateHint();
  }
  function toggleMaskOn(L) {
    L = L || curLayer(); if (!L || !L.mask) return;
    const set = (v) => { L.maskOn = v; L.version++; L.thumbDirty = true; R.cacheValid = false; };
    const was = L.maskOn; set(!was);
    pushHistory({ label: was ? 'Turn mask off' : 'Turn mask on', undo() { set(was); }, redo() { set(!was); } });
    refreshLayers(); toast(was ? 'Mask off — the whole layer shows (Shift+click the mask to turn it back on)' : 'Mask on');
  }
  function setMaskEdit(on) {
    const L = curLayer(); if (on && (!L || !L.mask)) return;
    if (!!S.doc.editMask === !!on) { renderLayerList(); syncLayerProps(); return; }
    finishInteractions('tool'); discardPreview();
    S.doc.editMask = !!on; R.cacheValid = false;
    renderLayerList(); syncLayerProps(); buildContext(); updateHint(); invalidate();
    toast(on ? 'Painting on the MASK — black hides, white shows' : 'Painting on the layer');
  }
  // ---- Move tool on a folder: moves everything inside it together ----
  const GM = { active: false };
  function beginGroupMove(G, p) {
    const d = S.doc, gi = d.layers.indexOf(G), unit = d.layers.slice(unitLow(gi), gi + 1);
    if (G.locked || unit.some((X) => X.locked)) { toast('Something in this folder is locked'); return false; }
    const items = [];
    for (const X of unit) {
      const it = { L: X, c: X.isGroup ? null : cropCanvas(X.canvas, fullRect()), m: X.mask ? cropCanvas(X.mask, fullRect()) : null, t: X.text ? { ...X.text } : null };
      if (it.c || it.m) items.push(it);
    }
    if (!items.length) { toast('This folder is empty — nothing to move'); return false; }
    beforeEdit();
    Object.assign(GM, { active: true, G, items, start: { x: p.x, y: p.y }, dx: 0, dy: 0 });
    return true;
  }
  function groupMoveApply(items, dx, dy) {
    const d = S.doc;
    for (const it of items) {
      const X = it.L;
      if (it.t) { X.text = { ...it.t, x: it.t.x + dx, y: it.t.y + dy }; renderTextLayer(X, true); }
      else if (it.c) { X.ctx.clearRect(0, 0, d.w, d.h); X.ctx.drawImage(it.c, dx, dy); }
      if (it.m) { X.maskCtx.fillStyle = '#ffffff'; X.maskCtx.fillRect(0, 0, d.w, d.h); X.maskCtx.drawImage(it.m, dx, dy); }
      X.version++; X.thumbDirty = true;
    }
    R.cacheValid = false; liveChanged();
  }
  function groupMoveTo(p) { if (!GM.active) return; GM.dx = Math.round(p.x - GM.start.x); GM.dy = Math.round(p.y - GM.start.y); groupMoveApply(GM.items, GM.dx, GM.dy); }
  function endGroupMove() {
    if (!GM.active) return;
    GM.active = false; const { items, dx, dy, G } = GM;
    if (dx || dy) pushHistory({ label: 'Move folder', bytes: items.length * S.doc.w * S.doc.h * 4, undo() { groupMoveApply(items, 0, 0); }, redo() { groupMoveApply(items, dx, dy); } });
    scheduleThumbs(); renderLayerList();
    if (dx || dy) toast(`Moved “${G.name}”`);
  }
  function clearLayer() {
    const L = activeLayer(); if (!canEdit(L)) return;
    if (S.sel) { deleteSelection(); return; }
    beforeEdit(); const tb = L.text; snapshotLayer(L); rasterizeText(L);
    L.ctx.clearRect(0, 0, S.doc.w, S.doc.h); bumpLayer(L); recordPixelEdit(L, fullRect(), 'Clear layer', tb);
  }
  function setLayerClip(L, on) {
    if (!L) return;
    const d = S.doc, i = d.layers.indexOf(L);
    if (on && prevSibling(i) < 0) { toast('There is nothing below it (in this folder) to clip to'); syncLayerProps(); return; }
    if (!!L.clip === !!on) return;
    finishInteractions('tool');
    const set = (v) => { L.clip = v; R.cacheValid = false; };
    set(!!on);
    pushHistory({ label: on ? 'Clip to layer below' : 'Unclip layer', undo() { set(!on); }, redo() { set(!!on); } });
    refreshLayers();
    if (on) { let b = prevSibling(i); while (b >= 0 && d.layers[b].clip && prevSibling(b) >= 0) b = prevSibling(b); toast(`“${L.name}” now only shows where “${b >= 0 ? d.layers[b].name : 'the layer below'}” has color`); }
  }
  // Swap the whole layer list in one undoable step (merge visible, flatten)
  function replaceLayers(next, active, label) {
    const d = S.doc;
    structEdit(label, () => { next.forEach((L) => { if (L.parent && !next.some((X) => X.id === L.parent)) L.parent = null; }); d.layers = next.slice(); d.active = clamp(active, 0, next.length - 1); d.editMask = false; BC.clear(); }, d.w * d.h * 8);
  }
  function mergeVisible() {
    const d = S.doc; finishInteractions('tool'); discardPreview();
    const take = pixelLayers().filter((L) => L.visible && !L.reference && !ancestorHidden(L));
    if (take.length < 2) { toast('There need to be at least two visible layers to merge'); return; }
    const M = makeLayer('Merged', d.w, d.h);
    drawStack(M.ctx, { skipRef: true });
    const at = d.layers.indexOf(take[0]);
    const next = d.layers.filter((L) => !take.includes(L) && !L.isGroup); // folders are dissolved
    next.splice(clamp(at, 0, next.length), 0, M);
    replaceLayers(next, next.indexOf(M), 'Merge visible');
    toast(`${take.length} layers merged into one`);
  }
  function flattenImage() {
    const d = S.doc; finishInteractions('tool'); discardPreview();
    if (d.layers.length < 2) { toast('There is only one layer already'); return; }
    const M = makeLayer('Background', d.w, d.h);
    drawStack(M.ctx, { skipRef: true });
    const refs = d.layers.filter((L) => L.reference && !L.isGroup);
    const dropped = pixelLayers().filter((L) => (!L.visible || ancestorHidden(L)) && !L.reference).length;
    replaceLayers([M, ...refs], 0, 'Flatten');
    toast(dropped ? `Flattened — ${dropped} hidden layer${dropped === 1 ? ' was' : 's were'} thrown away (Undo brings them back)` : 'Flattened into one layer');
  }
  // Photoshop's Layer via Copy (Ctrl+J) / Layer via Cut (Ctrl+Shift+J)
  // Move tool: copy the selection (or the whole layer) onto a new layer and start moving the copy
  function duplicatePiece() {
    if (!S.doc) return;
    finishInteractions('tool');
    const before = S.doc.layers.length;
    layerVia(false);
    if (S.doc.layers.length === before) return;
    if (S.tool !== 'move') setTool('move');
    if (beginTransform()) toast('Copy made — drag it where you want it');
  }
  function layerVia(cut) {
    const src = curLayer(); if (!src) return;
    if (src.isGroup) { if (cut) { toast('Pick a layer (not a folder) to cut from'); return; } duplicateLayer(); return; }
    if (!S.sel) { if (cut) { toast('Select something first — then it moves onto its own layer'); return; } duplicateLayer(); return; }
    if (cut && !canEdit(src)) return;
    if (!canAddLayer()) return;
    finishInteractions('tool'); beforeEdit();
    const d = S.doc, L = makeLayer(src.name + (cut ? ' (cut)' : ' (copy)'), d.w, d.h), idx = d.active + 1;
    L.ctx.drawImage(src.canvas, 0, 0); L.ctx.globalCompositeOperation = 'destination-in'; L.ctx.drawImage(selMask(), 0, 0); L.ctx.globalCompositeOperation = 'source-over';
    L.opacity = src.opacity; L.blend = src.blend; L.parent = src.parent || null;
    const r = clipRect(S.sel.bounds);
    let before = null, after = null;
    const srcText = src.text;
    if (cut && r) {
      before = cropCanvas(src.canvas, r); rasterizeText(src);
      src.ctx.save(); src.ctx.globalCompositeOperation = 'destination-out'; src.ctx.drawImage(selMask(), 0, 0); src.ctx.restore();
      after = cropCanvas(src.canvas, r); bumpLayer(src);
    }
    insertLayerObj(L, idx);
    pushHistory({ label: cut ? 'Cut to new layer' : 'Copy to new layer', bytes: d.w * d.h * 4,
      undo() { removeLayerObj(L); if (before) { putRect(src, r, before); src.text = srcText ? { ...srcText } : null; if (src.text) renderTextLayer(src, true); } },
      redo() { if (after) { putRect(src, r, after); src.text = null; } insertLayerObj(L, idx); } });
    clearSelection(); refreshLayers();
    toast(cut ? 'Moved onto a new layer' : 'Copied onto a new layer');
  }
  function selectLayerPixels(L) {
    L = L || curLayer(); if (!L) return;
    if (L.isGroup) { toast('Ctrl+click a layer (not a folder) to select what is on it'); return; }
    finishInteractions('tool');
    const d = S.doc, a = L.ctx.getImageData(0, 0, d.w, d.h).data, m = new Uint8Array(d.w * d.h);
    for (let j = 0, k = 3; j < m.length; j++, k += 4) m[j] = a[k] >= 64 ? 1 : 0;
    if (m.indexOf(1) < 0) { toast('That layer is empty'); return; }
    if (selectionFromMask(m)) toast(`Selected everything on “${L.name}”`);
  }
  function trimCanvas() {
    const d = S.doc; if (!d) return;
    finishInteractions('tool');
    const c = mkCanvas(d.w, d.h); drawStack(c.getContext('2d'), { skipRef: true });
    const a = c.getContext('2d').getImageData(0, 0, d.w, d.h).data;
    let x0 = d.w, y0 = d.h, x1 = -1, y1 = -1;
    for (let y = 0; y < d.h; y++) for (let x = 0; x < d.w; x++) if (a[(y * d.w + x) * 4 + 3] > 8) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
    if (x1 < 0) { toast('The canvas is empty — nothing to trim to'); return; }
    if (x0 === 0 && y0 === 0 && x1 === d.w - 1 && y1 === d.h - 1) { toast('There is no see-through border to trim (a filled background layer covers it)'); return; }
    cropDoc({ x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 });
  }
  function setActiveLayer(i, edit) {
    if (!S.doc) return;
    const same = i === S.doc.active, wantMask = edit === 'mask';
    if (same && (edit == null || !!S.doc.editMask === wantMask)) return;
    finishInteractions('tool'); discardPreview();
    S.doc.active = clamp(i, 0, S.doc.layers.length - 1); R.cacheValid = false;
    const L = S.doc.layers[S.doc.active];
    S.doc.editMask = edit == null ? !!(S.doc.editMask && L.mask && same) : wantMask && !!L.mask;
    invalidate(); renderLayerList(); syncLayerProps(); updateHint(); if (S.tool === 'move' || S.tool === 'brush') buildContext();
  }
  function addImageLayer(img, name) {
    if (!S.doc) return;
    if (!canAddLayer()) return;
    finishInteractions('tool');
    const d = S.doc, L = makeLayer(name || 'Image', d.w, d.h);
    const iw = img.naturalWidth || img.width, ih = img.naturalHeight || img.height;
    const sc = Math.min(1, d.w / iw, d.h / ih), w = Math.round(iw * sc), hh = Math.round(ih * sc);
    const x = Math.round((d.w - w) / 2), y = Math.round((d.h - hh) / 2);
    L.ctx.imageSmoothingQuality = 'high'; L.ctx.drawImage(img, x, y, w, hh);
    const idx = placeNew(L);
    pushHistory({ label: 'Add image', bytes: d.w * d.h * 4, undo() { removeLayerObj(L); }, redo() { insertLayerObj(L, idx); } });
    refreshLayers();
    setSelection(rectPath(x, y, w, hh), { x, y, w, h: hh });
    setTool('move');
    beginTransform({ autoDeselect: true });
    toast(sc < 1 ? 'Image added (shrunk to fit). Drag the corners to resize, Enter when done.' : 'Image added. Drag to place it, Enter when done.');
  }
  function pasteCanvas(c, x, y) {
    if (!S.doc || !canAddLayer()) return;
    finishInteractions('tool');
    const d = S.doc, L = makeLayer('Pasted', d.w, d.h);
    const w = c.width, hh = c.height;
    if (x == null) { const sc = Math.min(1, d.w / w, d.h / hh); const ww = w * sc, hh2 = hh * sc; x = (d.w - ww) / 2; y = (d.h - hh2) / 2; L.ctx.drawImage(c, x, y, ww, hh2); setSelection(rectPath(x, y, ww, hh2), { x, y, w: ww, h: hh2 }); }
    else { L.ctx.drawImage(c, x, y); setSelection(rectPath(x, y, w, hh), { x, y, w, h: hh }); }
    const idx = placeNew(L);
    pushHistory({ label: 'Paste', bytes: d.w * d.h * 4, undo() { removeLayerObj(L); }, redo() { insertLayerObj(L, idx); } });
    refreshLayers(); setTool('move'); beginTransform({ autoDeselect: true });
  }

  // ------------------------------------------------------------------
  // Adjust & Effects (live preview, then Apply)
  // ------------------------------------------------------------------
  const ADJ = { bright: 0, contrast: 0, sat: 0, vibrance: 0, hue: 0, warmth: 0, tint: 0, shadows: 0, highlights: 0, lvBlack: 0, lvWhite: 0, lvMid: 0, blur: 0, sharpen: 0, posterize: 0, threshold: 0 };
  // ---- Curves (Photoshop / Krita / Procreate / ibisPaint "Tone curve"): one curve for all colors, or one per channel
  const CURVE = { ch: 'rgb', pts: { rgb: [[0, 0], [255, 255]], r: [[0, 0], [255, 255]], g: [[0, 0], [255, 255]], b: [[0, 0], [255, 255]] }, drag: -1 };
  const curveIsFlat = (pts) => pts.length === 2 && pts[0][0] === 0 && pts[0][1] === 0 && pts[1][0] === 255 && pts[1][1] === 255;
  const curvesActive = () => Object.values(CURVE.pts).some((p) => !curveIsFlat(p));
  // smooth curve through the points that never overshoots (monotone cubic)
  function curveLut(pts) {
    const P = pts.slice().sort((a, b) => a[0] - b[0]), n = P.length, lut = new Uint8ClampedArray(256);
    const xs = P.map((q) => q[0]), ys = P.map((q) => q[1]), dx = [], m = [], sl = [];
    for (let i = 0; i < n - 1; i++) { dx[i] = Math.max(1e-6, xs[i + 1] - xs[i]); sl[i] = (ys[i + 1] - ys[i]) / dx[i]; }
    m[0] = sl[0]; m[n - 1] = sl[n - 2];
    for (let i = 1; i < n - 1; i++) m[i] = sl[i - 1] * sl[i] <= 0 ? 0 : (3 * (dx[i - 1] + dx[i])) / ((2 * dx[i] + dx[i - 1]) / sl[i - 1] + (dx[i] + 2 * dx[i - 1]) / sl[i]);
    for (let v = 0; v < 256; v++) {
      if (v <= xs[0]) { lut[v] = ys[0]; continue; }
      if (v >= xs[n - 1]) { lut[v] = ys[n - 1]; continue; }
      let i = 0; while (i < n - 2 && v > xs[i + 1]) i++;
      const t = (v - xs[i]) / dx[i], t2 = t * t, t3 = t2 * t;
      lut[v] = (2 * t3 - 3 * t2 + 1) * ys[i] + (t3 - 2 * t2 + t) * dx[i] * m[i] + (-2 * t3 + 3 * t2) * ys[i + 1] + (t3 - t2) * dx[i] * m[i + 1];
    }
    return lut;
  }
  const FX = { kind: 'outline', preview: true, touched: false, seed: 1, v: {} };
  const PV = { layer: null, canvas: null, hold: false, raf: 0, mode: null, bounds: null, boundsVer: -1 };
  const adjActive = () => Object.values(ADJ).some((v) => v !== 0) || curvesActive();
  function schedulePreview() { if (PV.raf) return; PV.raf = requestAnimationFrame(() => { PV.raf = 0; buildPreview(); }); }
  function currentSideTab() { const t = E.panel.querySelector('.ps-tab.ps-on'); return t ? t.dataset.psTab : 'layers'; }
  function buildPreview() {
    const L = activeLayer(); const tab = currentSideTab();
    if (!L || !S.doc || L.isGroup) return clearPreview();
    if (tab === 'adjust' && adjActive()) { PV.mode = 'adjust'; PV.layer = L; PV.canvas = maskToSelection(L.canvas, adjustCanvas(L.canvas, ADJ, 'pv')); }
    else if (tab === 'effects' && FX.preview && FX.touched) { PV.mode = 'fx'; PV.layer = L; PV.canvas = effectCanvas(L, 'pv'); }
    else return clearPreview();
    liveChanged();
  }
  function clearPreview() { if (PV.canvas) { PV.canvas = null; PV.layer = null; PV.mode = null; liveChanged(); } }
  function discardPreview() {
    if (PV.mode === 'adjust' || adjActive()) resetAdjustUI();
    clearPreview();
  }
  function beforeEdit() { if (PV.mode === 'adjust' && adjActive()) { resetAdjustUI(); toast('Unapplied adjustments were cancelled'); } clearPreview(); }
  function adjustCanvas(src, a, outName) {
    const g = wctx(outName), d = S.doc;
    g.clearRect(0, 0, d.w, d.h);
    const f = [];
    if (a.bright) f.push(`brightness(${100 + a.bright}%)`);
    if (a.contrast) f.push(`contrast(${100 + a.contrast}%)`);
    if (a.sat) f.push(`saturate(${100 + a.sat}%)`);
    if (a.hue) f.push(`hue-rotate(${a.hue}deg)`);
    if (a.blur) f.push(`blur(${a.blur / 2}px)`);
    g.filter = f.length ? f.join(' ') : 'none'; g.drawImage(src, 0, 0); g.filter = 'none';
    const useCurves = a === ADJ && curvesActive();
    if (a.warmth || a.sharpen || a.vibrance || a.shadows || a.highlights || a.posterize > 1 || a.threshold || a.tint || a.lvBlack || a.lvWhite || a.lvMid || useCurves) {
      const img = g.getImageData(0, 0, d.w, d.h), p = img.data;
      if (a.vibrance || a.shadows || a.highlights) {
        const vib = a.vibrance / 100, sh = a.shadows * 0.9, hl = a.highlights * 0.9;
        for (let i = 0; i < p.length; i += 4) {
          if (!p[i + 3]) continue;
          let r = p[i], gg = p[i + 1], b = p[i + 2];
          if (vib) { // boosts dull colors more than colors that are already strong
            const mx = Math.max(r, gg, b), mn = Math.min(r, gg, b), avg = (r + gg + b) / 3, k = vib * (1 - (mx - mn) / 255) * (vib > 0 ? 1.4 : 1);
            r = avg + (r - avg) * (1 + k); gg = avg + (gg - avg) * (1 + k); b = avg + (b - avg) * (1 + k);
          }
          if (sh || hl) {
            const l = (0.299 * r + 0.587 * gg + 0.114 * b) / 255, dl = sh * (1 - l) * (1 - l) + hl * l * l;
            r += dl; gg += dl; b += dl;
          }
          p[i] = r; p[i + 1] = gg; p[i + 2] = b;
        }
      }
      if (a.sharpen) {
        const amt = a.sharpen / 40, w = d.w, hh = d.h, srcd = new Uint8ClampedArray(p);
        for (let y = 1; y < hh - 1; y++) for (let x = 1; x < w - 1; x++) {
          const i = (y * w + x) * 4; if (!srcd[i + 3]) continue;
          for (let c = 0; c < 3; c++) {
            const blur = (srcd[i - 4 + c] + srcd[i + 4 + c] + srcd[i - w * 4 + c] + srcd[i + w * 4 + c] + srcd[i + c]) / 5;
            p[i + c] = srcd[i + c] + (srcd[i + c] - blur) * amt;
          }
        }
      }
      if (a.warmth) { const k = a.warmth * 0.45; for (let i = 0; i < p.length; i += 4) { if (!p[i + 3]) continue; p[i] += k; p[i + 2] -= k; } }
      if (a.tint) { const k = a.tint * 0.4; for (let i = 0; i < p.length; i += 4) { if (!p[i + 3]) continue; p[i] += k * 0.35; p[i + 1] -= k; p[i + 2] += k * 0.35; } } // + = magenta, - = green
      if (a.lvBlack || a.lvWhite || a.lvMid || useCurves) { // Levels + Curves as one lookup table per channel
        const lo = (a.lvBlack || 0) * 1.27, hi = 255 - (a.lvWhite || 0) * 1.27, gam = Math.pow(2, -(a.lvMid || 0) / 50), span = Math.max(1, hi - lo);
        const lv = new Float32Array(256); for (let v = 0; v < 256; v++) lv[v] = 255 * Math.pow(clamp((v - lo) / span, 0, 1), gam);
        const cm = useCurves ? curveLut(CURVE.pts.rgb) : null, luts = [];
        for (const ch of ['r', 'g', 'b']) {
          const cc = useCurves ? curveLut(CURVE.pts[ch]) : null, l2 = new Uint8ClampedArray(256);
          for (let v = 0; v < 256; v++) { let x = Math.round(lv[v]); if (cm) x = cm[x]; if (cc) x = cc[x]; l2[v] = x; }
          luts.push(l2);
        }
        for (let i = 0; i < p.length; i += 4) { if (!p[i + 3]) continue; p[i] = luts[0][p[i]]; p[i + 1] = luts[1][p[i + 1]]; p[i + 2] = luts[2][p[i + 2]]; }
      }
      if (a.posterize > 1) { // Photoshop / Krita Posterize: only N steps per color channel
        const n = a.posterize - 1, lut = new Uint8ClampedArray(256);
        for (let v = 0; v < 256; v++) lut[v] = Math.round(Math.round((v / 255) * n) * (255 / n));
        for (let i = 0; i < p.length; i += 4) { if (!p[i + 3]) continue; p[i] = lut[p[i]]; p[i + 1] = lut[p[i + 1]]; p[i + 2] = lut[p[i + 2]]; }
      }
      if (a.threshold) { // Threshold: pure black or white
        for (let i = 0; i < p.length; i += 4) { if (!p[i + 3]) continue; const v = 0.299 * p[i] + 0.587 * p[i + 1] + 0.114 * p[i + 2] >= a.threshold ? 255 : 0; p[i] = p[i + 1] = p[i + 2] = v; }
      }
      g.putImageData(img, 0, 0);
    }
    return W[outName];
  }
  function maskToSelection(orig, changed) {
    if (!S.sel) return changed;
    const d = S.doc, g = wctx('pv2'); g.clearRect(0, 0, d.w, d.h);
    g.drawImage(orig, 0, 0); g.globalCompositeOperation = 'destination-out'; g.drawImage(selMask(), 0, 0);
    const cg = changed._ctx; cg.save(); cg.globalCompositeOperation = 'destination-in'; cg.drawImage(selMask(), 0, 0); cg.restore();
    g.globalCompositeOperation = 'source-over'; g.drawImage(changed, 0, 0);
    return W.pv2;
  }
  // ---- Pixelate (same idea as Convert & Compress › Image to Pixelated, but crisp at full size) ----
  const RETRO_PALETTES = {
    gameboy: [[15, 56, 15], [48, 98, 48], [139, 172, 15], [155, 188, 15]],
    nes: [[0, 0, 0], [255, 255, 255], [124, 124, 124], [188, 188, 188], [0, 0, 252], [0, 120, 248], [60, 188, 252], [168, 228, 252],
      [68, 0, 156], [148, 0, 212], [216, 40, 216], [248, 120, 248], [168, 0, 32], [228, 0, 88], [248, 88, 152], [248, 164, 192],
      [168, 16, 0], [216, 40, 0], [248, 56, 0], [248, 120, 88], [136, 112, 0], [200, 76, 12], [252, 160, 68], [252, 224, 168],
      [0, 168, 0], [0, 228, 0], [88, 248, 152], [184, 248, 184], [0, 128, 136], [0, 232, 216], [0, 252, 252], [184, 248, 248]],
    c64: [[0, 0, 0], [255, 255, 255], [136, 0, 0], [170, 255, 238], [204, 68, 204], [0, 204, 85], [0, 0, 170], [238, 238, 119],
      [221, 136, 85], [102, 68, 0], [255, 119, 119], [51, 51, 51], [119, 119, 119], [170, 255, 102], [0, 136, 255], [187, 187, 187]],
    mono: [[0, 0, 0], [255, 255, 255]],
  };
  function pixelateCanvas(src, outName, P) {
    const d = S.doc, p = clamp(Math.round(P.pixel), 2, 100);
    const sw = Math.ceil(d.w / p), sh = Math.ceil(d.h / p);
    const data = src.getContext('2d').getImageData(0, 0, d.w, d.h).data;
    const acc = new Float64Array(sw * sh * 5); // premultiplied r,g,b + alpha sum + count
    for (let y = 0; y < d.h; y++) {
      const by = ((y / p) | 0) * sw, row = y * d.w * 4;
      for (let x = 0; x < d.w; x++) {
        const i = row + x * 4, a = data[i + 3], o = (by + ((x / p) | 0)) * 5;
        acc[o] += data[i] * a; acc[o + 1] += data[i + 1] * a; acc[o + 2] += data[i + 2] * a; acc[o + 3] += a; acc[o + 4]++;
      }
    }
    const small = new ImageData(sw, sh), sd = small.data;
    for (let k = 0; k < sw * sh; k++) {
      const o = k * 5, asum = acc[o + 3];
      let a = asum / acc[o + 4];
      a = a >= 128 ? 255 : 0; // crisp pixel-art edges: every block is either solid or clear
      if (asum > 0) { sd[k * 4] = acc[o] / asum; sd[k * 4 + 1] = acc[o + 1] / asum; sd[k * 4 + 2] = acc[o + 2] / asum; }
      sd[k * 4 + 3] = a;
    }
    const pal = RETRO_PALETTES[P.mode];
    if (pal) { // Floyd–Steinberg dithering onto the retro palette (like Convert & Compress)
      const err = new Float32Array(sw * sh * 3);
      for (let y = 0; y < sh; y++) for (let x = 0; x < sw; x++) {
        const k = y * sw + x; if (!sd[k * 4 + 3]) continue;
        const r = clamp(sd[k * 4] + err[k * 3], 0, 255), g2 = clamp(sd[k * 4 + 1] + err[k * 3 + 1], 0, 255), b2 = clamp(sd[k * 4 + 2] + err[k * 3 + 2], 0, 255);
        let best = pal[0], bd = Infinity;
        for (const c of pal) { const dd = (r - c[0]) ** 2 + (g2 - c[1]) ** 2 + (b2 - c[2]) ** 2; if (dd < bd) { bd = dd; best = c; } }
        sd[k * 4] = best[0]; sd[k * 4 + 1] = best[1]; sd[k * 4 + 2] = best[2];
        const er = [r - best[0], g2 - best[1], b2 - best[2]];
        const push = (xx, yy, f) => { if (xx < 0 || xx >= sw || yy >= sh) return; const j = (yy * sw + xx) * 3; err[j] += er[0] * f; err[j + 1] += er[1] * f; err[j + 2] += er[2] * f; };
        push(x + 1, y, 7 / 16); push(x - 1, y + 1, 3 / 16); push(x, y + 1, 5 / 16); push(x + 1, y + 1, 1 / 16);
      }
    }
    const sc = mkCanvas(sw, sh); sc.getContext('2d').putImageData(small, 0, 0);
    const g = wctx(outName); g.clearRect(0, 0, d.w, d.h);
    g.save(); g.imageSmoothingEnabled = false; g.drawImage(sc, 0, 0, sw * p, sh * p); g.restore();
    return W[outName];
  }
  // ---- Effect catalog. sliders: [key, label, min, max, default] ----
  const FX_DEFS = {
    outline: { group: 'style', label: 'Outline', icon: 'fa-regular fa-circle', tip: 'Outline|A solid line all around what is on the layer. Great for icons and stickers.', sliders: [['size', 'Size', 1, 60, 8], ['strength', 'Strength', 10, 100, 80]], colors: 1, c1: '#000000' },
    glow: { group: 'style', label: 'Glow', icon: 'fa-sun', tip: 'Glow|A soft colored light around the layer', sliders: [['size', 'Size', 1, 60, 12], ['strength', 'Strength', 10, 100, 80]], colors: 1, c1: '#ffe066' },
    shadow: { group: 'style', label: 'Shadow', icon: 'fa-clone', tip: 'Drop shadow|A soft shadow behind the layer', sliders: [['size', 'Blur', 1, 60, 8], ['strength', 'Strength', 10, 100, 70], ['dist', 'Distance', 0, 80, 14]], colors: 1, c1: '#000000' },
    pixel: { group: 'style', label: 'Pixelate', icon: 'fa-chess-board', tip: 'Pixelate|Turns the layer (or selection) into crisp pixel art. Stays sharp at full size.', sliders: [['pixel', 'Pixel size', 2, 100, 8]],
      modes: [['none', 'Keep original colors'], ['nes', 'NES (retro console)'], ['gameboy', 'Game Boy (green)'], ['c64', 'C64 (16 colors)'], ['mono', 'Black & white']], modeLabel: 'Colors' },
    glitch: { group: 'video', label: 'Glitch', icon: 'fa-bolt', tip: 'Glitch|Torn, shifted slices with split colors, like a broken video', sliders: [['amount', 'Strength', 1, 100, 50], ['slices', 'Slices', 2, 60, 18]], seed: true, fn: fxGlitch },
    rgb: { group: 'video', label: 'RGB split', icon: 'fa-circle-half-stroke', tip: 'RGB split|Pulls the red and blue colors apart (chromatic aberration)', sliders: [['amount', 'Distance', 1, 60, 10], ['angle', 'Angle', 0, 360, 0]], fn: fxRgb },
    vhs: { group: 'video', label: 'VHS', icon: 'fa-video', tip: 'VHS|Old tape look: scanlines, color bleed and noise', sliders: [['amount', 'Strength', 1, 100, 60], ['lines', 'Scanlines', 0, 100, 55]], seed: true, fn: fxVhs },
    grain: { group: 'video', label: 'Film grain', icon: 'fa-film', tip: 'Film grain|Adds fine noise like real film', sliders: [['amount', 'Amount', 1, 100, 35], ['size', 'Grain size', 1, 6, 1]], seed: true, fn: fxGrain },
    vignette: { group: 'video', label: 'Vignette', icon: 'fa-circle-dot', tip: 'Vignette|Darkens the edges so the eye goes to the middle', sliders: [['amount', 'Strength', 1, 100, 60], ['size', 'Clear middle', 0, 100, 45], ['soft', 'Softness', 1, 100, 60]], colors: 1, c1: '#000000', fn: fxVignette },
    bloom: { group: 'video', label: 'Bloom', icon: 'fa-lightbulb', tip: 'Bloom|Bright parts softly glow, dreamy look', sliders: [['amount', 'Strength', 1, 100, 60], ['size', 'Spread', 1, 60, 18], ['thresh', 'Brightness cutoff', 0, 95, 55]], fn: fxBloom },
    motion: { group: 'video', label: 'Motion blur', icon: 'fa-wind', tip: 'Motion blur|Streaks in one direction, like something moving fast', sliders: [['amount', 'Length', 2, 150, 30], ['angle', 'Angle', 0, 180, 0]], fn: fxMotion },
    zoom: { group: 'video', label: 'Zoom blur', icon: 'fa-bullseye', tip: 'Zoom blur|Rushes out from the middle (or from your selection)', sliders: [['amount', 'Strength', 1, 100, 35]], fn: fxZoom },
    halftone: { group: 'video', label: 'Halftone', icon: 'fa-braille', tip: 'Halftone|Comic-book dots', sliders: [['size', 'Dot size', 4, 40, 10], ['angle', 'Angle', 0, 90, 45]],
      modes: [['ink', 'Comic ink over the picture'], ['color', 'Colored dots on paper']], modeLabel: 'Style', colors: 2, c1: '#111111', c2: '#ffffff', colorLabel: 'Ink / paper', fn: fxHalftone },
    cartoon: { group: 'video', label: 'Cartoon', icon: 'fa-palette', tip: 'Cartoon|Flat colors with dark outlines (posterize)', sliders: [['levels', 'Colors per channel', 2, 12, 5], ['edges', 'Outlines', 0, 100, 50]], fn: fxCartoon },
    neon: { group: 'video', label: 'Neon edges', icon: 'fa-wave-square', tip: 'Neon edges|Glowing outlines on a dark picture', sliders: [['amount', 'Glow', 1, 100, 70], ['thresh', 'Detail', 1, 100, 50]],
      modes: [['color', 'One color'], ['picture', 'Picture colors'], ['rainbow', 'Rainbow']], modeLabel: 'Colors', colors: 1, c1: '#22d3ee', fn: fxNeon },
    retro: { group: 'video', label: 'Retro', icon: 'fa-camera-retro', tip: 'Retro|Warm, faded old-photo look', sliders: [['amount', 'Strength', 1, 100, 70], ['fade', 'Fade', 0, 100, 30]], fn: fxRetro },
    duotone: { group: 'video', label: 'Duotone', icon: 'fa-droplet', tip: 'Duotone|Shows the picture in just two colors', sliders: [['amount', 'Strength', 1, 100, 100], ['contrast', 'Contrast', -50, 50, 0]], colors: 2, c1: '#1e3a8a', c2: '#f472b6', colorLabel: 'Dark / light', fn: fxDuotone },
    mirror: { group: 'video', label: 'Mirror', icon: 'fa-arrows-left-right', tip: 'Mirror|Copies one half onto the other side', sliders: [],
      modes: [['lr', 'Left side → right'], ['rl', 'Right side → left'], ['tb', 'Top → bottom'], ['bt', 'Bottom → top'], ['quad', 'Kaleidoscope (4-way)']], modeLabel: 'Copy', fn: fxMirror },
    leak: { group: 'video', label: 'Light leak', icon: 'fa-fire', tip: 'Light leak|Warm light bleeding in from the edges', sliders: [['amount', 'Strength', 1, 100, 60], ['size', 'Size', 10, 100, 60]], seed: true, colors: 2, c1: '#ff6a00', c2: '#ff2d95', fn: fxLeak },
    gradmap: { group: 'video', label: 'Gradient map', icon: 'fa-swatchbook', tip: 'Gradient map (Procreate / Krita / ibisPaint)|Recolors the picture by brightness: dark parts get the first colors, bright parts the last. Instant mood and color grading.', sliders: [['amount', 'Strength', 1, 100, 100], ['contrast', 'Contrast', -50, 50, 0], ['shift', 'Shift', -50, 50, 0]],
      modes: [['sunset', 'Sunset'], ['fire', 'Fire'], ['ocean', 'Ocean'], ['neon', 'Neon'], ['noir', 'Noir (black & white)'], ['gold', 'Gold'], ['forest', 'Forest'], ['candy', 'Candy'], ['thermal', 'Heat vision'], ['rainbow', 'Rainbow'], ['custom', 'My two colors']], modeLabel: 'Colors', colors: 2, c1: '#1e1b4b', c2: '#fde68a', colorLabel: 'Dark / light (My two colors)', fn: fxGradMap },
    sparkle: { group: 'video', label: 'Sparkle', icon: 'fa-star', tip: 'Sparkle|Twinkling stars on the bright parts', sliders: [['amount', 'Amount', 1, 100, 40], ['size', 'Size', 4, 80, 18], ['thresh', 'Only on bright parts', 0, 100, 60]], seed: true, colors: 1, c1: '#ffffff', fn: fxSparkle },
  };
  function fxParams(kind) {
    kind = kind || FX.kind;
    if (!FX.v[kind]) {
      const def = FX_DEFS[kind], P = {};
      for (const [k, , , , dv] of def.sliders) P[k] = dv;
      if (def.modes) P.mode = def.modes[0][0];
      P.c1 = def.c1 || '#000000'; P.c2 = def.c2 || '#ffffff';
      FX.v[kind] = P;
    }
    return FX.v[kind];
  }
  // ---- helpers for the video effects ----
  function rng(seed) { let a = (seed * 2654435761) >>> 0 || 1; return () => { a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
  const pixelsOf = (c) => c.getContext('2d').getImageData(0, 0, c.width, c.height);
  function scratch(name) { const g = wctx(name); g.setTransform(1, 0, 0, 1, 0, 0); g.globalAlpha = 1; g.globalCompositeOperation = 'source-over'; g.filter = 'none'; g.clearRect(0, 0, S.doc.w, S.doc.h); return g; }
  // red moves by (kx,ky), blue the other way, green stays
  function channelShift(src, dst, w, hh, kx, ky) {
    kx = Math.round(kx); ky = Math.round(ky);
    for (let y = 0; y < hh; y++) for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      const xr = x - kx, yr = y - ky, xb = x + kx, yb = y + ky;
      const ir = xr >= 0 && yr >= 0 && xr < w && yr < hh ? (yr * w + xr) * 4 : -1, ib = xb >= 0 && yb >= 0 && xb < w && yb < hh ? (yb * w + xb) * 4 : -1;
      const ar = ir >= 0 ? src[ir + 3] : 0, ag = src[i + 3], ab = ib >= 0 ? src[ib + 3] : 0, oa = Math.max(ar, ag, ab);
      if (!oa) { dst[i + 3] = 0; continue; }
      dst[i] = ir >= 0 ? (src[ir] * ar) / oa : 0; dst[i + 1] = (src[i + 1] * ag) / oa; dst[i + 2] = ib >= 0 ? (src[ib + 2] * ab) / oa : 0; dst[i + 3] = oa;
    }
  }
  function lumaPremul(data, n) { const l = new Float32Array(n); for (let j = 0, k = 0; j < n; j++, k += 4) l[j] = ((0.299 * data[k] + 0.587 * data[k + 1] + 0.114 * data[k + 2]) * data[k + 3]) / 255; return l; }
  function sobel(l, w, hh) {
    const mag = new Float32Array(w * hh), gxA = new Float32Array(w * hh), gyA = new Float32Array(w * hh);
    for (let y = 1; y < hh - 1; y++) for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      const gx = -l[i - w - 1] - 2 * l[i - 1] - l[i + w - 1] + l[i - w + 1] + 2 * l[i + 1] + l[i + w + 1];
      const gy = -l[i - w - 1] - 2 * l[i - w] - l[i - w + 1] + l[i + w - 1] + 2 * l[i + w] + l[i + w + 1];
      mag[i] = Math.hypot(gx, gy); gxA[i] = gx; gyA[i] = gy;
    }
    return { mag, gx: gxA, gy: gyA };
  }
  const smooth01 = (a, b, v) => { const t = clamp((v - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
  function fxGlitch(src, g, P, d) {
    const w = d.w, hh = d.h, rnd = rng(FX.seed * 31 + 7), amt = P.amount / 100, t = scratch('fxa');
    t.drawImage(src, 0, 0);
    for (let i = 0; i < P.slices; i++) {
      const y = Math.floor(rnd() * hh), sh = Math.max(1, Math.floor((0.004 + rnd() * 0.06) * hh)), dx = Math.round((rnd() * 2 - 1) * w * 0.12 * amt);
      if (!dx) continue;
      t.clearRect(0, y, w, sh); t.drawImage(src, 0, y, w, sh, dx, y, w, sh);
      if (dx > 0) t.drawImage(src, w - dx, y, dx, sh, 0, y, dx, sh); else t.drawImage(src, 0, y, -dx, sh, w + dx, y, -dx, sh);
    }
    const id = t.getImageData(0, 0, w, hh), out = g.createImageData(w, hh);
    channelShift(id.data, out.data, w, hh, Math.max(1, w * 0.012 * amt), 0);
    g.putImageData(out, 0, 0);
  }
  function fxRgb(src, g, P, d) {
    const a = (P.angle * Math.PI) / 180, id = pixelsOf(src), out = g.createImageData(d.w, d.h);
    channelShift(id.data, out.data, d.w, d.h, Math.cos(a) * P.amount, Math.sin(a) * P.amount);
    g.putImageData(out, 0, 0);
  }
  function fxVhs(src, g, P, d) {
    const w = d.w, hh = d.h, amt = P.amount / 100, rnd = rng(FX.seed * 17 + 3), t = scratch('fxa');
    t.filter = `blur(${(0.4 + amt * 0.9).toFixed(2)}px) saturate(${1 + amt * 0.45}) contrast(${1 + amt * 0.15})`; t.drawImage(src, 0, 0); t.filter = 'none';
    const id = t.getImageData(0, 0, w, hh), out = g.createImageData(w, hh), p = out.data;
    channelShift(id.data, p, w, hh, 1 + amt * Math.max(2, w * 0.004), 0);
    const lines = P.lines / 100, bands = [];
    for (let i = 0; i < 2 + Math.round(amt * 3); i++) bands.push([Math.floor(rnd() * hh), 2 + Math.floor(rnd() * hh * 0.015)]);
    for (let y = 0; y < hh; y++) {
      const scan = y % 3 === 0 ? 1 - lines * 0.35 : 1; let band = 0;
      for (const b of bands) if (y >= b[0] && y < b[0] + b[1]) band = 45 * amt;
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4; if (!p[i + 3]) continue;
        const n = (rnd() - 0.5) * 46 * amt + band;
        p[i] = p[i] * scan + n; p[i + 1] = p[i + 1] * scan + n; p[i + 2] = p[i + 2] * scan + n;
      }
    }
    g.putImageData(out, 0, 0);
  }
  function fxGrain(src, g, P, d) {
    const w = d.w, hh = d.h, id = pixelsOf(src), p = id.data, rnd = rng(FX.seed * 13 + 5), s = Math.max(1, Math.round(P.size)), amt = P.amount * 1.4;
    const gw = Math.ceil(w / s), grid = new Float32Array(gw * Math.ceil(hh / s));
    for (let j = 0; j < grid.length; j++) grid[j] = (rnd() + rnd() - 1) * amt;
    for (let y = 0; y < hh; y++) for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4; if (!p[i + 3]) continue;
      const n = grid[((y / s) | 0) * gw + ((x / s) | 0)];
      p[i] += n; p[i + 1] += n; p[i + 2] += n;
    }
    g.putImageData(id, 0, 0);
  }
  function fxVignette(src, g, P, d) {
    g.drawImage(src, 0, 0);
    const { r, g: gg, b } = hexToRgb(P.c1), r0 = 0.15 + (P.size / 100) * 0.95, r1 = r0 + 0.08 + (P.soft / 100) * 1.0;
    g.save(); g.globalCompositeOperation = 'source-atop'; g.translate(d.w / 2, d.h / 2); g.scale(d.w / 2, d.h / 2);
    const gr = g.createRadialGradient(0, 0, r0, 0, 0, r1);
    gr.addColorStop(0, `rgba(${r},${gg},${b},0)`); gr.addColorStop(1, `rgba(${r},${gg},${b},${P.amount / 100})`);
    g.fillStyle = gr; g.fillRect(-1.5, -1.5, 3, 3); g.restore();
  }
  function fxBloom(src, g, P, d) {
    g.drawImage(src, 0, 0);
    const id = pixelsOf(src), p = id.data, cut = (P.thresh / 100) * 255;
    for (let i = 0; i < p.length; i += 4) {
      const l = 0.299 * p[i] + 0.587 * p[i + 1] + 0.114 * p[i + 2];
      p[i + 3] = l < cut ? 0 : p[i + 3] * Math.min(1, ((l - cut) / (256 - cut)) * 1.6);
    }
    const t = scratch('fxa'); t.putImageData(id, 0, 0);
    g.save(); g.globalCompositeOperation = 'screen'; g.filter = `blur(${P.size}px)`;
    g.globalAlpha = Math.min(1, P.amount / 55); g.drawImage(W.fxa, 0, 0);
    if (P.amount > 55) { g.globalAlpha = (P.amount - 55) / 45; g.drawImage(W.fxa, 0, 0); }
    g.restore();
  }
  function fxMotion(src, g, P) {
    const n = clamp(Math.round(P.amount / 2), 4, 40), a = (P.angle * Math.PI) / 180;
    g.globalCompositeOperation = 'lighter'; g.globalAlpha = 1 / n;
    for (let i = 0; i < n; i++) { const t = (i / (n - 1) - 0.5) * P.amount; g.drawImage(src, Math.cos(a) * t, Math.sin(a) * t); }
  }
  function fxZoom(src, g, P, d) {
    const n = 28, b = S.sel ? S.sel.bounds : null, cx = b ? b.x + b.w / 2 : d.w / 2, cy = b ? b.y + b.h / 2 : d.h / 2, mx = (P.amount / 100) * 0.35;
    g.globalCompositeOperation = 'lighter'; g.globalAlpha = 1 / n;
    for (let i = 0; i < n; i++) { const s = 1 + (mx * i) / (n - 1); g.setTransform(s, 0, 0, s, cx - cx * s, cy - cy * s); g.drawImage(src, 0, 0); }
    g.setTransform(1, 0, 0, 1, 0, 0);
  }
  function fxHalftone(src, g, P, d) {
    const w = d.w, hh = d.h, s = Math.max(4, Math.round(P.size)), a = (P.angle * Math.PI) / 180, cs = Math.cos(a), sn = Math.sin(a);
    const t = scratch('fxa'); t.filter = `blur(${(s * 0.35).toFixed(1)}px)`; t.drawImage(src, 0, 0); t.filter = 'none';
    const sm = t.getImageData(0, 0, w, hh).data, ink = P.mode === 'ink';
    if (ink) g.drawImage(src, 0, 0);
    else { g.drawImage(src, 0, 0); g.globalCompositeOperation = 'source-in'; g.fillStyle = P.c2; g.fillRect(0, 0, w, hh); g.globalCompositeOperation = 'source-over'; }
    const half = Math.ceil(Math.hypot(w, hh) / 2 / s) + 1, cx = w / 2, cy = hh / 2;
    if (ink) { g.fillStyle = P.c1; g.beginPath(); }
    for (let v = -half; v <= half; v++) for (let u = -half; u <= half; u++) {
      const x = cx + u * s * cs - v * s * sn, y = cy + u * s * sn + v * s * cs;
      if (x < -s || y < -s || x > w + s || y > hh + s) continue;
      const i = (clamp(Math.round(y), 0, hh - 1) * w + clamp(Math.round(x), 0, w - 1)) * 4;
      if (sm[i + 3] < 24) continue;
      const l = (0.299 * sm[i] + 0.587 * sm[i + 1] + 0.114 * sm[i + 2]) / 255;
      if (ink) { const r = s * 0.62 * Math.max(0, 0.82 - l) * 1.25; if (r < 0.5) continue; g.moveTo(x + r, y); g.arc(x, y, r, 0, Math.PI * 2); }
      else {
        const r = Math.min(s * 0.7, s * 0.5 * (0.3 + 0.9 * (1 - l))); if (r < 0.5) continue;
        g.fillStyle = `rgb(${sm[i] * 0.88 | 0},${sm[i + 1] * 0.88 | 0},${sm[i + 2] * 0.88 | 0})`; g.beginPath(); g.arc(x, y, r, 0, Math.PI * 2); g.fill();
      }
    }
    if (ink) g.fill();
    g.globalCompositeOperation = 'destination-in'; g.drawImage(src, 0, 0);
  }
  function fxCartoon(src, g, P, d) {
    const w = d.w, hh = d.h, n = w * hh, id = pixelsOf(src), p = id.data, L = Math.round(P.levels), step = 255 / (L - 1);
    let mag = null;
    if (P.edges > 0) { const t = scratch('fxa'); t.filter = 'blur(1px)'; t.drawImage(src, 0, 0); t.filter = 'none'; mag = sobel(lumaPremul(t.getImageData(0, 0, w, hh).data, n), w, hh).mag; }
    const es = P.edges / 100;
    for (let j = 0, i = 0; j < n; j++, i += 4) {
      if (!p[i + 3]) continue;
      let k = 1; if (mag) k = 1 - smooth01(60, 220, mag[j]) * es;
      p[i] = Math.round(p[i] / step) * step * k; p[i + 1] = Math.round(p[i + 1] / step) * step * k; p[i + 2] = Math.round(p[i + 2] / step) * step * k;
    }
    g.putImageData(id, 0, 0);
  }
  function fxNeon(src, g, P, d) {
    const w = d.w, hh = d.h, n = w * hh, t = scratch('fxa');
    t.filter = 'blur(0.8px)'; t.drawImage(src, 0, 0); t.filter = 'none';
    const sd = t.getImageData(0, 0, w, hh).data, sb = sobel(lumaPremul(sd, n), w, hh), lo = 260 - P.thresh * 2.2;
    const out = new ImageData(w, hh), o = out.data, c = hexToRgb(P.c1);
    for (let j = 0, i = 0; j < n; j++, i += 4) {
      const e = smooth01(lo, lo + 120, sb.mag[j]); if (e <= 0) continue;
      let r = c.r, gg = c.g, b = c.b;
      if (P.mode === 'picture') { const mx = Math.max(sd[i], sd[i + 1], sd[i + 2], 1), k = 255 / mx; r = sd[i] * k; gg = sd[i + 1] * k; b = sd[i + 2] * k; }
      else if (P.mode === 'rainbow') { const hc = hsvToRgb(((Math.atan2(sb.gy[j], sb.gx[j]) * 180) / Math.PI + 360) % 360, 1, 1); r = hc.r; gg = hc.g; b = hc.b; }
      o[i] = r; o[i + 1] = gg; o[i + 2] = b; o[i + 3] = e * 255;
    }
    t.putImageData(out, 0, 0);
    g.filter = `brightness(${(1 - (P.amount / 100) * 0.82).toFixed(3)})`; g.drawImage(src, 0, 0); g.filter = 'none';
    g.globalCompositeOperation = 'lighter';
    g.globalAlpha = P.amount / 100; g.filter = 'blur(7px)'; g.drawImage(W.fxa, 0, 0); g.filter = 'blur(2px)'; g.drawImage(W.fxa, 0, 0);
    g.filter = 'none'; g.globalAlpha = 1; g.drawImage(W.fxa, 0, 0);
  }
  function fxRetro(src, g, P, d) {
    const id = pixelsOf(src), p = id.data, a = P.amount / 100, f = (P.fade / 100) * 0.3;
    for (let i = 0; i < p.length; i += 4) {
      if (!p[i + 3]) continue;
      const r = p[i], gg = p[i + 1], b = p[i + 2];
      let sr = 0.393 * r + 0.769 * gg + 0.189 * b, sg = 0.349 * r + 0.686 * gg + 0.168 * b, sb = 0.272 * r + 0.534 * gg + 0.131 * b;
      sr = r + (sr - r) * a + 10 * a; sg = gg + (sg - gg) * a; sb = b + (sb - b) * a - 8 * a;
      p[i] = sr * (1 - f) + 255 * f * 0.55; p[i + 1] = sg * (1 - f) + 255 * f * 0.5; p[i + 2] = sb * (1 - f) + 255 * f * 0.42;
    }
    g.putImageData(id, 0, 0);
    fxVignetteOver(g, d, 0.35 * a);
  }
  function fxVignetteOver(g, d, alpha) {
    g.save(); g.globalCompositeOperation = 'source-atop'; g.translate(d.w / 2, d.h / 2); g.scale(d.w / 2, d.h / 2);
    const gr = g.createRadialGradient(0, 0, 0.55, 0, 0, 1.45); gr.addColorStop(0, 'rgba(0,0,0,0)'); gr.addColorStop(1, `rgba(0,0,0,${alpha})`);
    g.fillStyle = gr; g.fillRect(-1.5, -1.5, 3, 3); g.restore();
  }
  function fxDuotone(src, g, P) {
    const id = pixelsOf(src), p = id.data, a = P.amount / 100, k = 1 + P.contrast / 50, c1 = hexToRgb(P.c1), c2 = hexToRgb(P.c2);
    for (let i = 0; i < p.length; i += 4) {
      if (!p[i + 3]) continue;
      const l = clamp(((0.299 * p[i] + 0.587 * p[i + 1] + 0.114 * p[i + 2]) / 255 - 0.5) * k + 0.5, 0, 1);
      p[i] += (c1.r + (c2.r - c1.r) * l - p[i]) * a; p[i + 1] += (c1.g + (c2.g - c1.g) * l - p[i + 1]) * a; p[i + 2] += (c1.b + (c2.b - c1.b) * l - p[i + 2]) * a;
    }
    g.putImageData(id, 0, 0);
  }
  const GRADMAPS = {
    sunset: ['#1a0b2e', '#6b1d5c', '#d9435e', '#f99256', '#ffe8a3'], fire: ['#000000', '#5c0a00', '#d42a00', '#ff8c00', '#ffe14d', '#ffffff'],
    ocean: ['#020617', '#0c3b66', '#0e7490', '#5eead4', '#f0fdfa'], neon: ['#0d0221', '#3d0a91', '#ff00a0', '#00f0ff', '#ffffff'],
    noir: ['#000000', '#ffffff'], gold: ['#1c1206', '#6b4513', '#c08a2e', '#f2d37a', '#fffbea'], forest: ['#0b1a0f', '#1f4d2b', '#4c8a3a', '#b7d36a', '#f4f1c9'],
    candy: ['#3b0764', '#db2777', '#f9a8d4', '#a5f3fc', '#ffffff'], thermal: ['#000004', '#2c105c', '#b42a5d', '#f67e2c', '#fcf8b0', '#ffffff'],
    rainbow: ['#4c1d95', '#2563eb', '#06b6d4', '#22c55e', '#facc15', '#f97316', '#ef4444'],
  };
  function fxGradMap(src, g, P) {
    const stops = (P.mode === 'custom' ? [P.c1, P.c2] : GRADMAPS[P.mode] || GRADMAPS.sunset).map(hexToRgb), n = stops.length - 1;
    const lut = new Uint8ClampedArray(256 * 3);
    for (let v = 0; v < 256; v++) { const t = (v / 255) * n, i = Math.min(n - 1, Math.floor(t)), f = t - i, A = stops[i], B = stops[i + 1]; lut[v * 3] = A.r + (B.r - A.r) * f; lut[v * 3 + 1] = A.g + (B.g - A.g) * f; lut[v * 3 + 2] = A.b + (B.b - A.b) * f; }
    const id = pixelsOf(src), p = id.data, a = P.amount / 100, k = 1 + P.contrast / 50, sh = P.shift / 100;
    for (let i = 0; i < p.length; i += 4) {
      if (!p[i + 3]) continue;
      const l = Math.round(clamp(((0.299 * p[i] + 0.587 * p[i + 1] + 0.114 * p[i + 2]) / 255 - 0.5) * k + 0.5 + sh, 0, 1) * 255) * 3;
      p[i] += (lut[l] - p[i]) * a; p[i + 1] += (lut[l + 1] - p[i + 1]) * a; p[i + 2] += (lut[l + 2] - p[i + 2]) * a;
    }
    g.putImageData(id, 0, 0);
  }
  function fxMirror(src, g, P, d) {
    const w = d.w, hh = d.h, hw = w / 2, hh2 = hh / 2;
    const half = (clip, tx, ty, sx, sy) => { g.save(); g.beginPath(); g.rect(...clip); g.clip(); g.clearRect(...clip); g.translate(tx, ty); g.scale(sx, sy); g.drawImage(src, 0, 0); g.restore(); };
    if (P.mode === 'quad') {
      for (const qx of [0, 1]) for (const qy of [0, 1]) half([qx * hw, qy * hh2, hw, hh2], qx ? w : 0, qy ? hh : 0, qx ? -1 : 1, qy ? -1 : 1);
      return;
    }
    g.drawImage(src, 0, 0);
    if (P.mode === 'lr') half([hw, 0, w - hw, hh], w, 0, -1, 1);
    else if (P.mode === 'rl') half([0, 0, hw, hh], w, 0, -1, 1);
    else if (P.mode === 'tb') half([0, hh2, w, hh - hh2], 0, hh, 1, -1);
    else half([0, 0, w, hh2], 0, hh, 1, -1);
  }
  function fxLeak(src, g, P, d) {
    const w = d.w, hh = d.h, rnd = rng(FX.seed * 19 + 11), t = scratch('fxa'), big = Math.max(w, hh);
    t.globalCompositeOperation = 'screen';
    for (let k = 0; k < 3; k++) {
      const side = Math.floor(rnd() * 4), u = rnd();
      const cx = side === 0 ? 0 : side === 1 ? w : u * w, cy = side === 2 ? 0 : side === 3 ? hh : u * hh;
      const rad = big * (0.25 + rnd() * 0.45) * (P.size / 60), c = hexToRgb(k === 1 ? P.c2 : P.c1);
      const gr = t.createRadialGradient(cx, cy, 0, cx, cy, Math.max(4, rad));
      gr.addColorStop(0, `rgba(${c.r},${c.g},${c.b},0.95)`); gr.addColorStop(0.45, `rgba(${c.r},${c.g},${c.b},0.45)`); gr.addColorStop(1, `rgba(${c.r},${c.g},${c.b},0)`);
      t.fillStyle = gr; t.fillRect(0, 0, w, hh);
    }
    g.drawImage(src, 0, 0);
    g.globalCompositeOperation = 'screen'; g.globalAlpha = P.amount / 100; g.drawImage(W.fxa, 0, 0);
    g.globalAlpha = 1; g.globalCompositeOperation = 'destination-in'; g.drawImage(src, 0, 0);
  }
  function fxSparkle(src, g, P, d) {
    const w = d.w, hh = d.h, p = pixelsOf(src).data, rnd = rng(FX.seed * 23 + 1), step = Math.max(4, Math.round(P.size * 0.7)), cut = (P.thresh / 100) * 235;
    g.drawImage(src, 0, 0);
    const cands = [];
    for (let y = 0; y < hh; y += step) for (let x = 0; x < w; x += step) {
      const i = (y * w + x) * 4; if (p[i + 3] < 100) continue;
      const l = 0.299 * p[i] + 0.587 * p[i + 1] + 0.114 * p[i + 2]; if (l >= cut) cands.push(x, y, l);
    }
    const count = Math.min(500, Math.round((cands.length / 3) * (P.amount / 100) * 0.3));
    g.fillStyle = P.c1; g.shadowColor = P.c1;
    for (let k = 0; k < count; k++) {
      const j = Math.floor(rnd() * (cands.length / 3)) * 3, x = cands[j] + (rnd() - 0.5) * step, y = cands[j + 1] + (rnd() - 0.5) * step;
      const s = P.size * (0.45 + rnd() * 0.9) * (0.6 + cands[j + 2] / 640), q = s * 0.12;
      g.shadowBlur = s * 0.7; g.beginPath(); g.moveTo(x, y - s);
      g.quadraticCurveTo(x + q, y - q, x + s * 0.8, y); g.quadraticCurveTo(x + q, y + q, x, y + s);
      g.quadraticCurveTo(x - q, y + q, x - s * 0.8, y); g.quadraticCurveTo(x - q, y - q, x, y - s); g.fill();
    }
  }
  function effectCanvas(L, outName) {
    const def = FX_DEFS[FX.kind], P = fxParams();
    if (FX.kind === 'pixel') return maskToSelection(L.canvas, pixelateCanvas(L.canvas, outName, P));
    if (def.group === 'video') {
      const g = scratch(outName); g.save();
      try { def.fn(L.canvas, g, P, S.doc); } finally { g.restore(); g.globalAlpha = 1; g.globalCompositeOperation = 'source-over'; g.filter = 'none'; g.setTransform(1, 0, 0, 1, 0, 0); g.shadowBlur = 0; }
      return maskToSelection(L.canvas, W[outName]);
    }
    const d = S.doc, g = wctx(outName); g.clearRect(0, 0, d.w, d.h);
    if (PV.boundsVer !== L.version || PV.boundsLayer !== L) { PV.bounds = contentBounds(L); PV.boundsVer = L.version; PV.boundsLayer = L; }
    const b = PV.bounds; if (!b) { g.drawImage(L.canvas, 0, 0); return W[outName]; }
    const sg = wctx('sil'); sg.clearRect(0, 0, d.w, d.h); sg.drawImage(L.canvas, 0, 0);
    sg.globalCompositeOperation = 'source-in'; sg.fillStyle = P.c1; sg.fillRect(0, 0, d.w, d.h); sg.globalCompositeOperation = 'source-over';
    const sil = W.sil;
    const blit = (dx, dy) => g.drawImage(sil, b.x, b.y, b.w, b.h, b.x + dx, b.y + dy, b.w, b.h);
    if (FX.kind === 'outline') {
      const r = P.size; g.globalAlpha = P.strength / 100;
      const tmp = wctx('pv2'); tmp.clearRect(0, 0, d.w, d.h);
      for (const rr of [r, r * 0.66, r * 0.33]) {
        if (rr < 0.5) continue;
        const n = clamp(Math.ceil((Math.PI * 2 * rr) / 1.5), 8, 64);
        for (let k = 0; k < n; k++) { const t = (k / n) * Math.PI * 2; tmp.drawImage(sil, b.x, b.y, b.w, b.h, b.x + Math.cos(t) * rr, b.y + Math.sin(t) * rr, b.w, b.h); }
      }
      g.drawImage(W.pv2, 0, 0);
    } else if (FX.kind === 'glow') {
      g.filter = `blur(${P.size}px)`;
      const reps = 1 + Math.round(P.strength / 40); g.globalAlpha = Math.min(1, P.strength / 70);
      for (let k = 0; k < reps; k++) blit(0, 0);
      g.filter = 'none';
    } else {
      g.filter = `blur(${P.size / 2}px)`; g.globalAlpha = P.strength / 100;
      blit(P.dist * 0.7071, P.dist * 0.7071); g.filter = 'none';
    }
    g.globalAlpha = 1; g.drawImage(L.canvas, 0, 0);
    return W[outName];
  }
  function applyPreviewToLayer(label) {
    const L = activeLayer(); if (!canEdit(L)) return;
    let result = PV.canvas && PV.layer === L ? PV.canvas : null;
    if (!result) {
      if (label === 'Effect') result = effectCanvas(L, 'pv');
      else if (adjActive()) result = maskToSelection(L.canvas, adjustCanvas(L.canvas, ADJ, 'pv'));
    }
    if (!result) { toast('Move a slider first'); return; }
    const keep = mkCanvas(S.doc.w, S.doc.h); keep.getContext('2d').drawImage(result, 0, 0);
    const tb = L.text; snapshotLayer(L); rasterizeText(L);
    L.ctx.clearRect(0, 0, S.doc.w, S.doc.h); L.ctx.drawImage(keep, 0, 0);
    PV.canvas = null; PV.layer = null; PV.mode = null;
    const fxName = FX_DEFS[FX.kind].label;
    bumpLayer(L); recordPixelEdit(L, fullRect(), label === 'Effect' ? fxName : label, tb);
    if (label === 'Adjust') resetAdjustUI(); else FX.touched = false;
    toast(label === 'Effect' ? (FX.kind === 'pixel' ? 'Pixelated!' : `${fxName} applied`) : 'Adjustments applied');
  }
  // Shared "put this result on the layer" step for one-click changes
  function applyResult(L, res, label) {
    const keep = mkCanvas(S.doc.w, S.doc.h); keep.getContext('2d').drawImage(res, 0, 0);
    const tb = L.text; snapshotLayer(L); rasterizeText(L);
    L.ctx.clearRect(0, 0, S.doc.w, S.doc.h); L.ctx.drawImage(keep, 0, 0);
    bumpLayer(L); recordPixelEdit(L, fullRect(), label, tb);
  }
  // Photoshop-style Auto Tone: stretches each color channel so the darkest part is black and the brightest is white
  function autoFix() {
    const L = activeLayer(); if (!canEdit(L)) return;
    finishInteractions('tool'); beforeEdit();
    const d = S.doc, id = L.ctx.getImageData(0, 0, d.w, d.h), p = id.data;
    const hist = [new Uint32Array(256), new Uint32Array(256), new Uint32Array(256)]; let n = 0;
    for (let i = 0; i < p.length; i += 4) { if (p[i + 3] < 16) continue; hist[0][p[i]]++; hist[1][p[i + 1]]++; hist[2][p[i + 2]]++; n++; }
    if (!n) { toast('This layer is empty'); return; }
    const clip = n * 0.005, luts = [];
    let changed = false;
    for (const hc of hist) {
      let lo = 0, hi = 255, acc = 0;
      while (lo < 255 && (acc += hc[lo]) <= clip) lo++;
      acc = 0; while (hi > 0 && (acc += hc[hi]) <= clip) hi--;
      const lut = new Uint8ClampedArray(256);
      if (hi - lo < 12) for (let v = 0; v < 256; v++) lut[v] = v;
      else { for (let v = 0; v < 256; v++) lut[v] = ((v - lo) * 255) / (hi - lo); if (lo > 1 || hi < 254) changed = true; }
      luts.push(lut);
    }
    if (!changed) { toast('Colors already look balanced — nothing to fix'); return; }
    for (let i = 0; i < p.length; i += 4) { if (!p[i + 3]) continue; p[i] = luts[0][p[i]]; p[i + 1] = luts[1][p[i + 1]]; p[i + 2] = luts[2][p[i + 2]]; }
    const g = scratch('pv'); g.putImageData(id, 0, 0);
    applyResult(L, maskToSelection(L.canvas, W.pv), 'Auto fix');
    toast('Colors auto-fixed ✨');
  }
  let removingBg = false;
  async function removeBackground() {
    const L = activeLayer(); if (!canEdit(L) || removingBg) return;
    finishInteractions('tool'); discardPreview();
    const d = S.doc;
    let b = contentBounds(L);
    if (!b) { toast('This layer is empty'); return; }
    if (S.sel) {
      const hs = clipRect(S.sel.bounds);
      const pad = hs ? Math.round(Math.max(hs.w, hs.h) * 0.15) + 8 : 0;
      const x0 = hs ? Math.max(b.x, hs.x - pad) : 0, y0 = hs ? Math.max(b.y, hs.y - pad) : 0;
      const x1 = hs ? Math.min(b.x + b.w, hs.x + hs.w + pad) : 0, y1 = hs ? Math.min(b.y + b.h, hs.y + hs.h + pad) : 0;
      b = hs && x1 > x0 && y1 > y0 ? { x: x0, y: y0, w: x1 - x0, h: y1 - y0 } : null;
      if (!b) { toast('Your selection is not on anything in this layer'); return; }
    }
    const crop = cropCanvas(L.canvas, b);
    // Does the crop have see-through parts? Then use object detection (color mode would see them as black).
    let hasHoles = false;
    try { const a = crop.getContext('2d').getImageData(0, 0, b.w, b.h).data; let n = 0; for (let i = 3; i < a.length; i += 4) if (a[i] < 250) n++; hasHoles = n > b.w * b.h * 0.01; } catch (e) { /* ignore */ }
    const imageB64 = await blobToBase64(await canvasToBlob(crop));
    const hintB64 = S.sel ? await blobToBase64(await canvasToBlob(cropCanvas(selMask(), b))) : '';
    const btn = $('psRemoveBg'), oldHtml = btn.innerHTML;
    removingBg = true; btn.disabled = true; btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Finding the object…';
    toast('Finding the object…');
    try {
      const api = await bridge();
      if (!api) throw new Error('Remove background needs the Paint Studio app');
      const data = (await api.remove_background(imageB64, hasHoles ? 'object' : 'smart', 38, hintB64)) || {};
      if (data.error) throw new Error(data.error);
      if (data.status !== 'success' || !data.image_base64) { toast((data.reason || 'Could not find a clear object') + ' — try selecting around it first.'); return; }
      const img = await loadImageFromSrc(data.image_base64);
      if (S.doc !== d || !d.layers.includes(L)) return;
      const tb = L.text, usedSel = !!S.sel; snapshotLayer(L); rasterizeText(L);
      if (usedSel) L.ctx.clearRect(0, 0, d.w, d.h); else L.ctx.clearRect(b.x, b.y, b.w, b.h);
      L.ctx.drawImage(img, b.x, b.y, b.w, b.h);
      bumpLayer(L); recordPixelEdit(L, usedSel ? fullRect() : b, 'Remove background', tb);
      if (usedSel) clearSelection();
      toast(data.method === 'object' ? 'Background removed around the object ✨' : (data.title || 'Background removed'));
    } catch (e) {
      toast(e.message || 'Remove background failed');
    } finally {
      removingBg = false; btn.disabled = false; btn.innerHTML = oldHtml;
    }
  }
  function filterLayer(filter, label) {
    const L = activeLayer(); if (!canEdit(L)) return;
    beforeEdit();
    const g = wctx('pv'); g.clearRect(0, 0, S.doc.w, S.doc.h); g.filter = filter; g.drawImage(L.canvas, 0, 0); g.filter = 'none';
    const res = maskToSelection(L.canvas, W.pv);
    const keep = mkCanvas(S.doc.w, S.doc.h); keep.getContext('2d').drawImage(res, 0, 0);
    const tb = L.text; snapshotLayer(L); rasterizeText(L);
    L.ctx.clearRect(0, 0, S.doc.w, S.doc.h); L.ctx.drawImage(keep, 0, 0);
    bumpLayer(L); recordPixelEdit(L, fullRect(), label, tb);
  }
  function offsetHalf() {
    const L = activeLayer(); if (!canEdit(L)) return;
    beforeEdit();
    const d = S.doc, dx = Math.floor(d.w / 2), dy = Math.floor(d.h / 2);
    const tb = L.text; snapshotLayer(L); rasterizeText(L);
    L.ctx.clearRect(0, 0, d.w, d.h);
    for (const [ox, oy] of [[dx, dy], [dx - d.w, dy], [dx, dy - d.h], [dx - d.w, dy - d.h]]) L.ctx.drawImage(W.pre, ox, oy);
    bumpLayer(L); recordPixelEdit(L, fullRect(), 'Shift by half', tb);
    toast('Edges now meet in the middle. Paint over the seam, then shift again.');
  }
  function drawCurves() {
    const cv = E.curves; if (!cv) return;
    const g = cv.getContext('2d'), w = cv.width, hh = cv.height, pad = 10, iw = w - pad * 2, ih = hh - pad * 2;
    g.clearRect(0, 0, w, hh); g.fillStyle = '#16161d'; g.fillRect(0, 0, w, hh);
    // histogram of the current layer behind the curve
    const L = activeLayer();
    if (L && S.doc && CURVE.hist !== L.version + ':' + CURVE.ch + ':' + S.doc.layers.indexOf(L)) {
      CURVE.hist = L.version + ':' + CURVE.ch + ':' + S.doc.layers.indexOf(L);
      try {
        const d = S.doc, st = Math.max(1, Math.floor(Math.sqrt((d.w * d.h) / 250000))), data = L.ctx.getImageData(0, 0, d.w, d.h).data, hist = new Float32Array(256);
        for (let y = 0; y < d.h; y += st) for (let x = 0; x < d.w; x += st) {
          const i = (y * d.w + x) * 4; if (data[i + 3] < 16) continue;
          const v = CURVE.ch === 'r' ? data[i] : CURVE.ch === 'g' ? data[i + 1] : CURVE.ch === 'b' ? data[i + 2] : Math.round(0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2]);
          hist[v]++;
        }
        let mx = 0; for (const v of hist) mx = Math.max(mx, v); CURVE.histData = mx ? hist.map((v) => Math.sqrt(v / mx)) : null;
      } catch (e) { CURVE.histData = null; }
    }
    if (CURVE.histData) { g.fillStyle = 'rgba(255,255,255,0.10)'; for (let v = 0; v < 256; v++) { const bh = CURVE.histData[v] * ih; g.fillRect(pad + (v / 255) * iw, pad + ih - bh, iw / 256 + 0.6, bh); } }
    g.strokeStyle = 'rgba(255,255,255,0.08)'; g.lineWidth = 1; g.beginPath();
    for (let k = 1; k < 4; k++) { g.moveTo(pad + (iw * k) / 4, pad); g.lineTo(pad + (iw * k) / 4, pad + ih); g.moveTo(pad, pad + (ih * k) / 4); g.lineTo(pad + iw, pad + (ih * k) / 4); }
    g.stroke(); g.strokeStyle = 'rgba(255,255,255,0.18)'; g.setLineDash([4, 4]); g.beginPath(); g.moveTo(pad, pad + ih); g.lineTo(pad + iw, pad); g.stroke(); g.setLineDash([]);
    const col = { rgb: '#e5e7eb', r: '#f87171', g: '#4ade80', b: '#60a5fa' };
    // the other channels' curves, faint
    for (const ch of ['r', 'g', 'b', 'rgb']) {
      if (ch === CURVE.ch || curveIsFlat(CURVE.pts[ch])) continue;
      const lut = curveLut(CURVE.pts[ch]); g.strokeStyle = col[ch] + '55'; g.lineWidth = 1.5; g.beginPath();
      for (let v = 0; v < 256; v++) { const x = pad + (v / 255) * iw, y = pad + ih - (lut[v] / 255) * ih; if (v) g.lineTo(x, y); else g.moveTo(x, y); } g.stroke();
    }
    const lut = curveLut(CURVE.pts[CURVE.ch]); g.strokeStyle = col[CURVE.ch]; g.lineWidth = 3; g.beginPath();
    for (let v = 0; v < 256; v++) { const x = pad + (v / 255) * iw, y = pad + ih - (lut[v] / 255) * ih; if (v) g.lineTo(x, y); else g.moveTo(x, y); }
    g.stroke();
    for (const [px, py] of CURVE.pts[CURVE.ch]) { g.beginPath(); g.arc(pad + (px / 255) * iw, pad + ih - (py / 255) * ih, 7, 0, Math.PI * 2); g.fillStyle = '#fff'; g.fill(); g.strokeStyle = '#8b5cf6'; g.lineWidth = 3; g.stroke(); }
  }
  function bindCurves() {
    const cv = E.curves; if (!cv) return;
    const toVal = (e) => { const r = cv.getBoundingClientRect(), pad = (10 / cv.width) * r.width, iw = r.width - pad * 2, ih = r.height - pad * 2;
      return [((e.clientX - r.left - pad) / iw) * 255, (1 - (e.clientY - r.top - pad) / ih) * 255, r]; };
    const changed = () => { drawCurves(); schedulePreview(); };
    cv.addEventListener('pointerdown', (e) => {
      if (!S.doc) return;
      const [x, y, r] = toVal(e), pts = CURVE.pts[CURVE.ch], tol = (14 / r.width) * 255;
      let hit = pts.findIndex(([px, py]) => Math.hypot(px - x, (py - y) * (r.width / r.height)) < tol * 1.4);
      if (hit < 0) { pts.push([clamp(Math.round(x), 1, 254), clamp(Math.round(y), 0, 255)]); pts.sort((a, b) => a[0] - b[0]); hit = pts.findIndex((q) => q[0] === clamp(Math.round(x), 1, 254)); }
      CURVE.drag = hit; cv.setPointerCapture(e.pointerId); changed();
    });
    cv.addEventListener('pointermove', (e) => {
      if (CURVE.drag < 0) return;
      const [x, y] = toVal(e), pts = CURVE.pts[CURVE.ch], i = CURVE.drag, end = i === 0 || i === pts.length - 1;
      const out = !end && (y < -40 || y > 295 || x < -40 || x > 295);
      if (out) { pts.splice(i, 1); CURVE.drag = -1; changed(); return; }
      const lo = i > 0 ? pts[i - 1][0] + 1 : 0, hi = i < pts.length - 1 ? pts[i + 1][0] - 1 : 255;
      pts[i] = [end ? (i === 0 ? clamp(Math.round(x), 0, hi) : clamp(Math.round(x), lo, 255)) : clamp(Math.round(x), lo, hi), clamp(Math.round(y), 0, 255)];
      changed();
    });
    const up = () => { CURVE.drag = -1; };
    cv.addEventListener('pointerup', up); cv.addEventListener('pointercancel', up);
    cv.addEventListener('dblclick', (e) => {
      const [x, y, r] = toVal(e), pts = CURVE.pts[CURVE.ch], tol = (14 / r.width) * 255;
      const i = pts.findIndex(([px, py]) => Math.hypot(px - x, py - y) < tol * 1.6);
      if (i > 0 && i < pts.length - 1) { pts.splice(i, 1); changed(); }
    });
    E.panel.querySelectorAll('[data-ps-curve]').forEach((b) => b.addEventListener('click', () => {
      CURVE.ch = b.dataset.psCurve; E.panel.querySelectorAll('[data-ps-curve]').forEach((x) => x.classList.toggle('ps-on', x === b)); drawCurves();
    }));
    const PRE = { s: [[0, 0], [64, 46], [192, 210], [255, 255]], fade: [[0, 34], [128, 132], [255, 240]], bright: [[0, 0], [118, 150], [255, 255]] };
    E.panel.querySelectorAll('[data-ps-cpreset]').forEach((b) => b.addEventListener('click', () => { CURVE.pts[CURVE.ch] = PRE[b.dataset.psCpreset].map((q) => q.slice()); changed(); }));
    $('psCurveReset').addEventListener('click', () => { CURVE.pts[CURVE.ch] = [[0, 0], [255, 255]]; changed(); });
  }
  function resetAdjustUI() {
    for (const k of Object.keys(ADJ)) ADJ[k] = 0;
    for (const k of Object.keys(CURVE.pts)) CURVE.pts[k] = [[0, 0], [255, 255]];
    drawCurves();
    E.panel.querySelectorAll('[data-ps-adj]').forEach((inp) => { inp.value = 0; inp.nextElementSibling.textContent = '0'; syncSlider(inp); });
    if (PV.mode === 'adjust') clearPreview();
  }

  // ------------------------------------------------------------------
  // Canvas resize
  // ------------------------------------------------------------------
  // Rebuilds every layer at a new canvas size. drawLayer(g, oldCanvas) paints the old pixels;
  // mapText(text) moves a text layer (return null to turn it into a normal picture layer).
  function remapDoc(nw, nh, drawLayer, mapText, label) {
    finishInteractions('tool'); discardPreview(); CR = null;
    const d = S.doc, ow = d.w, oh = d.h, all = [].concat(...allLayerLists());
    const old = all.map((L) => ({ L, canvas: L.canvas, ctx: L.ctx, mask: L.mask, maskCtx: L.maskCtx, text: L.text ? { ...L.text } : null }));
    const fresh = all.map((L) => {
      let c = null, g = null, m = null, mg = null;
      if (!L.isGroup) { c = mkCanvas(nw, nh); g = c.getContext('2d'); g.imageSmoothingQuality = 'high'; g.save(); drawLayer(g, L.canvas); g.restore(); }
      if (L.mask) { m = mkCanvas(nw, nh); mg = m.getContext('2d'); mg.fillStyle = '#ffffff'; mg.fillRect(0, 0, nw, nh); mg.imageSmoothingQuality = 'high'; mg.save(); drawLayer(mg, L.mask); mg.restore(); }
      return { L, canvas: c, ctx: g, mask: m, maskCtx: mg, text: L.text && mapText ? mapText({ ...L.text }) : null };
    });
    const apply = (set, w, hh) => {
      d.w = w; d.h = hh;
      set.forEach((s2) => {
        const L = s2.L; L.canvas = s2.canvas; L.ctx = s2.ctx; L.mask = s2.mask; L.maskCtx = s2.maskCtx; L._mA = null;
        L.text = s2.text ? { ...s2.text } : null; L.textBounds = null; if (L.text) renderTextLayer(L, true); L.thumbDirty = true; L.version++;
      });
      if (d.slides) d.slides.forEach((sl) => { sl._img = null; sl._onion = null; });
      S.sel = null; S.clone.src = null; S.clone.off = null; BC.clear(); freeWork(); fitView(); refreshLayers(); updateHint(); updateSizeBtn(); if (d.slides) renderSlides();
    };
    apply(fresh, nw, nh);
    pushHistory({ label, slideId: null, bytes: (ow * oh + nw * nh) * 4 * all.length, undo() { apply(old, ow, oh); }, redo() { apply(fresh, nw, nh); } });
  }
  // mode: 'scale' = stretch to exactly the new size, 'fit' = keep shape & add space, 'fill' = keep shape & trim edges,
  // 'canvas' = keep the drawing's size and add / cut space around it.
  function solidColorOf(c) { // the colour of a fully-filled layer (like a white Background), else null
    try {
      const g = c.getContext('2d'), w = c.width, hh = c.height, step = Math.max(1, Math.floor(Math.sqrt((w * hh) / 20000)));
      const d = g.getImageData(0, 0, w, hh).data;
      for (let y = 0; y < hh; y += step) for (let x = 0; x < w; x += step) if (d[(y * w + x) * 4 + 3] < 255) return null;
      return `rgb(${d[0]},${d[1]},${d[2]})`;
    } catch (e) { return null; }
  }
  function resizeDoc(nw, nh, mode) {
    if (mode === true) mode = 'scale'; else if (mode === false || !mode) mode = 'canvas';
    const d = S.doc, ow = d.w, oh = d.h;
    nw = clamp(Math.round(nw), 16, 4096); nh = clamp(Math.round(nh), 16, 4096);
    if (nw === ow && nh === oh) { toast('The canvas is already that size'); return; }
    let kx = 1, ky = 1, ox = Math.round((nw - ow) / 2), oy = Math.round((nh - oh) / 2);
    if (mode === 'scale') { kx = nw / ow; ky = nh / oh; ox = 0; oy = 0; }
    else if (mode === 'fit' || mode === 'fill') {
      const k = mode === 'fit' ? Math.min(nw / ow, nh / oh) : Math.max(nw / ow, nh / oh);
      kx = ky = k; ox = (nw - ow * k) / 2; oy = (nh - oh * k) / 2;
    }
    const fills = new Map(); // a filled background on any slide stays filled in the new space
    if (mode === 'fit' || mode === 'canvas') for (const ls of allLayerLists()) { const b = ls[0]; if (b && !b.isGroup && !b.text) { const f = solidColorOf(b.canvas); if (f) fills.set(b.canvas, f); } }
    remapDoc(nw, nh, (g, c) => {
      if (fills.has(c)) { g.fillStyle = fills.get(c); g.fillRect(0, 0, nw, nh); }
      g.drawImage(c, ox, oy, ow * kx, oh * ky);
    }, (text) => {
      const k = Math.min(kx, ky);
      text.x = text.x * kx + ox; text.y = text.y * ky + oy;
      if (k !== 1) { text.size = Math.max(4, Math.round(text.size * k)); text.outline = Math.round(text.outline * k); }
      return text;
    }, 'Resize canvas');
    toast(`Canvas is now ${nw} × ${nh} px`);
  }
  function cropDoc(rect) {
    const r = clipRect({ x: Math.round(rect.x), y: Math.round(rect.y), w: Math.round(rect.w), h: Math.round(rect.h) });
    if (!r || r.w < 2 || r.h < 2) { toast('That crop box is outside the canvas'); return; }
    if (r.x === 0 && r.y === 0 && r.w === S.doc.w && r.h === S.doc.h) { toast('The crop box already covers the whole canvas'); return; }
    remapDoc(r.w, r.h, (g, c) => g.drawImage(c, -r.x, -r.y), (text) => { text.x -= r.x; text.y -= r.y; return text; }, 'Crop');
    toast(`Cropped to ${r.w} × ${r.h} px`);
  }
  function rotateDoc(dir) {
    const d = S.doc, w = d.w, hh = d.h, hadText = [].concat(...allLayerLists()).some((L) => L.text);
    remapDoc(hh, w, (g, c) => { if (dir > 0) { g.translate(hh, 0); g.rotate(Math.PI / 2); } else { g.translate(0, w); g.rotate(-Math.PI / 2); } g.drawImage(c, 0, 0); }, null, dir > 0 ? 'Rotate canvas right' : 'Rotate canvas left');
    toast(hadText ? 'Canvas rotated. Text layers are now normal picture layers.' : 'Canvas rotated');
  }
  function flipDoc(axis) {
    const d = S.doc, w = d.w, hh = d.h, hadText = [].concat(...allLayerLists()).some((L) => L.text);
    remapDoc(w, hh, (g, c) => { if (axis === 'x') { g.translate(w, 0); g.scale(-1, 1); } else { g.translate(0, hh); g.scale(1, -1); } g.drawImage(c, 0, 0); }, null, axis === 'x' ? 'Flip canvas ↔' : 'Flip canvas ↕');
    toast(hadText ? 'Canvas flipped. Text layers are now normal picture layers.' : 'Canvas flipped');
  }

  // ------------------------------------------------------------------
  // Documents: create / open / save / export / autosave
  // ------------------------------------------------------------------
  function createDoc(o) {
    closeEverything();
    const w = clamp(Math.round(o.w), 16, 4096), hh = clamp(Math.round(o.h), 16, 4096);
    freeWork();
    S.doc = { w, h: hh, kind: o.kind || 'custom', name: o.name || 'Untitled', layers: [], active: 0, layerCounter: 1, id: Date.now() };
    if (o.bg && o.bg !== 'transparent') { const L = makeLayer('Background', w, hh); L.ctx.fillStyle = o.bg; L.ctx.fillRect(0, 0, w, hh); S.doc.layers.push(L); }
    if (!o.noDefaultLayer) S.doc.layers.push(makeLayer('Layer 1', w, hh));
    S.doc.active = Math.max(0, S.doc.layers.length - 1);
    S.sel = null; S.iconOverlay = S.doc.kind === 'icon'; S.tilePreview = false; S.viewMirror = false; S.view.rot = 0; syncRotLabel(); LQ.base = null; LQ.baseLayer = null;
    CR = null; BC.clear(); S.clone.src = null; S.clone.off = null; S.guides = [];
    resetHistory(); showEditor(); S.needFit = true;
    S.dirty = false; S.autosaveDirty = !o.noDefaultLayer;
    ensureSlides();
    refreshAll();
  }
  async function openImageAsDoc(file) {
    try {
      const img = await loadImageFromFile(file);
      let w = img.naturalWidth, hh = img.naturalHeight; const sc = Math.min(1, 4096 / w, 4096 / hh);
      w = Math.round(w * sc); hh = Math.round(hh * sc);
      createDoc({ w, h: hh, bg: 'transparent', kind: 'custom', name: file.name.replace(/\.[^.]+$/, ''), noDefaultLayer: true });
      const L = makeLayer('Image', w, hh); L.ctx.imageSmoothingQuality = 'high'; L.ctx.drawImage(img, 0, 0, w, hh);
      S.doc.layers.push(L); S.doc.layers.push(makeLayer('Layer 1', w, hh)); S.doc.active = 1; S.autosaveDirty = true; syncSlide();
      refreshAll();
      if (sc < 1) toast('Big image shrunk to 4096 px to keep things fast');
    } catch (e) { toast(e.message || 'Could not open that image'); }
  }
  async function encodeLayer(L) {
    if (L.isGroup) return null;
    if (L._blob && L._blobVer === L.version && L._blobW === L.canvas.width) return L._blob;
    const b = await canvasToBlob(L.canvas); L._blob = b; L._blobVer = L.version; L._blobW = L.canvas.width; return b;
  }
  async function encodeMask(L) {
    if (!L.mask) return null;
    if (L._mblob && L._mblobVer === L.version && L._mblobW === L.mask.width) return L._mblob;
    const b = await canvasToBlob(L.mask); L._mblob = b; L._mblobVer = L.version; L._mblobW = L.mask.width; return b;
  }
  function layerMeta(L) {
    return { name: L.name, visible: L.visible, opacity: L.opacity, blend: L.blend, locked: L.locked, alphaLock: L.alphaLock, reference: L.reference, clip: !!L.clip, text: L.text,
      id: L.id, parent: L.parent || null, isGroup: !!L.isGroup, collapsed: !!L.collapsed, maskOn: L.maskOn !== false };
  }
  // asBlob: autosave keeps Blobs; project files keep data: URLs
  async function packLayers(ls, asBlob) {
    const out = [];
    for (const L of ls) {
      const e = layerMeta(L), b = await encodeLayer(L), m = await encodeMask(L);
      if (asBlob) { e.blob = b; e.maskBlob = m; } else { e.png = b ? await blobToDataUrl(b) : null; e.maskPng = m ? await blobToDataUrl(m) : null; }
      out.push(e);
    }
    return out;
  }
  const slideMeta = (sl) => ({ name: sl.name, duration: sl.duration, trans: { ...sl.trans }, active: sl.active });
  async function serializeProject() {
    const d = S.doc; syncSlide();
    const slides = [];
    for (const sl of d.slides) slides.push({ ...slideMeta(sl), layers: await packLayers(sl.layers, false) });
    // "layers" (the open slide) keeps older Paint Studio versions able to open the file
    return JSON.stringify({ app: 'cts-paint', version: 2, name: d.name, kind: d.kind, w: d.w, h: d.h, active: d.active, layers: slides[d.slideIdx].layers, slides, slideIdx: d.slideIdx, anim: { ...S.anim } });
  }
  // turns saved layer entries ({...meta, load(), loadMask()}) back into layers & folders
  async function buildLayersFrom(list) {
    const d = S.doc, out = [], idMap = new Map();
    for (const l of list) {
      let L;
      if (l.isGroup) { L = makeGroup(l.name || 'Folder'); L.collapsed = !!l.collapsed; L.blend = l.blend || 'pass-through'; }
      else {
        L = makeLayer(l.name || 'Layer', d.w, d.h);
        try { if (l.load) { const img = await l.load(); if (img) L.ctx.drawImage(img, 0, 0); } } catch (e) { console.warn('[Paint] layer load failed', e); }
        Object.assign(L, { blend: l.blend || 'source-over', alphaLock: !!l.alphaLock, reference: !!l.reference, text: l.text || null });
      }
      Object.assign(L, { visible: l.visible !== false, opacity: typeof l.opacity === 'number' ? l.opacity : 1, locked: !!l.locked, clip: !!l.clip });
      if (l.loadMask) {
        try { const mi = await l.loadMask(); if (mi) { const c = mkCanvas(d.w, d.h), g = c.getContext('2d'); g.fillStyle = '#ffffff'; g.fillRect(0, 0, d.w, d.h); g.drawImage(mi, 0, 0); L.mask = c; L.maskCtx = g; L.maskOn = l.maskOn !== false; } } catch (e) { console.warn('[Paint] mask load failed', e); }
      }
      if (L.text) { try { await Promise.race([FONTS.ensure(L.text.font), new Promise((r) => setTimeout(r, 4000))]); } catch (e) { /* ignore */ } renderTextLayer(L, true); }
      if (l.id) idMap.set(l.id, L.id);
      L._oldParent = l.parent || null; out.push(L);
    }
    out.forEach((L) => { L.parent = L._oldParent ? idMap.get(L._oldParent) || null : null; delete L._oldParent; });
    return out;
  }
  async function buildDocFromLayers(meta, layerList, slideSpecs) {
    createDoc({ w: meta.w, h: meta.h, bg: 'transparent', kind: meta.kind, name: meta.name, noDefaultLayer: true });
    const d = S.doc; d.filePath = typeof meta.filePath === 'string' ? meta.filePath : '';
    if (meta.anim && typeof meta.anim === 'object') Object.assign(S.anim, meta.anim);
    if (slideSpecs && slideSpecs.length) {
      d.slides = [];
      for (const sp of slideSpecs) {
        const ls = await buildLayersFrom(sp.layers || []);
        if (!ls.length) ls.push(makeLayer('Layer 1', d.w, d.h));
        d.slides.push(makeSlide(ls, sp));
      }
      d.slideIdx = -1; switchSlideRaw(clamp(meta.slideIdx || 0, 0, d.slides.length - 1));
    } else {
      d.layers = await buildLayersFrom(layerList);
      if (!d.layers.length) d.layers.push(makeLayer('Layer 1', d.w, d.h));
      d.active = clamp(meta.active || 0, 0, d.layers.length - 1);
      d.slides = null; ensureSlides();
    }
    d.layerCounter = Math.max(...d.slides.map((sl) => sl.layers.length)); d.folderCounter = d.slides.reduce((n, sl) => n + sl.layers.filter((L) => L.isGroup).length, 0);
    S.iconOverlay = d.kind === 'icon'; S.autosaveDirty = false; S.dirty = false;
    refreshAll(); renderSlides(); if (d.slides.length > 1) toggleSlides(true);
  }
  // ---- Opening projects like PowerPoint: Recent / Favorites list, Open dialog, double-click in Explorer ----
  const FILES = { tab: 'recent', q: '', items: [], menu: null };
  let opening = false;
  const fileStem = (p) => String(p || '').split(/[\\/]/).pop().replace(/\.ctspaint$/i, '');
  const folderOf = (p) => String(p || '').replace(/[\\/][^\\/]*$/, '');
  const nativeApi = () => (window.pywebview && window.pywebview.api ? window.pywebview.api : null);
  // a small picture of the open slide for the Recent list
  function projectThumb() {
    try {
      const d = S.doc, k = Math.min(1, 200 / Math.max(d.w, d.h)), c = flatten(k, d.kind === 'decal' ? null : '#ffffff');
      return d.kind === 'decal' ? c.toDataURL('image/png') : c.toDataURL('image/jpeg', 0.82);
    } catch (e) { return ''; }
  }
  async function openProjectText(text, path) {
    let obj;
    try { obj = JSON.parse(text); } catch (e) { throw new Error('This file is damaged or is not a Paint Studio project'); }
    if (!obj || obj.app !== 'cts-paint' || !Array.isArray(obj.layers)) throw new Error('This is not a Paint Studio project');
    const fromPng = (l) => ({ ...l, load: l.png ? () => loadImageFromSrc(l.png) : null, loadMask: l.maskPng ? () => loadImageFromSrc(l.maskPng) : null });
    if (PL.on) await closePlayer();
    await buildDocFromLayers(obj, obj.layers.map(fromPng), Array.isArray(obj.slides) ? obj.slides.map((sl) => ({ ...sl, layers: (sl.layers || []).map(fromPng) })) : null);
    if (path) { S.doc.filePath = path; const nm = fileStem(path); if (nm) { S.doc.name = nm; E.title.value = nm; } }
    updateSaveUI();
  }
  async function openProjectFile(file) {
    if (!(await confirmReplace(file.name.replace(/\.ctspaint$/i, '')))) return;
    try { await openProjectText(await file.text(), ''); toast('Project opened'); } catch (e) { toast(e.message || 'Could not open that project'); }
  }
  // reads a project from disk in pieces (big projects can be tens of MB)
  async function readProjectFromDisk(api, path) {
    const info = await api.file_info(path);
    if (!info || info.error) throw new Error(info && info.error === 'missing' ? 'missing' : (info && info.error) || 'Could not open that file');
    const size = info.size || 0, CH = 4 * 1024 * 1024, parts = []; let off = 0;
    for (;;) {
      const r = await api.read_file_chunk(info.path, off, CH);
      if (!r || r.error) throw new Error(r && r.error === 'missing' ? 'missing' : 'Could not read that file');
      if (!r.n) break;
      parts.push(base64ToBytes(r.data)); off += r.n;
      if (size > CH * 2) toast(`Opening ${info.name}… ${Math.min(99, Math.round((off / size) * 100))}%`);
      if (r.n < CH) break;
    }
    const all = new Uint8Array(off); let p = 0; for (const b of parts) { all.set(b, p); p += b.length; }
    return { text: new TextDecoder('utf-8').decode(all), path: info.path };
  }
  async function openProjectPath(path) {
    const api = nativeApi(); if (opening || !api || typeof api.read_file_chunk !== 'function') return;
    if (S.doc && S.doc.filePath && S.doc.filePath.toLowerCase() === String(path).toLowerCase() && !E.editor.hidden) { toast(`“${S.doc.name}” is already open`); return; }
    if (!(await confirmReplace(fileStem(path)))) return;
    opening = true; toast(`Opening ${fileStem(path)}…`);
    try {
      const f = await readProjectFromDisk(api, path);
      await openProjectText(f.text, f.path);
      if (api.recent_opened) api.recent_opened(f.path, projectThumb());
      toast(`Opened ${S.doc.name}`);
    } catch (e) {
      if (e.message === 'missing') { toast(`Can't find “${fileStem(path)}” — it may have been moved, renamed or deleted`); loadFiles(); }
      else toast(e.message || 'Could not open that project');
    }
    opening = false;
  }
  async function openProjectDialog() {
    const api = nativeApi();
    if (!api || typeof api.open_project_dialog !== 'function') { $('psFileProject').click(); return; }
    const start = S.doc && S.doc.filePath ? folderOf(S.doc.filePath) : (FILES.items.find((it) => it.exists) || {}).folder || '';
    const r = await api.open_project_dialog(start);
    if (!r || r.cancelled) return;
    if (r.error) { toast(r.error === 'missing' ? 'That file is missing' : 'Could not open: ' + r.error); return; }
    openProjectPath(r.path);
  }
  // asks before an open drawing with unsaved changes is replaced (resolves true = go ahead)
  function confirmReplace(name) {
    if (!S.doc || !S.dirty || E.editor.hidden) return Promise.resolve(true);
    finishInteractions('tool');
    return new Promise((res) => {
      openModal(h('h3', null, `Open “${name}”?`),
        h('div', { class: 'ps-note', style: 'font-size:13px;' }, `“${S.doc.name}” has changes that aren't saved to a file yet. A backup is kept as "Continue your last drawing" until you start a new canvas.`),
        h('div', { class: 'ps-modal-actions' },
          h('button', { type: 'button', class: 'ps-btn', onclick: () => { closeModal(); res(false); } }, 'Cancel'),
          h('button', { type: 'button', class: 'ps-btn', onclick: async () => { closeModal(); res(await saveProject()); } }, icon('fa-floppy-disk'), ' Save first'),
          h('button', { type: 'button', class: 'ps-btn ps-primary', onclick: async () => { closeModal(); await autosave(true); res(true); } }, "Don't save")));
    });
  }
  // Save (Ctrl+S): straight back into the project's file, like PowerPoint. The first time it asks where.
  function quickSave() {
    if (!S.doc) return;
    const api = nativeApi();
    if (S.doc.filePath && api && typeof api.save_project === 'function') saveProject(); else openExportModal('project');
  }
  function updateSaveUI() {
    const b = $('psSaveBtn'); if (!b || !S.doc) return;
    b.setAttribute('data-tip', S.doc.filePath
      ? `Save|Saves into ${fileStem(S.doc.filePath)}.ctspaint (Ctrl+S). Ctrl+Shift+S = Save as a new file or a PNG / JPG picture`
      : 'Save project|Asks where to save your editable project (.ctspaint, keeps layers & slides) — or pick PNG / JPG (Ctrl+S)');
  }
  function fmtWhen(ms) {
    if (!ms) return '';
    const now = new Date(), dt = new Date(ms), diff = now - dt;
    if (diff < 60000) return 'Just now';
    if (diff < 3600000) return Math.round(diff / 60000) + 'm ago';
    if (diff < 86400000 && dt.toDateString() === now.toDateString()) return Math.floor(diff / 3600000) + 'h ago';
    const y = new Date(now); y.setDate(now.getDate() - 1);
    if (dt.toDateString() === y.toDateString()) return 'Yesterday';
    const o = { day: 'numeric', month: 'long' }; if (dt.getFullYear() !== now.getFullYear()) o.year = 'numeric';
    return dt.toLocaleDateString(undefined, o);
  }
  async function loadFiles() {
    if (!E.files) return;
    const api = await bridge();
    if (!api || typeof api.recent_list !== 'function') { E.files.hidden = true; return; }
    E.files.hidden = false;
    try { const r = await api.recent_list(); FILES.items = (r && r.items) || []; } catch (e) { FILES.items = []; }
    renderFiles();
  }
  function renderFiles() {
    if (!E.fileList) return;
    closeFileMenu();
    E.files.querySelectorAll('[data-ps-ftab]').forEach((b) => b.classList.toggle('ps-on', b.dataset.psFtab === FILES.tab));
    const q = FILES.q.trim().toLowerCase();
    let items = FILES.items.filter((it) => FILES.tab !== 'fav' || it.favorite);
    if (q) items = items.filter((it) => (it.name + ' ' + it.where).toLowerCase().includes(q));
    E.fileList.innerHTML = '';
    if (!items.length) {
      const msg = q ? `No projects match “${FILES.q.trim()}”` : FILES.tab === 'fav' ? 'No favorites yet. Click the star next to a project to keep it here.' : 'Projects you save or open show up here, so you can open them again with one click.';
      E.fileList.appendChild(h('div', { class: 'ps-file-empty' }, icon(q ? 'fa-magnifying-glass' : FILES.tab === 'fav' ? 'fa-regular fa-star' : 'fa-clock-rotate-left'), h('span', null, msg)));
      return;
    }
    for (const it of items) E.fileList.appendChild(fileRow(it));
  }
  function fileRow(it) {
    const star = h('button', { type: 'button', class: 'ps-file-act' + (it.favorite ? ' ps-on' : ''), 'data-tip': it.favorite ? 'Remove from Favorites' : 'Add to Favorites' }, icon(it.favorite ? 'fa-star' : 'fa-regular fa-star'));
    const more = h('button', { type: 'button', class: 'ps-file-act', 'data-tip': 'More options' }, icon('fa-ellipsis'));
    const row = h('div', { class: 'ps-file-row' + (it.exists ? '' : ' ps-missing'), role: 'button', tabindex: '0', 'data-tip': it.name + '|' + it.path },
      h('div', { class: 'ps-file-thumb' }, it.thumb ? h('img', { src: it.thumb, alt: '' }) : icon(it.exists ? 'fa-file-image' : 'fa-file-circle-question')),
      h('div', { class: 'ps-file-main' }, h('div', { class: 'ps-file-name' }, it.name), h('div', { class: 'ps-file-where' }, it.exists ? it.where : "Can't find this file — it was moved, renamed or deleted")),
      h('div', { class: 'ps-file-date' }, fmtWhen(it.exists ? it.modified : it.opened)),
      h('div', { class: 'ps-file-acts' }, star, more));
    row.addEventListener('click', () => (it.exists ? openProjectPath(it.path) : missingFile(it)));
    row.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); row.click(); } });
    row.addEventListener('contextmenu', (e) => { e.preventDefault(); openFileMenu(it, e.clientX, e.clientY); });
    star.addEventListener('click', (e) => { e.stopPropagation(); setFavorite(it, !it.favorite); });
    more.addEventListener('click', (e) => { e.stopPropagation(); const r = more.getBoundingClientRect(); openFileMenu(it, r.right, r.bottom + 4); });
    return row;
  }
  function setFavorite(it, on) {
    it.favorite = on; renderFiles();
    const api = nativeApi(); if (api && api.recent_set_favorite) api.recent_set_favorite(it.path, on);
    toast(on ? `${it.name} added to Favorites` : `${it.name} removed from Favorites`);
  }
  function removeFromList(it) {
    FILES.items = FILES.items.filter((x) => x !== it); renderFiles();
    const api = nativeApi(); if (api && api.recent_remove) api.recent_remove(it.path);
    toast(`${it.name} removed from the list (the file itself is not deleted)`);
  }
  async function showInFolder(it) {
    const api = nativeApi(); if (!api || !api.show_in_folder) return;
    const r = await api.show_in_folder(it.path); if (r && r.error) toast(r.error);
  }
  function missingFile(it) {
    openModal(h('h3', null, `Can't find “${it.name}”`),
      h('div', { class: 'ps-note', style: 'font-size:13px;' }, `It may have been moved, renamed or deleted. It was in: ${it.folder}`),
      h('div', { class: 'ps-modal-actions' },
        h('button', { type: 'button', class: 'ps-btn', onclick: () => { closeModal(); removeFromList(it); } }, icon('fa-xmark'), ' Remove from list'),
        h('button', { type: 'button', class: 'ps-btn', onclick: () => { closeModal(); openProjectDialog(); } }, icon('fa-folder-open'), ' Browse…'),
        h('button', { type: 'button', class: 'ps-btn ps-primary', onclick: closeModal }, 'OK')));
  }
  function closeFileMenu() { if (FILES.menu) { FILES.menu.remove(); FILES.menu = null; } }
  function openFileMenu(it, cx, cy) {
    closeFileMenu();
    const item = (ic, label, fn, off) => { const b = h('button', { type: 'button', class: 'ps-menu-item' }, icon(ic), ' ' + label); if (off) b.disabled = true; b.addEventListener('click', () => { closeFileMenu(); fn(); }); return b; };
    const m = h('div', { class: 'ps-more-menu ps-file-menu' },
      item('fa-folder-open', 'Open', () => openProjectPath(it.path), !it.exists),
      item('fa-arrow-up-right-from-square', 'Show in folder', () => showInFolder(it)),
      item(it.favorite ? 'fa-regular fa-star' : 'fa-star', it.favorite ? 'Remove from Favorites' : 'Add to Favorites', () => setFavorite(it, !it.favorite)),
      item('fa-xmark', 'Remove from list', () => removeFromList(it)));
    E.panel.appendChild(m); FILES.menu = m;
    const pr = E.panel.getBoundingClientRect();
    m.style.left = clamp(cx - pr.left - m.offsetWidth, 6, pr.width - m.offsetWidth - 6) + 'px';
    m.style.top = clamp(cy - pr.top, 6, pr.height - m.offsetHeight - 6) + 'px';
  }
  function bindFiles() {
    E.files = $('psFiles'); E.fileList = $('psFileList'); E.startToast = $('psStartToast');
    if (!E.files) return;
    const search = $('psFileSearch');
    search.addEventListener('input', () => { FILES.q = search.value; renderFiles(); });
    search.addEventListener('keydown', (e) => { if (e.key === 'Escape') { search.value = ''; FILES.q = ''; renderFiles(); } });
    E.files.querySelectorAll('[data-ps-ftab]').forEach((b) => b.addEventListener('click', () => { FILES.tab = b.dataset.psFtab; renderFiles(); }));
    $('psBrowseBtn').addEventListener('click', openProjectDialog);
    document.addEventListener('pointerdown', (e) => { if (FILES.menu && !FILES.menu.contains(e.target)) closeFileMenu(); }, true);
    E.start.addEventListener('scroll', closeFileMenu);
    // projects double-clicked in Explorer: at start-up, and while Paint Studio is already open
    bridge().then((api) => {
      if (!api || typeof api.take_open_requests !== 'function') return;
      const tick = async () => {
        try { if (!opening) { const r = await api.take_open_requests(); const ps = (r && r.paths) || []; if (ps.length) await openProjectPath(ps[ps.length - 1]); } } catch (e) { /* ignore */ }
        setTimeout(tick, 1000);
      };
      tick();
    });
  }
  function flatten(scale, bg) {
    const d = S.doc, w = Math.max(1, Math.round(d.w * scale)), hh = Math.max(1, Math.round(d.h * scale));
    const full = mkCanvas(d.w, d.h), fg = full.getContext('2d');
    drawStack(fg, { skipRef: true });
    if (scale === 1 && !bg) return full;
    const c = mkCanvas(w, hh), g = c.getContext('2d');
    if (bg) { g.fillStyle = bg; g.fillRect(0, 0, w, hh); }
    g.imageSmoothingQuality = 'high'; g.drawImage(full, 0, 0, w, hh);
    return c;
  }
  // File-name safe: no Windows-forbidden characters, no extension the user typed (".png", ".ctspaint"…), no trailing dots
  function safeName(s) {
    let n = String(s || '').replace(/[\\/:*?"<>|]+/g, '').trim();
    n = n.replace(/\.(png|jpe?g|webp|bmp|gif|ctspaint)$/i, '').replace(/[.\s]+$/, '');
    return (n || 'drawing').slice(0, 80);
  }
  async function saveToDisk(data, filename, isBase64) {
    const api = window.pywebview && window.pywebview.api;
    if (api && typeof api.save_file === 'function') {
      try {
        const res = await api.save_file(data, filename, isBase64);
        if (res && res.saved) { toast('Saved: ' + (res.filename || res.path)); return true; }
        if (res && res.error) toast('Could not save: ' + res.error);
        return false;
      } catch (e) { toast('Could not save: ' + e); return false; }
    }
    const a = document.createElement('a');
    let url = data;
    if (!isBase64) url = URL.createObjectURL(new Blob([data], { type: 'application/json' }));
    a.href = url; a.download = filename; document.body.appendChild(a); a.click(); a.remove();
    if (!isBase64) setTimeout(() => URL.revokeObjectURL(url), 4000);
    toast('Downloaded ' + filename); return true;
  }
  // Saves the editable project. saveAs = always ask where (Save as); otherwise it goes straight into the open file.
  async function saveProject(name, saveAs) {
    if (!S.doc) return false;
    finishInteractions('tool');
    const d = S.doc;
    if (name) { d.name = safeName(name); E.title.value = d.name; }
    toast('Saving project…');
    try {
      const json = await serializeProject(), api = nativeApi();
      if (api && typeof api.save_project === 'function') {
        const res = await api.save_project(json, safeName(d.name) + '.ctspaint', d.filePath || '', projectThumb(), !!saveAs || !d.filePath);
        if (res && res.saved) {
          d.filePath = res.path; if (res.name) { d.name = res.name; E.title.value = d.name; }
          S.dirty = false; autosave(true); updateSaveUI(); toast('Saved: ' + (res.filename || res.path)); return true;
        }
        toast(res && res.error ? 'Could not save: ' + res.error : 'Not saved');
        return false;
      }
      if (await saveToDisk(json, safeName(d.name) + '.ctspaint', false)) { S.dirty = false; autosave(true); return true; }
    } catch (e) { toast('Could not save project: ' + e.message); }
    return false;
  }
  // One window for Save and Export, so the file type is always chosen on purpose.
  function openExportModal(startFmt) {
    if (!S.doc) return;
    finishInteractions('tool');
    const d = S.doc;
    const nameIn = h('input', { type: 'text', value: safeName(d.name), style: 'width:100%;' });
    const fmt = h('select', { style: 'width:100%;' },
      h('option', { value: 'png' }, 'PNG picture — best quality, keeps transparency'),
      h('option', { value: 'jpg' }, 'JPG picture — smaller file, no transparency'),
      h('option', { value: 'project' }, 'Paint Studio project (.ctspaint) — keeps layers so you can edit later'));
    fmt.value = startFmt === 'project' ? 'project' : 'png';
    const size = h('select', { style: 'width:100%;' }, ...[1, 0.5, 0.25].map((k) => h('option', { value: k }, `${Math.round(k * 100)}%  (${Math.round(d.w * k)} × ${Math.round(d.h * k)})`)));
    const sizeField = h('label', { class: 'ps-field' }, 'Size', size);
    const tip = d.kind === 'decal' ? 'Tip: PNG keeps the see-through parts of your decal.' : d.kind === 'icon' ? 'Roblox game icons are 512 × 512.' : d.kind === 'thumbnail' ? 'Roblox thumbnails look best at 1920 × 1080.' : 'Hidden layers and Reference layers are not exported.';
    const note = h('div', { class: 'ps-note' });
    const okBtn = h('button', { type: 'button', class: 'ps-btn ps-primary' });
    const sync = () => {
      const proj = fmt.value === 'project';
      sizeField.hidden = proj;
      note.textContent = proj ? 'A project is not a picture — you can only open it in Paint Studio. Pick PNG or JPG to upload or share your art.' : tip;
      okBtn.innerHTML = ''; okBtn.append(icon(proj ? 'fa-floppy-disk' : 'fa-file-export'), proj ? ' Save project' : ' Export picture');
    };
    fmt.addEventListener('change', sync); sync();
    okBtn.addEventListener('click', async () => {
      const name = safeName(nameIn.value || d.name);
      d.name = name; E.title.value = name; markDirty();
      closeModal();
      if (fmt.value === 'project') { await saveProject(name, true); return; }
      const isJpg = fmt.value === 'jpg', c = flatten(parseFloat(size.value), isJpg ? '#ffffff' : null);
      await saveToDisk(c.toDataURL(isJpg ? 'image/jpeg' : 'image/png', 0.92), name + (isJpg ? '.jpg' : '.png'), true);
    });
    nameIn.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); okBtn.click(); } });
    openModal(h('h3', null, 'Save or export'),
      h('label', { class: 'ps-field' }, 'File name', nameIn), h('label', { class: 'ps-field' }, 'Save as', fmt), sizeField, note,
      h('div', { class: 'ps-modal-actions' }, h('button', { type: 'button', class: 'ps-btn', onclick: closeModal }, 'Cancel'), okBtn));
    setTimeout(() => nameIn.select(), 0);
  }
  // ---- autosave to IndexedDB (only changed layers are re-encoded) ----
  let idbP = null;
  function idb() {
    if (idbP) return idbP;
    idbP = new Promise((res, rej) => {
      try { const rq = indexedDB.open('cts-paint', 1); rq.onupgradeneeded = () => rq.result.createObjectStore('kv'); rq.onsuccess = () => res(rq.result); rq.onerror = () => rej(rq.error); }
      catch (e) { rej(e); }
    });
    idbP.catch(() => { idbP = null; });
    return idbP;
  }
  async function idbSet(k, v) { const db = await idb(); return new Promise((res, rej) => { const tx = db.transaction('kv', 'readwrite'); tx.objectStore('kv').put(v, k); tx.oncomplete = () => res(); tx.onerror = () => rej(tx.error); }); }
  async function idbGet(k) { const db = await idb(); return new Promise((res, rej) => { const tx = db.transaction('kv', 'readonly'); const rq = tx.objectStore('kv').get(k); rq.onsuccess = () => res(rq.result); rq.onerror = () => rej(rq.error); }); }
  let autosaveBusy = false, autosaveTimer = 0;
  async function autosave(force) {
    if (!S.doc || autosaveBusy || (!S.autosaveDirty && !force)) return;
    autosaveBusy = true; S.autosaveDirty = false;
    try {
      const d = S.doc; syncSlide();
      const slides = [];
      for (const sl of d.slides) slides.push({ ...slideMeta(sl), layers: await packLayers(sl.layers, true) });
      const tc = flatten(Math.min(1, 240 / Math.max(d.w, d.h)), d.kind === 'decal' ? null : '#ffffff');
      await idbSet('last', { meta: { name: d.name, filePath: d.filePath || '', kind: d.kind, w: d.w, h: d.h, active: d.active, slideIdx: d.slideIdx, anim: { ...S.anim } }, layers: slides[d.slideIdx].layers, slides, thumb: tc.toDataURL('image/png'), at: Date.now() });
    } catch (e) { console.warn('[Paint] autosave failed', e); S.autosaveDirty = true; }
    autosaveBusy = false;
  }
  function startAutosaveTimer() { stopAutosaveTimer(); autosaveTimer = setInterval(() => { const run = () => autosave(); if (window.requestIdleCallback) requestIdleCallback(run, { timeout: 4000 }); else run(); }, 60000); }
  function stopAutosaveTimer() { if (autosaveTimer) clearInterval(autosaveTimer); autosaveTimer = 0; }
  async function showRecover() {
    E.recoverBox.hidden = true;
    loadFiles();
    try {
      const rec = await idbGet('last');
      if (!rec || !rec.meta || !rec.layers || !rec.layers.length) return;
      E.recoverImg.src = rec.thumb || '';
      const when = new Date(rec.at);
      const ns = rec.slides ? rec.slides.length : 1;
      E.recoverInfo.textContent = `${rec.meta.name} • ${rec.meta.w} × ${rec.meta.h} • ${ns > 1 ? ns + ' slides' : rec.layers.length + ' layer' + (rec.layers.length === 1 ? '' : 's')} • ${when.toLocaleString()}`;
      E.recoverBox.hidden = false;
      E.recoverBtn.onclick = async () => {
        const fromBlob = (l) => ({ ...l, load: l.blob ? () => createImageBitmap(l.blob) : null, loadMask: l.maskBlob ? () => createImageBitmap(l.maskBlob) : null });
        await buildDocFromLayers(rec.meta, rec.layers.map(fromBlob), rec.slides ? rec.slides.map((sl) => ({ ...sl, layers: (sl.layers || []).map(fromBlob) })) : null);
        toast('Welcome back! Your drawing was restored.');
      };
    } catch (e) { /* no recovery available */ }
  }
  let quickSaveTimer = 0;
  function markDirty() {
    S.dirty = true; S.autosaveDirty = true;
    clearTimeout(quickSaveTimer);
    quickSaveTimer = setTimeout(() => { const run = () => autosave(); if (window.requestIdleCallback) requestIdleCallback(run, { timeout: 3000 }); else run(); }, 2500);
  }

  // ------------------------------------------------------------------
  // UI: screens, toolbar, context bar, layers list
  // ------------------------------------------------------------------
  function showEditor() {
    E.start.hidden = true; E.editor.hidden = false;
    if (window.innerWidth < 1000) E.side.classList.add('ps-collapsed');
    startAutosaveTimer(); requestRender();
  }
  function showStart() {
    if (PL.on) { PL.on = false; cancelAnimationFrame(PL.raf); PL.frames = null; E.player.hidden = true; }
    closeEverything(); E.editor.hidden = true; E.start.hidden = false; stopAutosaveTimer();
    S.doc = null; S.sel = null; resetHistory(); freeWork(); showRecover();
  }
  async function goHome() {
    if (!S.doc) { showStart(); return; }
    finishInteractions('tool');
    if (!S.dirty) { await autosave(true); showStart(); return; }
    openModal(h('h3', null, 'Leave this drawing?'),
      h('div', { class: 'ps-note', style: 'font-size:13px;' }, 'It isn\'t saved to a file yet. A backup is kept as "Continue your last drawing" until you start a new canvas.'),
      h('div', { class: 'ps-modal-actions' },
        h('button', { type: 'button', class: 'ps-btn', onclick: closeModal }, 'Stay'),
        h('button', { type: 'button', class: 'ps-btn', onclick: async () => { closeModal(); await saveProject(); showStart(); } }, icon('fa-floppy-disk'), ' Save first'),
        h('button', { type: 'button', class: 'ps-btn ps-primary', onclick: async () => { closeModal(); await autosave(true); showStart(); } }, 'Leave')));
  }
  function refreshAll() { renderLayerList(); syncLayerProps(); buildContext(); updateTopbar(); updateUndoUI(); setColor(S.color, true); invalidate(); updateCursor(); renderSlides(); }
  function updateTopbar() {
    if (!S.doc) return;
    E.title.value = S.doc.name;
    updateSizeBtn();
    E.iconBtn.classList.toggle('ps-on', S.iconOverlay);
    E.tileBtn.classList.toggle('ps-on', S.tilePreview);
    updateSaveUI();
    updateHint();
    syncGuidesUI();
  }
  function updateSizeBtn() { if (E.sizeBtn && S.doc) E.sizeBtn.lastChild.textContent = ` ${S.doc.w} × ${S.doc.h}`; }
  function syncGuidesUI() {
    if (!E.guidesBtn) return;
    E.guidesBtn.classList.toggle('ps-on', S.smartGuides);
    E.guidesBtn.setAttribute('aria-pressed', S.smartGuides ? 'true' : 'false');
    const st = $('psMenuGuidesState'); if (st) st.textContent = S.smartGuides ? 'On' : 'Off';
  }
  function updateHint() {
    const msgs = [];
    if (S.viewMirror) msgs.push('Mirror view is on (only the view — your drawing is not flipped)');
    { const C = S.doc && curLayer(); if (C && S.doc.editMask && C.mask) msgs.push(`Painting on the mask of “${C.name}” — black hides, white shows`); else if (C && C.isGroup) msgs.push(`Folder “${C.name}” is picked — pick a layer inside it to draw, or use Move to move the whole folder`); }
    if (rulerShown()) msgs.push('Ruler is on — your lines follow it');
    if (S.symmetry !== 'off' && ['brush', 'eraser', 'line', 'curve'].includes(S.tool)) msgs.push(S.symmetry === 'radial' ? `Kaleidoscope is on (${S.symCount} copies)` : 'Symmetry is on');
    E.hint.textContent = msgs.join(' • '); E.hint.hidden = !msgs.length;
  }
  function updateUndoUI() { if (!E.undoBtn) return; E.undoBtn.disabled = !H.undo.length; E.redoBtn.disabled = !H.redo.length; }
  const MORE_TOOLS = ['curve', 'clone', 'dodge', 'smudge', 'blur', 'liquify', 'hand'];
  const KEEP_SEL_TOOLS = ['select', 'move', 'hand', 'crop'];
  function setTool(t) {
    if (!inited) return;
    if (t !== S.tool) { finishInteractions('tool'); if (CR) { CR = null; } S.guides = []; }
    // Leaving Select & Move for any other tool drops the selection (Hand only pans the view, Crop can crop to it)
    if (S.sel && !KEEP_SEL_TOOLS.includes(t)) clearSelection();
    S.tool = t;
    E.panel.querySelectorAll('.ps-tool[data-ps-tool]').forEach((b) => b.classList.toggle('ps-on', b.dataset.psTool === t));
    E.panel.querySelectorAll('.ps-menu-item[data-ps-tool]').forEach((b) => b.classList.toggle('ps-on', b.dataset.psTool === t));
    E.moreBtn.classList.toggle('ps-on', MORE_TOOLS.includes(t));
    E.moreMenu.hidden = true; closeShapeMenu();
    buildContext(); updateCursor(); updateHint(); requestRender();
  }
  function setFillMode(m) {
    S.fill.mode = m;
    if (S.tool !== 'fill') setTool('fill'); else buildContext();
    syncFillButton();
  }
  // the Fill button shows which mode it is in (pour vs. erase color)
  function syncFillButton() {
    const b = E.toolbar && E.toolbar.querySelector('[data-ps-tool="fill"]'); if (!b) return;
    const er = S.fill.mode === 'erase';
    b.innerHTML = ''; b.append(icon(er ? 'fa-eraser' : 'fa-fill-drip'), er ? 'Erase color' : 'Fill');
    b.classList.toggle('ps-fill-erase', er);
  }
  function updateCursor() {
    if (!R.view) return;
    let c = 'crosshair';
    const t = S.tool;
    if (DR && DR.kind === 'pan') c = 'grabbing';
    else if (S.spaceDown || t === 'hand') c = 'grab';
    else if (S.altDown && PICK_TOOLS.includes(t)) c = 'copy';
    else if (S.altDown && t === 'clone') c = 'cell';
    else if (R.rulerHover && rulerShown()) c = DR && DR.kind === 'ruler' ? 'grabbing' : 'grab';
    else if (BRUSH_CURSOR_TOOLS.includes(t)) c = toolSize() * S.view.zoom >= 6 ? 'none' : 'crosshair';
    else if (t === 'move') c = R.hoverCursor || 'move';
    else if (t === 'crop') c = R.hoverCursor || 'crosshair';
    else if (t === 'text') c = 'text';
    R.view.style.cursor = c;
  }
  // ---- size readout: shows how big the selected / moving thing is, for every tool ----
  const KIND_LABELS = { sel: 'Selection', selecting: 'Selecting', moving: 'Moving', layer: 'Layer', text: 'Text', shape: 'Shape', crop: 'Crop', line: 'Line' };
  function boxOf(pts) { const xs = pts.map((q) => q.x), ys = pts.map((q) => q.y), x = Math.min(...xs), y = Math.min(...ys); return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y }; }
  function readout() {
    if (!S.doc) return null;
    if (DR) {
      if (DR.kind === 'select') return { kind: 'selecting', ...(DR.mode === 'lasso' ? boxOf(DR.pts) : boxOf([DR.a, DR.b])) };
      if (DR.kind === 'shape' && DR.box) return { kind: 'shape', ...DR.box };
      if ((DR.kind === 'crop' || DR.kind === 'cropmove') && CR) return { kind: 'crop', ...CR };
      if (DR.kind === 'line') return { kind: 'line', ...boxOf([DR.a, DR.b]) };
      if (DR.kind === 'textmove' && DR.L.textBounds) return { kind: 'text', ...DR.L.textBounds };
    }
    if (TR.active) { const bb = trBBox(); if (TR.persp) return { kind: 'moving', x: bb.x, y: bb.y, w: bb.w, h: bb.h, rot: 0 }; return { kind: 'moving', x: bb.x, y: bb.y, w: TR.b.w * Math.abs(TR.sx), h: TR.b.h * Math.abs(TR.sy), rot: Math.round((TR.rot * 180) / Math.PI) }; }
    if (CR && S.tool === 'crop') return { kind: 'crop', ...CR };
    if (S.sel) return { kind: 'sel', ...S.sel.bounds };
    const L = activeLayer();
    if (L && (S.tool === 'move' || S.tool === 'text') && L.text && L.textBounds) return { kind: 'text', ...L.textBounds };
    if (L && S.tool === 'move' && L.visible && !L.isGroup) { const b = cachedBounds(L); if (b) return { kind: 'layer', ...b }; }
    return null;
  }
  const RO = { key: '', kind: '' };
  function updateReadout() {
    if (!E.selBar) return;
    const info = readout();
    if (!info) { if (!E.selBar.hidden) E.selBar.hidden = true; RO.key = ''; return; }
    const w = Math.round(info.w), hh = Math.round(info.h), x = Math.round(info.x), y = Math.round(info.y), rot = info.rot ? ((info.rot % 360) + 360) % 360 : 0;
    const key = [info.kind, w, hh, x, y, rot, !!S.sel].join('|');
    if (key === RO.key) return;
    RO.key = key; E.selBar.hidden = false;
    if (RO.kind !== info.kind) { RO.kind = info.kind; E.selKind.textContent = KIND_LABELS[info.kind]; }
    E.selW.textContent = w + ' px'; E.selH.textContent = hh + ' px'; E.selPos.textContent = `${x}, ${y}`;
    E.selRotWrap.hidden = !rot; E.selRot.textContent = rot + '°';
    E.selActs.hidden = !S.sel;
  }
  // ---- context bar ----
  const sizeToT = (s) => Math.round(Math.sqrt((s - 1) / 299) * 100);
  const tToSize = (t) => Math.max(1, Math.round(1 + 299 * Math.pow(t / 100, 2)));
  function ctxSlider(label, min, max, val, onInput, fmt, tip) {
    fmt = fmt || ((v) => v);
    const out = h('span', { class: 'ps-ctx-val' }, fmt(val));
    const inp = h('input', { type: 'range', min, max, step: 1, class: 'accent-[#8b5cf6]' });
    inp.value = val;
    inp.addEventListener('input', () => { const v = +inp.value; out.textContent = fmt(v); onInput(v); });
    const grp = h('div', { class: 'ps-ctx-group', 'data-tip': tip || null }, h('span', { class: 'ps-ctx-label' }, label), inp, out);
    setTimeout(() => syncSlider(inp), 0);
    return grp;
  }
  function ctxChips(options, cur, onPick) {
    const wrap = h('div', { class: 'ps-ctx-group' });
    for (const o of options) {
      const b = h('button', { type: 'button', class: 'ps-chip' + (o.v === cur ? ' ps-on' : ''), 'data-tip': o.tip || null }, o.icon ? icon(o.icon) : null, o.label);
      b.addEventListener('click', () => { wrap.querySelectorAll('.ps-chip').forEach((x) => x.classList.remove('ps-on')); b.classList.add('ps-on'); onPick(o.v); });
      wrap.appendChild(b);
    }
    return wrap;
  }
  const ctxBtn = (label, ic, onClick, tip, cls) => h('button', { type: 'button', class: 'ps-btn ps-sm ' + (cls || ''), 'data-tip': tip || null, onclick: onClick }, ic ? icon(ic) : null, label ? ' ' + label : null);
  const ctxHint = (text) => h('span', { class: 'ps-ctx-hint' }, text);
  const ctxLabel = (text) => h('span', { class: 'ps-ctx-label' }, text);
  function toggleBtn(label, ic, on, onClick, tip) { const b = ctxBtn(label, ic, () => { onClick(); }, tip); if (on) b.classList.add('ps-on'); return b; }
  function symmetryChips() {
    const grp = h('div', { class: 'ps-ctx-group' }, ctxLabel('Symmetry'), ctxChips([
      { v: 'off', label: 'Off' }, { v: 'x', label: '↔', tip: 'Mirror left / right|Whatever you draw on one side appears on the other' },
      { v: 'y', label: '↕', tip: 'Mirror top / bottom' }, { v: 'both', label: '4-way', tip: 'Mirror in all four corners' },
      { v: 'radial', label: 'Spin', icon: 'fa-snowflake', tip: 'Kaleidoscope (Krita / ibisPaint radial symmetry)|Copies your stroke around the middle of the canvas, like a snowflake or mandala' },
    ], S.symmetry, (v) => { S.symmetry = v; updateHint(); buildContext(); requestRender(); }));
    if (S.symmetry === 'radial') grp.appendChild(ctxSlider('Copies', 2, 16, S.symCount, (v) => { S.symCount = v; requestRender(); }, (v) => v));
    return grp;
  }
  // ---- Brush Studio (like Procreate's Brush Studio / Krita's brush editor) ----
  const BRUSH_BLENDS = [['source-over', 'Normal'], ['multiply', 'Multiply (shade)'], ['screen', 'Screen (light)'], ['overlay', 'Overlay'], ['soft-light', 'Soft light'],
    ['hard-light', 'Hard light'], ['color-dodge', 'Color dodge (glow)'], ['color-burn', 'Color burn'], ['lighter', 'Add (glow)'], ['x-linear-burn', 'Linear burn'],
    ['x-vivid-light', 'Vivid light'], ['darken', 'Darken'], ['lighten', 'Lighten'], ['difference', 'Difference'], ['hue', 'Hue'], ['saturation', 'Saturation'], ['color', 'Color (recolor)'], ['luminosity', 'Luminosity']];
  const BRUSH_FX_DEFAULT = { sizeJit: 0, opJit: 0, scatter: 0, hueJit: 0, wet: 0, spacing: 0, blend: 'source-over', prOpacity: false, quickShape: true };
  const BRUSH_RECIPES = [
    { label: 'Clean', tip: 'Back to a plain brush', v: {} },
    { label: 'Blender', tip: 'Wet blending brush|Picks up the colors under it and blends them together as you paint (like Procreate / Fresco blending brushes)', v: { wet: 90, opJit: 10 } },
    { label: 'Wet paint', tip: 'Wet paint|Your color mixes with the paint already on the layer, like oil or gouache', v: { wet: 55 } },
    { label: 'Foliage', tip: 'Foliage / texture|Jittery, scattered dabs with slightly different colors — great for leaves, grass and dirt', v: { sizeJit: 60, opJit: 40, scatter: 80, hueJit: 12, spacing: 35 } },
    { label: 'Chalk', tip: 'Chalk / dry brush|Uneven, broken strokes', v: { sizeJit: 30, opJit: 70, scatter: 12, spacing: 12 } },
    { label: 'Shading', tip: 'Shading|Soft Multiply brush for shadows that keep the colors underneath', v: { blend: 'multiply', opJit: 15 } },
    { label: 'Glow', tip: 'Glow|Paints light with Add (Linear dodge), for magic and neon', v: { blend: 'lighter' } },
  ];
  function saveBrushFx() { try { localStorage.setItem('ctsPaintBrushFx', JSON.stringify(S.brushFx)); } catch (e) { /* ignore */ } }
  const brushFxOn = () => Object.keys(BRUSH_FX_DEFAULT).some((k) => k !== 'quickShape' && S.brushFx[k] !== BRUSH_FX_DEFAULT[k]);
  function openBrushStudio() {
    const fx = S.brushFx, body = h('div', { class: 'ps-studio' });
    const fill = () => {
      body.innerHTML = '';
      const p = PRESETS[S.brush.preset] || PRESETS.pen;
      if (p.pixel || p.scatter) body.appendChild(h('div', { class: 'ps-note', style: 'color:#fbbf24;' }, `The ${p.label} brush keeps its own fixed look — jitter, scatter, spacing and wet mix work with the other brushes. Blend mode works with every brush.`));
      const recipes = h('div', { class: 'ps-chips' });
      for (const r of BRUSH_RECIPES) recipes.appendChild(h('button', { type: 'button', class: 'ps-chip', 'data-tip': r.tip, onclick: () => { Object.assign(fx, BRUSH_FX_DEFAULT, { quickShape: fx.quickShape }, r.v); saveBrushFx(); fill(); buildContext(); } }, r.label));
      body.appendChild(h('div', { class: 'ps-card-title' }, 'Quick recipes')); body.appendChild(recipes);
      const slider = (key, label, max, tip) => {
        const out = h('span', { class: 'ps-ctx-val' }, String(fx[key]) + (key === 'spacing' && !fx[key] ? ' (auto)' : '%'));
        const inp = h('input', { type: 'range', min: 0, max, value: fx[key], class: 'accent-[#8b5cf6]' });
        inp.addEventListener('input', () => { fx[key] = +inp.value; out.textContent = inp.value + (key === 'spacing' && !fx[key] ? ' (auto)' : '%'); saveBrushFx(); buildContext(); });
        setTimeout(() => syncSlider(inp), 0);
        return h('div', { class: 'ps-row', 'data-tip': tip }, h('label', null, label), inp, out);
      };
      body.appendChild(h('div', { class: 'ps-card-title' }, 'Shape dynamics'));
      body.appendChild(slider('sizeJit', 'Size jitter', 100, 'Size jitter|Every dab gets a random size — natural, uneven strokes'));
      body.appendChild(slider('opJit', 'Opacity jitter', 100, 'Opacity jitter|Every dab gets a random see-through amount — chalky, textured strokes'));
      body.appendChild(slider('scatter', 'Scatter', 100, 'Scatter|Throws the dabs away from the line, for foliage, stars and dirt'));
      body.appendChild(slider('spacing', 'Spacing', 150, 'Spacing|Distance between dabs (in % of the brush size). Big spacing = dotted line. 0 = automatic'));
      body.appendChild(h('div', { class: 'ps-card-title' }, 'Color'));
      body.appendChild(slider('hueJit', 'Color jitter', 100, 'Color jitter|Every dab gets a slightly different color — lively leaves, fur and skies'));
      body.appendChild(slider('wet', 'Wet mix / blend', 100, 'Wet mix|The brush picks up colors already on the layer and mixes them with your color, like real wet paint. 100 = pure blending brush.'));
      const sel = h('select', { style: 'flex:1;min-width:0;' }); for (const [v, t] of BRUSH_BLENDS) sel.appendChild(h('option', { value: v }, t)); sel.value = fx.blend;
      sel.addEventListener('change', () => { fx.blend = sel.value; saveBrushFx(); buildContext(); });
      body.appendChild(h('div', { class: 'ps-row', 'data-tip': 'Brush blend mode|Paint with Multiply for shadows, Screen or Add for light, Overlay for color — right on the layer, like Procreate and ibisPaint' }, h('label', null, 'Blend mode'), sel));
      body.appendChild(h('div', { class: 'ps-card-title' }, 'Pen & helpers'));
      const chk = (key, label, tip) => { const c = h('input', { type: 'checkbox', checked: !!fx[key] }); c.addEventListener('change', () => { fx[key] = c.checked; saveBrushFx(); buildContext(); }); return h('label', { class: 'ps-check', 'data-tip': tip }, c, ' ' + label); };
      body.appendChild(chk('prOpacity', 'Pen pressure changes opacity (not size)', 'Pressure → opacity|Press lightly for see-through color, harder for solid color — like a real pencil (drawing tablets only)'));
      body.appendChild(chk('quickShape', 'QuickShape: hold still at the end of a stroke to snap it into a clean shape', 'QuickShape (Procreate / Fresco)|Draw a line, circle, oval, rectangle, triangle or arc, then hold the mouse still for a moment: it snaps into a perfect shape. Keep holding and move to resize it.'));
    };
    fill();
    openModal(h('h3', null, h('i', { class: 'fa-solid fa-sliders' }), ' Brush Studio'),
      h('div', { class: 'ps-note' }, 'Fine-tune how the Draw brush behaves. Settings are kept for next time.'), body,
      h('div', { class: 'ps-modal-actions' },
        h('button', { type: 'button', class: 'ps-btn', onclick: () => { Object.assign(fx, BRUSH_FX_DEFAULT, { quickShape: fx.quickShape }); saveBrushFx(); fill(); buildContext(); } }, 'Reset'),
        h('button', { type: 'button', class: 'ps-btn ps-primary', onclick: closeModal }, 'Done')));
  }
  function buildContext() {
    if (!E.context) return;
    const c = E.context; c.innerHTML = '';
    const t = S.tool, add = (...els) => els.forEach((el) => el && c.appendChild(el));
    if (t === 'brush' || t === 'line' || t === 'curve') {
      add(ctxChips(Object.entries(PRESETS).map(([k, p]) => ({ v: k, label: p.label, icon: p.icon, tip: p.tip })), S.brush.preset, (v) => { S.brush.preset = v; S.brush.taper = PRESETS[v].taper; buildContext(); }));
      add(ctxSlider('Size', 0, 100, sizeToT(S.brush.size), (v) => { S.brush.size = tToSize(v); updateCursor(); requestRender(); }, () => S.brush.size + 'px', 'Brush size|Keys: [ smaller, ] bigger'));
      add(ctxSlider('Opacity', 1, 100, S.brush.opacity, (v) => { S.brush.opacity = v; }, (v) => v + '%'));
      if (t === 'brush') add(ctxSlider('Smoothing', 0, 100, S.brush.smoothing, (v) => { S.brush.smoothing = v; }, (v) => v, 'Stabilizer|Higher = smoother, steadier lines. Great with a mouse. The line follows your cursor a little behind.'));
      add(toggleBtn('Taper ends', 'fa-signature', S.brush.taper, () => { S.brush.taper = !S.brush.taper; buildContext(); }, 'Taper|Makes the start and end of lines thin, like a real pen'));
      if (t === 'brush') add(toggleBtn('Pen pressure', 'fa-pen-fancy', S.brush.pressure, () => { S.brush.pressure = !S.brush.pressure; buildContext(); }, 'Pen pressure|With a drawing tablet or pen screen: press lightly for thin lines, harder for thick ones (a mouse is not affected)'));
      if (t === 'brush') add(rulerControls());
      if (t === 'brush') add(symmetryChips());
      {
        const bl = S.brushFx.blend !== 'source-over' ? (BRUSH_BLENDS.find((x) => x[0] === S.brushFx.blend) || [0, ''])[1].replace(/ \(.*\)$/, '') : '';
        const sb = ctxBtn('Brush Studio' + (bl ? ' • ' + bl : ''), 'fa-sliders', openBrushStudio, 'Brush Studio|Jitter, scatter, color jitter, wet paint blending, brush blend mode and QuickShape — like Procreate\'s Brush Studio');
        if (brushFxOn()) sb.classList.add('ps-on');
        add(sb);
      }
      if (t === 'line') add(ctxHint('Drag to draw • Shift = snap angle'));
      if (t === 'curve') {
        add(ctxHint(CV.active ? `${CV.pts.length} point(s) • double-click or Enter to finish` : 'Click to place points, the line bends through them'));
        if (CV.active) add(ctxBtn('Finish', 'fa-check', finishCurve, 'Finish curve (Enter)', 'ps-primary'), ctxBtn('Cancel', 'fa-xmark', cancelCurve, 'Cancel (Esc)'));
      }
    } else if (t === 'eraser') {
      add(ctxSlider('Size', 0, 100, sizeToT(S.eraser.size), (v) => { S.eraser.size = tToSize(v); updateCursor(); requestRender(); }, () => S.eraser.size + 'px', 'Eraser size|Keys: [ smaller, ] bigger'));
      add(ctxSlider('Strength', 1, 100, S.eraser.opacity, (v) => { S.eraser.opacity = v; }, (v) => v + '%'));
      add(ctxSlider('Smoothing', 0, 100, S.eraser.smoothing, (v) => { S.eraser.smoothing = v; }));
      add(toggleBtn('Soft edge', 'fa-cloud', S.eraser.soft, () => { S.eraser.soft = !S.eraser.soft; buildContext(); }, 'Soft edge|Fades out gently instead of a hard cut'));
      add(rulerControls());
      add(symmetryChips());
      add(ctxBtn('Erase a color by clicking', 'fa-fill-drip', () => setFillMode('erase'), 'Erase color (Shift+E)|Click a color once and it disappears — no rubbing needed. Like Photoshop\'s Magic Eraser.'));
    } else if (t === 'fill') {
      const er = S.fill.mode === 'erase', o = fillOpts(), lasso = S.fill.how === 'lasso';
      add(ctxChips([{ v: 'fill', label: 'Fill color', icon: 'fa-fill-drip', tip: 'Fill color|Click an area to pour your color into it' },
        { v: 'erase', label: 'Erase color', icon: 'fa-eraser', tip: 'Erase color (Shift+E)|Click a color to remove it from this layer — like erasing, but with one click (Photoshop\'s Magic Eraser). Great for removing a white background.' }],
      S.fill.mode, (v) => { S.fill.mode = v; syncFillButton(); buildContext(); }));
      add(h('div', { class: 'ps-ctx-group', 'data-tip': 'How|Click: fills / erases the area you click.  Lasso: draw around an area with the mouse and it is filled / erased when you let go (like Krita and ibisPaint).' }, ctxLabel('How'),
        ctxChips([{ v: 'click', label: 'Click', icon: 'fa-arrow-pointer' }, { v: 'lasso', label: 'Lasso', icon: 'fa-draw-polygon' }], S.fill.how, (v) => { S.fill.how = v; buildContext(); })));
      if (!lasso) {
        add(ctxSlider('Tolerance', 0, 100, o.tolerance, (v) => { o.tolerance = v; }, (v) => v, er ? 'Tolerance|Higher = also erases colors that are only a bit different (good for soft shadows and JPG noise)' : 'Tolerance|Higher = also fills colors that are only a bit different'));
        add(h('div', { class: 'ps-ctx-group', 'data-tip': er ? 'Where|Touching: only the area you click.  Everywhere: that color disappears from the whole layer, even in spots that don\'t touch.' : 'Where|Touching: only the area you click.  Everywhere: every spot of that color on the whole canvas gets filled.' }, ctxLabel('Where'),
          ctxChips([{ v: true, label: 'Touching', icon: 'fa-link' }, { v: false, label: 'Everywhere', icon: 'fa-globe' }], o.contiguous, (v) => { o.contiguous = v; buildContext(); })));
        if (o.contiguous) add(h('div', { class: 'ps-ctx-group', 'data-tip': er ? 'Close gaps|Stops the erasing from leaking through small holes in your lines' : 'Close gaps|Stops the fill from leaking through small holes in your lines' }, ctxLabel('Close gaps'),
          ctxChips([{ v: 0, label: 'Off' }, { v: 1, label: 'Small' }, { v: 2, label: 'Medium' }, { v: 3, label: 'Large' }], o.gap, (v) => { o.gap = v; })));
        add(ctxSlider('Grow', 0, 10, o.grow, (v) => { o.grow = v; }, (v) => v + 'px', er ? 'Grow|Also erases this many pixels around the area — removes leftover rims' : 'Grow|The color also goes this many pixels under your lines, so no thin white gaps show (ibisPaint\'s Expand)'));
        add(h('div', { class: 'ps-ctx-group', 'data-tip': er ? 'Look at|"This layer": erase the color you see on this layer.  "All layers": use what the whole picture looks like to decide, but only erase from this layer.' : 'Look at|"All layers" lets you keep lines on one layer and fill colors on another' }, ctxLabel('Look at'),
          ctxChips([{ v: 'all', label: 'All layers' }, { v: 'layer', label: 'This layer' }], o.sample, (v) => { o.sample = v; })));
        if (er) add(toggleBtn('Smooth edges', 'fa-feather', o.smooth, () => { o.smooth = !o.smooth; buildContext(); }, 'Smooth edges|Fades out the blended pixels at the border too, so no ugly rim is left (anti-alias)'));
        if (er) add(ctxHint('Click a color to make it disappear'));
      } else add(ctxHint(er ? 'Draw around what you want to erase — it disappears when you let go' : 'Draw around an area — it fills with your color when you let go'));
    } else if (t === 'picker') {
      add(ctxHint('Click anywhere on the canvas to grab that color. Tip: while drawing, hold Alt to pick quickly.'));
    } else if (t === 'select') {
      add(ctxChips([{ v: 'lasso', label: 'Lasso', icon: 'fa-draw-polygon', tip: 'Lasso|Draw freely around what you want' }, { v: 'rect', label: 'Box', icon: 'fa-vector-square' }, { v: 'ellipse', label: 'Circle', icon: 'fa-regular fa-circle' },
        { v: 'wand', label: 'Magic wand', icon: 'fa-wand-magic', tip: 'Magic wand (W)|Click a color to select it and everything touching it that looks the same' }], S.selMode, (v) => { S.selMode = v; buildContext(); }));
      add(h('div', { class: 'ps-ctx-group', 'data-tip': 'Selection mode|New replaces the selection. Add (hold Shift) and Subtract (hold Alt) change the one you have. Intersect (Shift+Alt) keeps only where they overlap.' }, ctxLabel('Mode'),
        ctxChips([{ v: 'new', label: 'New' }, { v: 'add', label: 'Add', icon: 'fa-plus' }, { v: 'sub', label: 'Subtract', icon: 'fa-minus' }, { v: 'inter', label: 'Intersect', icon: 'fa-object-group' }], S.selOp, (v) => { S.selOp = v; })));
      if (S.selMode === 'wand') {
        add(ctxSlider('Tolerance', 0, 100, S.wand.tolerance, (v) => { S.wand.tolerance = v; }, (v) => v, 'Tolerance|Higher = also selects colors that are only a bit different'));
        add(toggleBtn('Touching only', 'fa-link', S.wand.contiguous, () => { S.wand.contiguous = !S.wand.contiguous; buildContext(); }, 'Touching only|On: only selects the area you click. Off: selects that color everywhere on the canvas.'));
        add(h('div', { class: 'ps-ctx-group' }, ctxLabel('Look at'), ctxChips([{ v: 'layer', label: 'This layer' }, { v: 'all', label: 'All layers' }], S.wand.sample, (v) => { S.wand.sample = v; })));
      }
      if (S.sel) add(rotateControls());
      add(ctxBtn('All', 'fa-expand', selectAll, 'Select all (Ctrl+A)'), ctxBtn('Deselect', 'fa-xmark', clearSelection, 'Deselect (Ctrl+D)'), ctxBtn('Invert', 'fa-circle-half-stroke', invertSelection, 'Invert (Ctrl+Shift+I)|Select everything except what is selected now'));
      if (S.sel) {
        add(ctxBtn('Move it', 'fa-up-down-left-right', () => { setTool('move'); beginTransform(); }, 'Move, resize or rotate the selection (or just drag the white dots)'),
          ctxBtn('Perspective', 'fa-cube', () => { setTool('move'); if (beginTransform()) setPerspective(true); }, 'Perspective|Tilt the selection by moving each corner on its own'), ctxBtn('Copy', 'fa-regular fa-copy', () => copySelection(false), 'Copy (Ctrl+C)'), ctxBtn('Cut', 'fa-scissors', () => copySelection(true), 'Cut (Ctrl+X)'), ctxBtn('Delete', 'fa-trash', deleteSelection, 'Delete (Del)', 'ps-danger'));
        add(ctxBtn('Grow / shrink', 'fa-maximize', () => openSelModify('grow'), 'Grow or shrink|Make the selection bigger or smaller by some pixels'),
          ctxBtn('Fill', 'fa-fill-drip', () => fillSelection(S.color), 'Fill with color (Alt+Backspace)|Fills the selection with your current color'),
          ctxBtn('Outline', 'fa-pen', () => openSelModify('stroke'), 'Outline|Draws a line around the selection edge'),
          ctxBtn('Crop', 'fa-crop-simple', cropToSelection, 'Crop to selection|Cuts the canvas down to the selected area'));
      }
      add(ctxBtn('Paste', 'fa-paste', () => pasteInternal(), 'Paste (Ctrl+V)'));
      if (!S.sel) add(ctxHint(S.selMode === 'wand' ? 'Click a color on the canvas' : 'Drag on the canvas to select'));
    } else if (t === 'gradient') {
      add(ctxChips([{ v: 'linear', label: 'Straight', icon: 'fa-arrow-right' }, { v: 'radial', label: 'Round', icon: 'fa-circle-dot' }, { v: 'reflect', label: 'Mirrored', icon: 'fa-arrows-left-right' },
        { v: 'conic', label: 'Spin', icon: 'fa-circle-notch', tip: 'Spin (angle gradient)|Colors turn around the point where you start dragging, like Photoshop\'s Angle gradient' },
        { v: 'diamond', label: 'Diamond', icon: 'fa-diamond', tip: 'Diamond|A diamond-shaped glow from where you start dragging' }], S.gradient.type, (v) => { S.gradient.type = v; }));
      add(h('div', { class: 'ps-ctx-group' }, ctxLabel('Fade to'), ctxChips([{ v: 'color', label: 'End color', tip: 'End color|Goes from your color to the end color (the box next to this)' }, { v: 'transparent', label: 'See-through', tip: 'See-through|Fades your color out to nothing' }], S.gradient.to, (v) => { S.gradient.to = v; buildContext(); })));
      if (S.gradient.to === 'color') {
        const sw = h('button', { type: 'button', class: 'ps-mini-swatch', 'data-tip': 'End color|This is your second color (the small square next to your color). Click to change.', style: `background:${S.color2}` });
        sw.addEventListener('click', () => openPicker(sw, S.color2, (hex) => { setColor2(hex); sw.style.background = hex; }));
        add(sw);
      }
      add(h('div', { class: 'ps-ctx-group' }, ctxLabel('Put it'), ctxChips([{ v: 'behind', label: 'Behind drawing', icon: 'fa-layer-group', tip: 'Behind drawing|Fills only the empty (see-through) parts. Whatever you already drew stays exactly as it is.' }, { v: 'top', label: 'On top', icon: 'fa-fill-drip', tip: 'On top|Covers what is on the layer (use the Opacity slider to see through it)' }], S.gradient.place, (v) => { S.gradient.place = v; })));
      add(ctxSlider('Opacity', 1, 100, S.gradient.opacity, (v) => { S.gradient.opacity = v; }, (v) => v + '%'));
      if (S.gradient.to === 'color') add(ctxBtn('Swap', 'fa-right-left', swapColors, 'Swap (X)|Switch your color and the end color'));
      add(ctxHint('Drag across the canvas • Shift = straight angles'));
    } else if (t === 'crop') {
      add(h('div', { class: 'ps-ctx-group' }, ctxLabel('Shape'), ctxChips([{ v: 'free', label: 'Free' }, { v: '1:1', label: '1:1', tip: 'Square|Game icons are square' }, { v: '16:9', label: '16:9', tip: 'Wide|Thumbnails are 16:9' }, { v: '4:3', label: '4:3' }], S.crop.ratio, (v) => { S.crop.ratio = v; })));
      if (CR) add(ctxBtn('Crop', 'fa-check', applyCrop, 'Crop (Enter)', 'ps-primary'), ctxBtn('Cancel', 'fa-xmark', cancelCrop, 'Cancel (Esc)'));
      if (S.sel) add(ctxBtn('Crop to selection', 'fa-vector-square', cropToSelection));
      add(ctxBtn(null, 'fa-rotate-left', () => rotateDoc(-1), 'Rotate canvas 90° left'), ctxBtn(null, 'fa-rotate-right', () => rotateDoc(1), 'Rotate canvas 90° right'),
        ctxBtn(null, 'fa-left-right', () => flipDoc('x'), 'Flip canvas left ↔ right'), ctxBtn(null, 'fa-up-down', () => flipDoc('y'), 'Flip canvas upside down'));
      add(ctxHint(CR ? 'Drag inside the box to move it • Enter to crop' : 'Drag a box over the part you want to keep'));
    } else if (t === 'clone') {
      add(ctxSlider('Size', 0, 100, sizeToT(S.clone.size), (v) => { S.clone.size = tToSize(v); updateCursor(); requestRender(); }, () => S.clone.size + 'px', 'Brush size|Keys: [ smaller, ] bigger'));
      add(ctxSlider('Opacity', 1, 100, S.clone.opacity, (v) => { S.clone.opacity = v; }, (v) => v + '%'));
      add(toggleBtn('Soft edge', 'fa-cloud', S.clone.soft, () => { S.clone.soft = !S.clone.soft; buildContext(); }));
      add(toggleBtn('Aligned', 'fa-link', S.clone.aligned, () => { S.clone.aligned = !S.clone.aligned; S.clone.off = null; buildContext(); }, 'Aligned|On: the source keeps following your brush between strokes. Off: every stroke starts again from the source spot.'));
      add(h('div', { class: 'ps-ctx-group' }, ctxLabel('Copy from'), ctxChips([{ v: 'layer', label: 'This layer' }, { v: 'all', label: 'All layers' }], S.clone.sample, (v) => { S.clone.sample = v; })));
      add(ctxHint(S.clone.src ? 'Paint to copy • Alt+click to pick a new source spot' : 'Hold Alt and click the spot you want to copy from'));
    } else if (t === 'smudge') {
      add(ctxSlider('Size', 0, 100, sizeToT(S.smudge.size), (v) => { S.smudge.size = tToSize(v); updateCursor(); requestRender(); }, () => S.smudge.size + 'px', 'Brush size|Keys: [ smaller, ] bigger'));
      add(ctxSlider('Strength', 5, 98, S.smudge.strength, (v) => { S.smudge.strength = v; }, (v) => v + '%', 'Strength|Higher = drags the paint further, like a wetter finger'));
      add(ctxHint('Drag over colors to push and blend them together, like a finger in wet paint'));
    } else if (t === 'liquify') {
      add(ctxChips([
        { v: 'push', label: 'Push', icon: 'fa-hand-point-right', tip: 'Push|Drag to push the pixels along, like a finger in clay' },
        { v: 'twirl', label: 'Twirl ↻', icon: 'fa-rotate-right', tip: 'Twirl right|Hold or drag to swirl the pixels clockwise' },
        { v: 'twirlL', label: 'Twirl ↺', icon: 'fa-rotate-left', tip: 'Twirl left|Hold or drag to swirl the pixels counter-clockwise' },
        { v: 'pinch', label: 'Pinch', icon: 'fa-compress', tip: 'Pinch|Hold to shrink what is under the brush (smaller eyes, thinner parts)' },
        { v: 'bloat', label: 'Bloat', icon: 'fa-expand', tip: 'Bloat|Hold to make what is under the brush bigger (big cartoon eyes)' },
        { v: 'restore', label: 'Restore', icon: 'fa-clock-rotate-left', tip: 'Restore|Paint over a liquified part to bring back how it looked before' },
      ], S.liquify.mode, (v) => { S.liquify.mode = v; }));
      add(ctxSlider('Size', 0, 100, Math.round(Math.sqrt((S.liquify.size - 1) / 599) * 100), (v) => { S.liquify.size = Math.max(4, Math.round(1 + 599 * Math.pow(v / 100, 2))); updateCursor(); requestRender(); }, () => S.liquify.size + 'px', 'Brush size|Keys: [ smaller, ] bigger'));
      add(ctxSlider('Strength', 1, 100, S.liquify.strength, (v) => { S.liquify.strength = v; }, (v) => v + '%'));
      add(ctxHint('Works on the current layer (or only inside the selection)'));
    } else if (t === 'blur') {
      add(ctxChips([{ v: 'blur', label: 'Blur', icon: 'fa-droplet', tip: 'Blur|Softens the parts you paint over' }, { v: 'sharpen', label: 'Sharpen', icon: 'fa-diamond', tip: 'Sharpen|Makes the parts you paint over crisper' }], S.blurBrush.mode, (v) => { S.blurBrush.mode = v; }));
      add(ctxSlider('Size', 0, 100, sizeToT(S.blurBrush.size), (v) => { S.blurBrush.size = tToSize(v); updateCursor(); requestRender(); }, () => S.blurBrush.size + 'px', 'Brush size|Keys: [ smaller, ] bigger'));
      add(ctxSlider('Strength', 1, 100, S.blurBrush.strength, (v) => { S.blurBrush.strength = v; }, (v) => v + '%'));
      add(ctxHint('Paint over parts to soften (or sharpen) just those spots'));
    } else if (t === 'dodge') {
      add(ctxChips([{ v: 'lighten', label: 'Lighten', icon: 'fa-sun', tip: 'Lighten (Dodge)|Brightens the parts you paint over' }, { v: 'darken', label: 'Darken', icon: 'fa-moon', tip: 'Darken (Burn)|Deepens shadows where you paint' }], S.dodge.mode, (v) => { S.dodge.mode = v; }));
      add(ctxSlider('Size', 0, 100, sizeToT(S.dodge.size), (v) => { S.dodge.size = tToSize(v); updateCursor(); requestRender(); }, () => S.dodge.size + 'px', 'Brush size|Keys: [ smaller, ] bigger'));
      add(ctxSlider('Strength', 1, 100, S.dodge.strength, (v) => { S.dodge.strength = v; }, (v) => v + '%'));
      add(ctxHint('Paint over parts to light them up or shade them • hold Alt to do the opposite'));
    } else if (t === 'move') {
      const L = activeLayer();
      if (L && L.text) add(ctxHint('Drag the text to move it. Use the Text tool to change it.'));
      else {
        add(ctxHint(!TR.active ? (S.sel ? 'Drag to move the selection' : 'Drag to move everything on this layer')
          : TR.persp ? 'Perspective: drag a corner to tilt it • edge squares move a whole side • drag inside to move'
          : 'Drag inside to move • corners resize (Shift = stretch) • edge dots = only wider / taller • top dot to rotate'));
        if (TR.active) add(toggleBtn('Perspective', 'fa-cube', TR.persp, () => setPerspective(!TR.persp), 'Perspective|Move each corner on its own to tilt the picture, like it is lying on a table or a wall'));
        add(ctxBtn('Flip ↔', 'fa-left-right', () => flipActive('x')), ctxBtn('Flip ↕', 'fa-up-down', () => flipActive('y')));
        if (TR.active && !TR.persp) add(transformSizeInputs(), rotateControls());
        else if (!TR.active) add(rotateControls());
        add(ctxBtn('Copy', 'fa-regular fa-copy', () => copySelection(false), 'Copy (Ctrl+C)|Copies the selection (or everything on this layer)'),
          ctxBtn('Cut', 'fa-scissors', () => copySelection(true), 'Cut (Ctrl+X)'),
          ctxBtn('Paste', 'fa-paste', pasteInternal, 'Paste (Ctrl+V)|Pastes what you copied on a new layer, ready to move'),
          ctxBtn('Duplicate', 'fa-clone', duplicatePiece, 'Duplicate|Makes a copy of the selection (or everything on this layer) on a new layer, ready to move'));
        if (TR.active) add(ctxBtn('Done', 'fa-check', commitTransform, 'Done (Enter)', 'ps-primary'), ctxBtn('Cancel', 'fa-xmark', cancelTransform, 'Cancel (Esc)'));
      }
    } else if (t === 'text') {
      add(ctxHint('Click the canvas to add text, or click existing text to edit or drag it.'));
    } else if (t === 'shape') {
      const sh = S.shape, line = isLineShape(sh.kind), col = getComputedStyle(E.context).color;
      // quick picks (your recent shapes) + the full gallery, like PowerPoint's Shapes button
      const quick = h('div', { class: 'ps-ctx-group' });
      for (const k of S.shapeRecent) {
        if (!SHAPES[k]) continue;
        const qb = h('button', { type: 'button', class: 'ps-chip ps-shape-chip' + (k === sh.kind ? ' ps-on' : ''), 'data-tip': SHAPES[k].label, 'data-k': k });
        qb.addEventListener('click', () => pickShape(k));
        quick.appendChild(qb);
      }
      const allBtn = h('button', { type: 'button', class: 'ps-btn ps-sm ps-shape-all', 'data-tip': 'All shapes|Pick from every shape: lines, arrows, stars, speech bubbles, flowchart and more' },
        shapeIcon(sh.kind, 18, col), h('span', null, SHAPES[sh.kind] ? SHAPES[sh.kind].label : 'Shapes'), icon('fa-caret-down'));
      allBtn.addEventListener('click', (e) => { e.stopPropagation(); if (!E.shapeMenu.hidden) closeShapeMenu(); else openShapeMenu(allBtn); });
      add(allBtn, quick);
      quick.querySelectorAll('.ps-shape-chip').forEach((qb) => qb.replaceChildren(shapeIcon(qb.dataset.k, 18, getComputedStyle(qb).color)));
      if (!line) add(ctxChips([{ v: 'outline', label: 'Outline' }, { v: 'fill', label: 'Filled' }, { v: 'both', label: 'Both' }], sh.style, (v) => { sh.style = v; buildContext(); }));
      if (line || sh.style !== 'fill') add(ctxSlider('Line', 1, 100, sh.width, (v) => { sh.width = v; }, (v) => v + 'px'));
      if (sh.kind === 'polygon' || sh.kind === 'star') add(ctxSlider(sh.kind === 'star' ? 'Points' : 'Sides', 3, 12, sh.sides, (v) => { sh.sides = v; }));
      if (!line && sh.style === 'both') {
        const sw = h('button', { type: 'button', class: 'ps-mini-swatch', 'data-tip': 'Outline color', style: `background:${sh.outlineColor}` });
        sw.addEventListener('click', () => openPicker(sw, sh.outlineColor, (hex) => { sh.outlineColor = hex; sw.style.background = hex; }));
        add(h('div', { class: 'ps-ctx-group' }, ctxLabel('Outline color'), sw));
      }
      add(ctxHint(line ? 'Drag from start to end • Shift = straight angles' : 'Drag to draw • Shift = keep it even • Alt = from the center'));
    } else if (t === 'hand') {
      add(ctxHint('Drag to move around. Tip: hold Space or the middle mouse button with any tool.'));
    }
  }
  // ---- shape gallery ----
  function pickShape(k) {
    S.shape.kind = k;
    S.shapeRecent = [k, ...S.shapeRecent.filter((x) => x !== k)].slice(0, 8);
    try { localStorage.setItem('ctsPaintShapeRecent', JSON.stringify(S.shapeRecent)); } catch (e) { /* ignore */ }
    closeShapeMenu();
    if (S.tool !== 'shape') setTool('shape'); else buildContext();
  }
  function openShapeMenu(anchor) {
    const menu = E.shapeMenu, col = getComputedStyle(menu).color || '#ccc';
    menu.innerHTML = '';
    const section = (title, keys) => {
      const grid = h('div', { class: 'ps-shape-grid' });
      for (const k of keys) {
        const it = h('button', { type: 'button', class: 'ps-shape-item' + (k === S.shape.kind ? ' ps-on' : ''), 'data-tip': SHAPES[k].label, 'aria-label': SHAPES[k].label }, shapeIcon(k, 22, col));
        it.addEventListener('click', () => pickShape(k));
        grid.appendChild(it);
      }
      menu.appendChild(h('div', { class: 'ps-shape-cat' }, title)); menu.appendChild(grid);
    };
    const recent = S.shapeRecent.filter((k) => SHAPES[k]);
    if (recent.length) section('Recently used shapes', recent);
    for (const [cat, title] of SHAPE_CATS) section(title, SHAPE_LIST.filter((x) => x[1] === cat).map((x) => x[0]));
    menu.hidden = false;
    const pr = E.panel.getBoundingClientRect(), ar = anchor.getBoundingClientRect();
    const room = ar.top - pr.top - 14;
    menu.style.maxHeight = Math.max(160, room) + 'px';
    const mw = menu.offsetWidth, mh = menu.offsetHeight;
    menu.style.left = clamp(ar.left - pr.left, 6, Math.max(6, pr.width - mw - 6)) + 'px';
    menu.style.top = Math.max(6, ar.top - pr.top - mh - 8) + 'px';
  }
  function closeShapeMenu() { if (E.shapeMenu && !E.shapeMenu.hidden) { E.shapeMenu.hidden = true; E.shapeMenu.innerHTML = ''; } }
  // ---- layers list ----
  let dragLayerId = null;
  function renderLayerList() {
    if (!S.doc || !E.layerList) return;
    const list = E.layerList; list.innerHTML = '';
    const d = S.doc, ls = d.layers;
    for (let i = ls.length - 1; i >= 0; i--) {
      const L = ls[i];
      if (ancestorHidden(L, 'collapsed')) continue;
      const depth = depthOf(L), on = i === d.active, clipped = isClip(ls, i), dim = ancestorHidden(L);
      const eye = h('button', { type: 'button', class: 'ps-layer-btn' + (L.visible ? '' : ' ps-off'), 'data-tip': L.visible ? (L.isGroup ? 'Hide folder' : 'Hide layer') : (L.isGroup ? 'Show folder' : 'Show layer') }, icon(L.visible ? 'fa-eye' : 'fa-eye-slash'));
      const lock = h('button', { type: 'button', class: 'ps-layer-btn' + (L.locked ? '' : ' ps-off'), 'data-tip': L.locked ? 'Unlock' : 'Lock|Stops you from changing it by accident' }, icon(L.locked ? 'fa-lock' : 'fa-lock-open'));
      let item, nameEl;
      if (L.isGroup) {
        const n = ls.slice(unitLow(i), i).filter((X) => X.parent === L.id).length;
        const tags = [L.blend && L.blend !== 'pass-through' ? 'Blend' : null, L.opacity < 1 ? Math.round(L.opacity * 100) + '%' : null, L.mask ? 'Mask' + (L.maskOn ? '' : ' off') : null, `${n} inside`].filter(Boolean).join(' • ');
        const caret = h('button', { type: 'button', class: 'ps-layer-btn ps-caret', 'data-tip': L.collapsed ? 'Open folder' : 'Close folder' }, icon(L.collapsed ? 'fa-caret-right' : 'fa-caret-down'));
        caret.addEventListener('click', (e) => { e.stopPropagation(); toggleCollapse(L); });
        nameEl = h('div', { class: 'ps-layer-name', title: 'Double-click to rename' }, L.name, h('small', null, tags));
        const kids = [caret, h('span', { class: 'ps-folder-ico' }, icon(L.collapsed ? 'fa-folder' : 'fa-folder-open'))];
        if (L.mask) kids.push(maskThumb(L, i));
        item = h('div', { class: 'ps-layer ps-group' + (on ? ' ps-on' : '') + (dim ? ' ps-dim' : ''), draggable: 'true' }, ...kids, nameEl, eye, lock);
        item.addEventListener('dblclick', (e) => { if (e.target.closest('.ps-layer-name, button, canvas')) return; toggleCollapse(L); });
      } else {
        const thumb = h('canvas', { width: 88, height: 68, class: on && !(d.editMask && L.mask) ? 'ps-target' : '' });
        L.thumbEl = thumb; L.thumbDirty = true;
        thumb.addEventListener('click', (e) => { if (e.ctrlKey || e.metaKey || e.shiftKey) return; e.stopPropagation(); setActiveLayer(ls.indexOf(L), 'layer'); });
        const tags = [clipped ? 'Clipped' : null, L.text ? 'Text' : null, L.reference ? 'Reference' : null, L.alphaLock ? 'Inside lines' : null, L.mask && !L.maskOn ? 'Mask off' : null, L.opacity < 1 ? Math.round(L.opacity * 100) + '%' : null].filter(Boolean).join(' • ');
        nameEl = h('div', { class: 'ps-layer-name', title: 'Double-click to rename' }, L.name, tags ? h('small', null, tags) : null);
        const clipMark = clipped ? h('span', { class: 'ps-clip-mark', 'data-tip': 'Clipped|Only shows where the layer below has color. Untick “Clip to layer below” to undo.' }, icon('fa-arrow-turn-down')) : null;
        item = h('div', { class: 'ps-layer' + (on ? ' ps-on' : '') + (clipped ? ' ps-clipped' : '') + (dim ? ' ps-dim' : ''), draggable: 'true' }, clipMark, thumb, L.mask ? maskThumb(L, i) : null, nameEl, eye, lock);
      }
      if (depth) item.style.marginLeft = (depth * 14 + (clipped ? 16 : 0)) + 'px';
      item.addEventListener('click', (e) => { if (e.ctrlKey || e.metaKey) { selectLayerPixels(L); return; } setActiveLayer(ls.indexOf(L)); });
      eye.addEventListener('click', (e) => { e.stopPropagation(); if (TR.active && (TR.layer === L || TR.layer === L._mp)) commitTransform(); L.visible = !L.visible; markDirty(); refreshLayers(); });
      lock.addEventListener('click', (e) => { e.stopPropagation(); if (TR.active && (TR.layer === L || TR.layer === L._mp)) commitTransform(); L.locked = !L.locked; markDirty(); renderLayerList(); });
      nameEl.addEventListener('dblclick', (e) => {
        e.stopPropagation();
        const inp = h('input', { type: 'text', value: L.name, style: 'width:100%;padding:3px 6px;' });
        nameEl.replaceWith(inp); inp.focus(); inp.select();
        const done = (ok) => { const nv = inp.value.trim(); const old = L.name; if (ok && nv && nv !== old) { L.name = nv; pushHistory({ label: L.isGroup ? 'Rename folder' : 'Rename layer', undo() { L.name = old; }, redo() { L.name = nv; } }); } renderLayerList(); };
        inp.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') done(true); else if (ev.key === 'Escape') done(false); ev.stopPropagation(); });
        inp.addEventListener('blur', () => done(true));
        inp.addEventListener('click', (ev) => ev.stopPropagation());
      });
      // drag & drop: top / bottom edge = above / below, middle of a folder = into it
      const zone = (e) => { const r = item.getBoundingClientRect(), t = (e.clientY - r.top) / r.height; return L.isGroup ? (t < 0.28 ? 'above' : t > 0.72 ? 'below' : 'into') : t < 0.5 ? 'above' : 'below'; };
      item.addEventListener('dragstart', (e) => { dragLayerId = L.id; e.dataTransfer.effectAllowed = 'move'; try { e.dataTransfer.setData('text/plain', L.id); } catch (er) { /* ignore */ } });
      item.addEventListener('dragover', (e) => {
        if (!dragLayerId) return; e.preventDefault();
        const z = zone(e); item.classList.toggle('ps-drop-above', z === 'above'); item.classList.toggle('ps-drop-below', z === 'below'); item.classList.toggle('ps-drop-into', z === 'into');
      });
      item.addEventListener('dragleave', () => item.classList.remove('ps-drop-above', 'ps-drop-below', 'ps-drop-into'));
      item.addEventListener('drop', (e) => {
        e.preventDefault(); e.stopPropagation(); item.classList.remove('ps-drop-above', 'ps-drop-below', 'ps-drop-into');
        const M = layerById(dragLayerId); dragLayerId = null; if (!M || M === L) return;
        moveUnitTo(M, L, zone(e));
      });
      item.addEventListener('dragend', () => { dragLayerId = null; });
      list.appendChild(item);
    }
    scheduleThumbs(true);
  }
  function maskThumb(L, i) {
    const d = S.doc, editing = i === d.active && d.editMask;
    const c = h('canvas', { width: 88, height: 68, class: 'ps-mask-thumb' + (editing ? ' ps-target' : '') + (L.maskOn ? '' : ' ps-mask-off'),
      'data-tip': 'Mask|Click to paint on the mask (black hides, white shows). Shift+click turns it off / on.' });
    L.maskThumbEl = c; L.thumbDirty = true;
    c.addEventListener('click', (e) => { e.stopPropagation(); if (e.shiftKey) { toggleMaskOn(L); return; } setActiveLayer(d.layers.indexOf(L), 'mask'); });
    return c;
  }
  function scheduleThumbs(now) {
    if (now) { if (R.thumbT) clearTimeout(R.thumbT); R.thumbT = 0; updateThumbs(); return; }
    if (R.thumbT) return;
    R.thumbT = setTimeout(() => { R.thumbT = 0; updateThumbs(); }, 300);
  }
  function updateThumbs() {
    if (!S.doc) return;
    const d = S.doc;
    const draw = (c, src, checker) => {
      if (!c || !c.isConnected || !src) return;
      const g = c.getContext('2d'); g.clearRect(0, 0, c.width, c.height);
      const sc = Math.min(c.width / d.w, c.height / d.h), w = d.w * sc, hh = d.h * sc, x = (c.width - w) / 2, y = (c.height - hh) / 2;
      if (checker) { g.fillStyle = checkerPattern(g); g.fillRect(x, y, w, hh); }
      g.imageSmoothingQuality = 'medium'; g.drawImage(src, x, y, w, hh);
    };
    for (const L of d.layers) {
      if (!L.thumbDirty) continue;
      L.thumbDirty = false;
      if (!L.isGroup) draw(L.thumbEl, L.canvas, true);
      if (L.mask) draw(L.maskThumbEl, L.mask, false);
    }
    refreshCurSlideThumb();
  }
  function syncLayerProps() {
    const L = curLayer(); if (!L || !E.layerOpacity) return;
    const d = S.doc, ls = d.layers, i = d.active, G = !!L.isGroup;
    E.layerOpacity.value = Math.round(L.opacity * 100); E.layerOpacityVal.textContent = Math.round(L.opacity * 100) + '%'; syncSlider(E.layerOpacity);
    const pt = E.layerBlend.querySelector('[data-ps-folder-only]'); if (pt) { pt.hidden = !G; pt.disabled = !G; }
    E.layerBlend.value = L.blend || (G ? 'pass-through' : 'source-over');
    E.layerAlphaLock.checked = !!L.alphaLock; E.layerRef.checked = !!L.reference;
    E.layerAlphaLock.disabled = G; E.layerRef.disabled = G;
    E.layerAlphaLock.closest('label').hidden = G; E.layerRef.closest('label').hidden = G;
    if (E.layerClip) { E.layerClip.checked = isClip(ls, i); E.layerClip.disabled = prevSibling(i) < 0; }
    const ps = prevSibling(i);
    E.layerMerge.disabled = !G && (ps < 0 || ls[ps].isGroup);
    E.layerMerge.setAttribute('data-tip', G ? 'Merge folder|Squash everything in this folder into one layer' : 'Merge down|Combine this layer with the one below it');
    E.layerDown.disabled = ps < 0 && !L.parent; E.layerUp.disabled = nextSibling(i) < 0 && !L.parent;
    const unit = ls.slice(unitLow(i), i + 1);
    E.layerDel.disabled = pixelLayers().length - pixelLayers(unit).length < 1;
    E.layerDel.setAttribute('data-tip', G ? 'Delete folder|Deletes the folder and everything in it (Undo brings it back)' : 'Delete layer');
    // folder & mask cards
    $('psFolderCard').hidden = !G;
    $('psMaskNone').hidden = !!L.mask; $('psMaskHas').hidden = !L.mask;
    if (L.mask) {
      $('psMaskEditLayer').classList.toggle('ps-on', !d.editMask); $('psMaskEditMask').classList.toggle('ps-on', !!d.editMask);
      $('psMaskEditLayer').disabled = G; $('psMaskApply').disabled = G; $('psMaskEditLayer').textContent = G ? 'Folder' : 'Layer';
      $('psMaskToggle').querySelector('span').textContent = L.maskOn ? 'Turn off' : 'Turn on';
    }
  }
  // ------------------------------------------------------------------
  // Color UI & picker
  // ------------------------------------------------------------------
  function setColor(hex, silent) {
    hex = normHex(hex) || S.color; S.color = hex;
    if (E.colorBtn) { E.colorBtn.style.background = hex; if (document.activeElement !== E.hexInput) E.hexInput.value = hex.toUpperCase(); }
    if (!silent && S.tool === 'picker') toast('Color picked: ' + hex.toUpperCase());
  }
  // Second color (Photoshop's background color / Krita's second color): X swaps, D = black & white
  function setColor2(hex) {
    hex = normHex(hex) || S.color2; S.color2 = hex;
    if (E.color2Btn) E.color2Btn.style.background = hex;
  }
  function swapColors() {
    const a = S.color; setColor(S.color2, true); setColor2(a);
    if (S.tool === 'gradient') buildContext();
    toast('Colors swapped');
  }
  function resetColors() { setColor('#000000', true); setColor2('#ffffff'); if (S.tool === 'gradient') buildContext(); toast('Colors reset to black & white'); }
  // My colors: a palette you build yourself (saved for next time, like Krita / ibisPaint palettes)
  function saveMyColors() { try { localStorage.setItem('ctsPaintMyColors', JSON.stringify(S.myColors)); } catch (e) { /* ignore */ } }
  function addMyColor(hex) {
    hex = normHex(hex); if (!hex) return;
    if (S.myColors.includes(hex)) { toast('That color is already in My colors'); return; }
    if (S.myColors.length >= 40) { toast('My colors is full (40). Right-click a color to remove it.'); return; }
    S.myColors.push(hex); saveMyColors(); renderMyColors(); toast('Color saved to My colors');
  }
  function renderMyColors() {
    const el = E.myColors; if (!el) return;
    el.innerHTML = '';
    for (const c of S.myColors) {
      const b = h('button', { type: 'button', class: 'ps-sw', style: `background:${c}`, title: c.toUpperCase() + ' — right-click to remove' });
      b.addEventListener('click', () => setColor(c));
      b.addEventListener('contextmenu', (e) => { e.preventDefault(); S.myColors = S.myColors.filter((x) => x !== c); saveMyColors(); renderMyColors(); toast('Removed from My colors'); });
      el.appendChild(b);
    }
    if (!S.myColors.length) el.appendChild(h('span', { class: 'ps-note', style: 'grid-column:1/-1;' }, 'Press “Save color” to keep colors you like'));
  }
  function addRecent(hex) {
    hex = normHex(hex); if (!hex) return;
    S.recent = [hex, ...S.recent.filter((c) => c !== hex)].slice(0, 10);
    try { localStorage.setItem('ctsPaintRecent', JSON.stringify(S.recent)); } catch (e) { /* ignore */ }
    renderRecent();
  }
  function renderSwatches(el, colors, onPick) {
    el.innerHTML = '';
    for (const c of colors) { const b = h('button', { type: 'button', class: 'ps-sw', style: `background:${c}`, title: c.toUpperCase() }); b.addEventListener('click', () => onPick(c)); el.appendChild(b); }
  }
  function renderRecent() {
    if (!E.recent) return;
    renderSwatches(E.recent, S.recent, (c) => setColor(c));
    if (!S.recent.length) E.recent.appendChild(h('span', { class: 'ps-note', style: 'grid-column:1/-1;' }, 'Colors you use show up here'));
  }
  const CP = { h: 0, s: 0, v: 0, cb: null, anchor: null, drag: null };
  function openPicker(anchor, hex, cb) {
    const { r, g, b } = hexToRgb(normHex(hex) || '#000000'); const hsv = rgbToHsv(r, g, b);
    CP.h = hsv.h; CP.s = hsv.s; CP.v = hsv.v; CP.cb = cb; CP.anchor = anchor;
    E.picker.hidden = false; drawPicker();
    const ar = anchor.getBoundingClientRect(), pw = 236, ph = E.picker.offsetHeight || 300;
    let left = ar.left - pw - 10; if (left < 8) left = Math.min(window.innerWidth - pw - 8, ar.right + 10);
    let top = Math.min(window.innerHeight - ph - 8, Math.max(8, ar.top - 20));
    E.picker.style.left = left + 'px'; E.picker.style.top = top + 'px';
  }
  function closePicker() { if (E.picker) { E.picker.hidden = true; CP.cb = null; CP.anchor = null; } }
  function pickerHex() { const { r, g, b } = hsvToRgb(CP.h, CP.s, CP.v); return rgbToHex(r, g, b); }
  function drawPicker() {
    const sv = E.pickSV, g = sv.getContext('2d'), w = sv.width, hh = sv.height;
    const hc = hsvToRgb(CP.h, 1, 1); g.fillStyle = rgbToHex(hc.r, hc.g, hc.b); g.fillRect(0, 0, w, hh);
    let gr = g.createLinearGradient(0, 0, w, 0); gr.addColorStop(0, '#fff'); gr.addColorStop(1, 'rgba(255,255,255,0)'); g.fillStyle = gr; g.fillRect(0, 0, w, hh);
    gr = g.createLinearGradient(0, 0, 0, hh); gr.addColorStop(0, 'rgba(0,0,0,0)'); gr.addColorStop(1, '#000'); g.fillStyle = gr; g.fillRect(0, 0, w, hh);
    const mx = CP.s * w, my = (1 - CP.v) * hh;
    g.beginPath(); g.arc(mx, my, 6, 0, Math.PI * 2); g.strokeStyle = '#fff'; g.lineWidth = 2; g.stroke(); g.beginPath(); g.arc(mx, my, 7.5, 0, Math.PI * 2); g.strokeStyle = 'rgba(0,0,0,.5)'; g.lineWidth = 1; g.stroke();
    const hu = E.pickHue, hg = hu.getContext('2d');
    const hgr = hg.createLinearGradient(0, 0, hu.width, 0);
    for (let i = 0; i <= 6; i++) { const c = hsvToRgb(i * 60, 1, 1); hgr.addColorStop(i / 6, rgbToHex(c.r, c.g, c.b)); }
    hg.fillStyle = hgr; hg.fillRect(0, 0, hu.width, hu.height);
    const hx = (CP.h / 360) * hu.width; hg.fillStyle = '#fff'; hg.fillRect(hx - 2, 0, 4, hu.height); hg.strokeStyle = 'rgba(0,0,0,.5)'; hg.strokeRect(hx - 2.5, 0.5, 5, hu.height - 1);
    const hex = pickerHex(); E.pickPreview.style.background = hex; if (document.activeElement !== E.pickHex) E.pickHex.value = hex.toUpperCase();
    syncPickSliders(); drawHarmony();
  }
  // ---- Exact sliders (H S B + R G B) and color harmony, like Procreate's color panel ----
  const PICK_SL = [['h', 'H', 359], ['s', 'S', 100], ['v', 'B', 100], ['r', 'R', 255], ['g', 'G', 255], ['b', 'B', 255]];
  function buildPickSliders() {
    const box = $('psPickSliders'); if (!box) return;
    E.pickSl = {};
    for (const [k, label, max] of PICK_SL) {
      const inp = h('input', { type: 'range', min: 0, max, step: 1, class: 'ps-psl ps-psl-' + k });
      const num = h('input', { type: 'number', min: 0, max, class: 'ps-psl-num' });
      const set = (v) => {
        v = clamp(Math.round(+v || 0), 0, max);
        if (k === 'h' || k === 's' || k === 'v') { if (k === 'h') CP.h = Math.min(359.9, v); else CP[k] = v / 100; }
        else { const c = hsvToRgb(CP.h, CP.s, CP.v); c[k] = v; const hv = rgbToHsv(c.r, c.g, c.b); if (hv.s > 0 && hv.v > 0) CP.h = hv.h; CP.s = hv.s; CP.v = hv.v; }
        pickerEmit();
      };
      inp.addEventListener('input', () => set(inp.value)); num.addEventListener('change', () => set(num.value));
      E.pickSl[k] = { inp, num };
      box.appendChild(h('div', { class: 'ps-psl-row' }, h('span', { class: 'ps-psl-lab' }, label), inp, num));
    }
  }
  function syncPickSliders() {
    if (!E.pickSl || $('psPickSliders').hidden) return;
    const c = hsvToRgb(CP.h, CP.s, CP.v), vals = { h: Math.round(CP.h), s: Math.round(CP.s * 100), v: Math.round(CP.v * 100), r: c.r, g: c.g, b: c.b };
    for (const [k] of PICK_SL) { const o = E.pickSl[k]; if (document.activeElement !== o.num) o.num.value = vals[k]; o.inp.value = vals[k]; }
    // colored tracks so you can see where each slider goes
    const hx = (r, g, b) => rgbToHex(Math.round(r), Math.round(g), Math.round(b));
    const sv = (s2, v2) => { const q = hsvToRgb(CP.h, s2, v2); return hx(q.r, q.g, q.b); };
    E.pickSl.s.inp.style.setProperty('--psl-bg', `linear-gradient(90deg, ${sv(0, CP.v)}, ${sv(1, CP.v)})`);
    E.pickSl.v.inp.style.setProperty('--psl-bg', `linear-gradient(90deg, #000, ${sv(CP.s, 1)})`);
    E.pickSl.r.inp.style.setProperty('--psl-bg', `linear-gradient(90deg, ${hx(0, c.g, c.b)}, ${hx(255, c.g, c.b)})`);
    E.pickSl.g.inp.style.setProperty('--psl-bg', `linear-gradient(90deg, ${hx(c.r, 0, c.b)}, ${hx(c.r, 255, c.b)})`);
    E.pickSl.b.inp.style.setProperty('--psl-bg', `linear-gradient(90deg, ${hx(c.r, c.g, 0)}, ${hx(c.r, c.g, 255)})`);
  }
  function harmonyColors() {
    const kind = $('psPickHarmonyKind') ? $('psPickHarmonyKind').value : 'comp', H0 = CP.h, s0 = CP.s, v0 = CP.v;
    const at = (dh, s2 = s0, v2 = v0) => { const c = hsvToRgb((H0 + dh + 360) % 360, clamp(s2, 0, 1), clamp(v2, 0, 1)); return rgbToHex(c.r, c.g, c.b); };
    if (kind === 'comp') return [at(0), at(180), at(0, s0 * 0.6, Math.min(1, v0 + 0.25)), at(180, s0 * 0.6, Math.min(1, v0 + 0.25)), at(0, s0, v0 * 0.55), at(180, s0, v0 * 0.55)];
    if (kind === 'split') return [at(0), at(150), at(210), at(0, s0 * 0.5, Math.min(1, v0 + 0.3))];
    if (kind === 'analog') return [at(-60), at(-30), at(0), at(30), at(60)];
    if (kind === 'triad') return [at(0), at(120), at(240), at(0, s0 * 0.5, Math.min(1, v0 + 0.3))];
    if (kind === 'square') return [at(0), at(90), at(180), at(270)];
    return [at(0, s0, v0 * 0.25), at(0, s0, v0 * 0.5), at(0, s0, v0 * 0.75), at(0), at(0, s0 * 0.66, Math.min(1, v0 + 0.15)), at(0, s0 * 0.33, Math.min(1, v0 + 0.3)), at(0, s0 * 0.12, 1)];
  }
  function drawHarmony() {
    const el = $('psPickHarmony'); if (!el || el.parentElement.hidden) return;
    const cols = harmonyColors(); E.harmonyCols = cols;
    renderSwatches(el, cols, (c) => { const { r, g, b } = hexToRgb(c); const hv = rgbToHsv(r, g, b); CP.h = hv.h; CP.s = hv.s; CP.v = hv.v; if (CP.cb) CP.cb(pickerHex()); E.pickPreview.style.background = c; E.pickHex.value = c.toUpperCase(); drawPickerOnly(); });
  }
  // redraw only the square & hue bar (keeps the harmony swatches where they are while you click through them)
  function drawPickerOnly() { const keep = $('psPickHarmony').parentElement.hidden; $('psPickHarmony').parentElement.hidden = true; drawPicker(); $('psPickHarmony').parentElement.hidden = keep; syncPickSliders(); }
  function pickerEmit() { drawPicker(); if (CP.cb) CP.cb(pickerHex()); }
  function bindPickerCanvas(cv, kind) {
    const upd = (e) => {
      const r = cv.getBoundingClientRect(), x = clamp((e.clientX - r.left) / r.width, 0, 1), y = clamp((e.clientY - r.top) / r.height, 0, 1);
      if (kind === 'sv') { CP.s = x; CP.v = 1 - y; } else CP.h = x * 359.9;
      pickerEmit();
    };
    cv.addEventListener('pointerdown', (e) => { cv.setPointerCapture(e.pointerId); CP.drag = kind; upd(e); });
    cv.addEventListener('pointermove', (e) => { if (CP.drag === kind) upd(e); });
    cv.addEventListener('pointerup', () => { CP.drag = null; });
    cv.addEventListener('pointercancel', () => { CP.drag = null; });
  }

  // ------------------------------------------------------------------
  // Slides strip, onion skin & PowerPoint-style transitions
  // ------------------------------------------------------------------
  const layersOf = (sl) => (sl === curSlide() ? S.doc.layers : sl.layers);
  const slideSig = (ls) => ls.map((L) => `${L.id}:${L.version}:${L.visible ? 1 : 0}:${L.opacity}:${L.blend}:${L.parent || ''}:${L.clip ? 1 : 0}:${L.maskOn ? 1 : 0}:${L.reference ? 1 : 0}`).join('|');
  // the whole picture of a slide at full size (in a shared scratch canvas — copy it if you need to keep it)
  function composeSlideFull(sl, skipBg) {
    const g = scratch('slideTmp'), keep = S.doc.layers;
    let ls = layersOf(sl);
    if (skipBg && ls.length > 1 && !ls[0].isGroup && !ls[0].parent) ls = ls.slice(1); // onion skin: leave out the background
    S.doc.layers = ls;
    try { drawStack(g, { skipRef: true }); } finally { S.doc.layers = keep; }
    return W.slideTmp;
  }
  function slideThumb(sl, w, hh) {
    const key = slideSig(layersOf(sl)) + '@' + w + 'x' + hh;
    if (sl._thumb && sl._thumb.key === key) return sl._thumb.c;
    const c = sl._thumb && sl._thumb.c.width === w && sl._thumb.c.height === hh ? sl._thumb.c : mkCanvas(w, hh), g = c.getContext('2d');
    g.clearRect(0, 0, w, hh); g.fillStyle = checkerPattern(g); g.fillRect(0, 0, w, hh);
    g.imageSmoothingQuality = 'medium'; g.drawImage(composeSlideFull(sl), 0, 0, w, hh);
    sl._thumb = { key, c }; return c;
  }
  // tinted ghost of a slide for onion skin (red = before, green = after), kept small for speed
  function onionImage(sl, color) {
    const d = S.doc, A = S.anim, key = slideSig(layersOf(sl)) + color + (A.onionTint ? 't' : '') + (A.onionSkipBg ? 'b' : '') + d.w + 'x' + d.h;
    if (sl._onion && sl._onion.key === key) return sl._onion.c;
    const k = Math.min(1, 1280 / Math.max(d.w, d.h)), w = Math.max(1, Math.round(d.w * k)), hh = Math.max(1, Math.round(d.h * k));
    const c = sl._onion && sl._onion.c.width === w && sl._onion.c.height === hh ? sl._onion.c : mkCanvas(w, hh), g = c.getContext('2d');
    g.globalCompositeOperation = 'source-over'; g.globalAlpha = 1; g.clearRect(0, 0, w, hh);
    g.drawImage(composeSlideFull(sl, A.onionSkipBg), 0, 0, w, hh);
    if (A.onionTint) { g.globalCompositeOperation = 'source-atop'; g.globalAlpha = 0.6; g.fillStyle = color; g.fillRect(0, 0, w, hh); g.globalAlpha = 1; g.globalCompositeOperation = 'source-over'; }
    sl._onion = { key, c }; return c;
  }
  function drawOnion(g, x, y, w, hh) {
    const d = S.doc, A = S.anim, n = d.slides.length;
    for (const [dir, cnt, color] of [[-1, A.before, '#ff3b3b'], [1, A.after, '#16c45b']]) {
      for (let k = cnt; k >= 1; k--) {
        let i = d.slideIdx + dir * k;
        if (A.loop) i = ((i % n) + n) % n; else if (i < 0 || i >= n) continue;
        if (i === d.slideIdx) continue;
        g.globalAlpha = (A.onionOpacity / 100) * (1 - (k - 1) / (cnt + 1));
        g.drawImage(onionImage(d.slides[i], color), x, y, w, hh);
      }
    }
    g.globalAlpha = 1;
  }
  const slidesOpen = () => E.slides && !E.slides.hidden;
  function toggleSlides(on) {
    if (!E.slides) return;
    E.slides.hidden = on == null ? !E.slides.hidden : !on;
    $('psSlidesBtn').classList.toggle('ps-on', !E.slides.hidden);
    if (!E.slides.hidden) renderSlides();
    requestRender();
  }
  const fmtDur = (ms) => (ms < 1000 ? Math.round(ms) + ' ms' : (Math.round(ms / 100) / 10) + ' s');
  function renderSlides() {
    if (!E.slideList || !S.doc || !S.doc.slides) return;
    const d = S.doc; syncSlide();
    $('psSlidesBtn').classList.toggle('ps-on', slidesOpen());
    $('psSlideInfo').textContent = `Slide ${d.slideIdx + 1} of ${d.slides.length}`;
    $('psOnionBtn').classList.toggle('ps-on', !!S.anim.onion);
    const cur = curSlide(); $('psTransBtn').classList.toggle('ps-on', cur.trans.type !== 'none');
    if (!slidesOpen()) return;
    const list = E.slideList; list.innerHTML = '';
    const th = 54, tw = Math.max(40, Math.min(150, Math.round((th * d.w) / d.h)));
    d.slides.forEach((sl, i) => {
      const tdef = TRANSITIONS[sl.trans.type] || TRANSITIONS.none;
      if (i > 0 || sl.trans.type !== 'none') {
        const tb = h('button', { type: 'button', class: 'ps-slide-trans' + (sl.trans.type !== 'none' ? ' ps-on' : ''), 'data-tip': `Transition into slide ${i + 1}: ${tdef.label}|Click to change it` }, icon(tdef.icon));
        tb.addEventListener('click', () => { gotoSlide(i); openTransitionModal(); });
        list.appendChild(tb);
      }
      const cv = h('canvas', { width: tw * 2, height: th * 2, style: `width:${tw}px;height:${th}px;` });
      cv.getContext('2d').drawImage(slideThumb(sl, tw * 2, th * 2), 0, 0);
      const dup = h('button', { type: 'button', class: 'ps-slide-act', 'data-tip': 'Duplicate slide|A copy right after it — the easiest way to make the next animation frame' }, icon('fa-regular fa-clone'));
      const del = h('button', { type: 'button', class: 'ps-slide-act', 'data-tip': 'Delete slide' }, icon('fa-trash'));
      const card = h('div', { class: 'ps-slide' + (i === d.slideIdx ? ' ps-on' : ''), draggable: 'true', 'data-tip': (sl.name ? sl.name + '|' : '') + 'Click to open • drag to reorder • double-click for timing & transition' },
        h('span', { class: 'ps-slide-num' }, String(i + 1)), cv, h('span', { class: 'ps-slide-dur' }, fmtDur(sl.duration)), h('span', { class: 'ps-slide-acts' }, dup, del));
      if (i === d.slideIdx) card.dataset.cur = '1';
      card.addEventListener('click', () => gotoSlide(i));
      card.addEventListener('dblclick', () => { gotoSlide(i); openTransitionModal(); });
      dup.addEventListener('click', (e) => { e.stopPropagation(); gotoSlide(i); duplicateSlide(); });
      del.addEventListener('click', (e) => { e.stopPropagation(); deleteSlide(i); });
      card.addEventListener('dragstart', (e) => { E.dragSlide = i; e.dataTransfer.effectAllowed = 'move'; try { e.dataTransfer.setData('text/plain', 'slide'); } catch (er) { /* ignore */ } });
      card.addEventListener('dragover', (e) => { if (E.dragSlide == null) return; e.preventDefault(); const r = card.getBoundingClientRect(), left = e.clientX < r.left + r.width / 2; card.classList.toggle('ps-drop-left', left); card.classList.toggle('ps-drop-right', !left); });
      card.addEventListener('dragleave', () => card.classList.remove('ps-drop-left', 'ps-drop-right'));
      card.addEventListener('drop', (e) => {
        e.preventDefault(); e.stopPropagation(); card.classList.remove('ps-drop-left', 'ps-drop-right');
        const from = E.dragSlide; E.dragSlide = null; if (from == null) return;
        const r = card.getBoundingClientRect(); let to = i + (e.clientX < r.left + r.width / 2 ? 0 : 1); if (from < to) to--;
        moveSlide(from, to);
      });
      card.addEventListener('dragend', () => { E.dragSlide = null; });
      list.appendChild(card);
    });
    const add = h('button', { type: 'button', class: 'ps-slide-add', 'data-tip': 'New slide (Ctrl+M)|A new empty slide after this one (it keeps a filled Background layer)' }, icon('fa-plus'), h('span', null, 'New'));
    add.addEventListener('click', newSlide);
    list.appendChild(add);
    const on = list.querySelector('[data-cur]'); if (on) on.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }
  let slideThumbT = 0;
  function refreshCurSlideThumb() { // keeps the open slide's picture in the strip up to date while you draw
    if (!slidesOpen() || slideThumbT) return;
    slideThumbT = setTimeout(() => {
      slideThumbT = 0; const cv = E.slideList && E.slideList.querySelector('.ps-slide.ps-on canvas'), sl = curSlide();
      if (cv && sl) { const g = cv.getContext('2d'); g.clearRect(0, 0, cv.width, cv.height); g.drawImage(slideThumb(sl, cv.width, cv.height), 0, 0); }
    }, 400);
  }
  function gotoSlide(i) {
    const d = S.doc; if (!d || !d.slides) return;
    i = clamp(i, 0, d.slides.length - 1); if (i === d.slideIdx) { renderSlides(); return; }
    finishInteractions('tool'); discardPreview();
    switchSlideRaw(i);
    refreshLayers(); renderSlides(); buildContext(); updateHint(); markDirtySoft();
  }
  function markDirtySoft() { S.autosaveDirty = true; }
  // whole-slides undo (add / delete / reorder slides)
  function slideEdit(label, fn, bytes) {
    finishInteractions('tool'); discardPreview(); syncSlide();
    const d = S.doc, before = { slides: d.slides.slice(), idx: d.slideIdx };
    if (fn() === false) return false;
    syncSlide();
    const after = { slides: d.slides.slice(), idx: d.slideIdx };
    const apply = (st) => { syncSlide(); d.slides = st.slides.slice(); d.slideIdx = -1; switchSlideRaw(st.idx); refreshLayers(); renderSlides(); buildContext(); };
    apply(after);
    pushHistory({ label, slideId: null, bytes: bytes || 4096, undo() { apply(before); }, redo() { apply(after); } });
    return true;
  }
  function newSlide() {
    const d = S.doc; if (!d) return;
    const bg = d.layers[0], keepBg = bg && !bg.isGroup && !bg.parent && /background/i.test(bg.name);
    if (!canAddLayer(keepBg ? 2 : 1)) return;
    slideEdit('New slide', () => {
      const ls = [];
      if (keepBg) { const B = cloneNode(bg, ''); B.parent = null; B.clip = false; ls.push(B); }
      ls.push(makeLayer('Layer 1', d.w, d.h));
      const sl = makeSlide(ls, { duration: curSlide().duration, trans: { ...curSlide().trans } });
      syncSlide(); d.slides.splice(d.slideIdx + 1, 0, sl); d.slideIdx = -1; switchSlideRaw(d.slides.indexOf(sl));
    });
    toggleSlides(true);
    toast(`Slide ${d.slideIdx + 1} added${keepBg ? ' (with a copy of the Background)' : ''}`);
  }
  function duplicateSlide() {
    const d = S.doc; if (!d) return;
    const src = d.layers, need = src.reduce((n, X) => n + (X.isGroup ? 0 : 1) + (X.mask ? 1 : 0), 0);
    if (!canAddLayer(need)) return;
    slideEdit('Duplicate slide', () => {
      const map = new Map(), ls = src.map((X) => { const c = cloneNode(X, ''); map.set(X.id, c.id); return c; });
      ls.forEach((c) => { if (map.has(c.parent)) c.parent = map.get(c.parent); });
      const cur = curSlide(), sl = makeSlide(ls, { active: d.active, duration: cur.duration, trans: { ...cur.trans }, name: cur.name });
      syncSlide(); d.slides.splice(d.slideIdx + 1, 0, sl); d.slideIdx = -1; switchSlideRaw(d.slides.indexOf(sl));
    }, d.w * d.h * 4 * need);
    toggleSlides(true);
    toast(`Slide copied — now on slide ${d.slideIdx + 1}. Change it a little for the next animation frame.`);
  }
  function deleteSlide(i) {
    const d = S.doc; if (!d) return;
    if (i == null) i = d.slideIdx;
    if (d.slides.length <= 1) { toast('This is the only slide — you need at least one'); return; }
    slideEdit('Delete slide', () => { syncSlide(); d.slides.splice(i, 1); const ni = Math.min(i, d.slides.length - 1); d.slideIdx = -1; switchSlideRaw(ni); });
    toast(`Slide ${i + 1} deleted (Undo brings it back)`);
  }
  function moveSlide(from, to) {
    const d = S.doc; to = clamp(to, 0, d.slides.length - 1); if (from === to) return;
    slideEdit('Move slide', () => { syncSlide(); const cur = curSlide(); const [sl] = d.slides.splice(from, 1); d.slides.splice(to, 0, sl); d.slideIdx = -1; switchSlideRaw(d.slides.indexOf(cur)); });
  }
  // slide timing / transition changes (one undo step)
  function setSlideProps(slides, props, label) {
    const before = slides.map((sl) => ({ sl, duration: sl.duration, trans: { ...sl.trans } }));
    slides.forEach((sl) => { if (props.duration != null) sl.duration = props.duration; if (props.trans) sl.trans = { ...sl.trans, ...props.trans }; });
    const after = slides.map((sl) => ({ sl, duration: sl.duration, trans: { ...sl.trans } }));
    const apply = (st) => { st.forEach((x) => { x.sl.duration = x.duration; x.sl.trans = { ...x.trans }; }); renderSlides(); };
    pushHistory({ label, slideId: null, undo() { apply(before); }, redo() { apply(after); } });
    renderSlides();
  }
  // ---- Transitions (like PowerPoint's Transitions tab: Subtle, Exciting and Dynamic content) ----
  const TRANS_DIRS = [['right', 'From right', 'fa-arrow-left'], ['left', 'From left', 'fa-arrow-right'], ['bottom', 'From bottom', 'fa-arrow-up'], ['top', 'From top', 'fa-arrow-down']];
  const DIRS_LR = [['right', 'From right', 'fa-arrow-left'], ['left', 'From left', 'fa-arrow-right']];
  const DIRS_VH = [['right', 'Vertical', 'fa-grip-lines-vertical'], ['bottom', 'Horizontal', 'fa-grip-lines']];
  const DIRS_HV = [['right', 'Horizontal', 'fa-grip-lines'], ['bottom', 'Vertical', 'fa-grip-lines-vertical']];
  const DIRS_CORNER = [['right', 'From bottom right', 'fa-arrow-left'], ['left', 'From bottom left', 'fa-arrow-right']];
  const TRANS_GROUPS = [['subtle', 'Subtle'], ['exciting', 'Exciting'], ['dynamic', 'Dynamic content']];
  const TRANSITIONS = {
    // Subtle
    none: { label: 'None', icon: 'fa-ban', group: 'subtle', tip: 'The slide just appears' },
    morph: { label: 'Morph', icon: 'fa-droplet', group: 'subtle', tip: 'Smoothly melts one slide into the next' },
    fade: { label: 'Fade', icon: 'fa-circle-half-stroke', group: 'subtle', tip: 'Softly fades in' },
    black: { label: 'Fade through black', icon: 'fa-moon', group: 'subtle', tip: 'Fades to black, then into the new slide' },
    push: { label: 'Push', icon: 'fa-right-long', group: 'subtle', dir: true, tip: 'The new slide pushes the old one away' },
    wipe: { label: 'Wipe', icon: 'fa-arrows-left-right-to-line', group: 'subtle', dir: true, tip: 'A straight edge wipes across' },
    split: { label: 'Split', icon: 'fa-arrows-left-right', group: 'subtle', dir: true, tip: 'Opens from the middle like doors' },
    reveal: { label: 'Reveal', icon: 'fa-eye', group: 'subtle', dirs: DIRS_LR, tip: 'The old slide slides away into black, the new one comes out of it' },
    cut: { label: 'Cut', icon: 'fa-scissors', group: 'subtle', dirs: [['right', 'Straight cut', 'fa-scissors'], ['bottom', 'Through black', 'fa-moon']], tip: 'Switches straight to the new slide (or with a quick black frame)' },
    bars: { label: 'Random bars', icon: 'fa-barcode', group: 'subtle', dirs: DIRS_VH, tip: 'Thin bars appear at random' },
    circle: { label: 'Circle', icon: 'fa-regular fa-circle', group: 'subtle', tip: 'A growing circle from the middle' },
    shape: { label: 'Diamond', icon: 'fa-diamond', group: 'subtle', tip: 'A growing diamond from the middle' },
    plus: { label: 'Plus', icon: 'fa-plus', group: 'subtle', tip: 'A growing plus sign from the middle' },
    uncover: { label: 'Uncover', icon: 'fa-regular fa-clone', group: 'subtle', dir: true, tip: 'The old slide slides away and shows the new one under it' },
    cover: { label: 'Cover', icon: 'fa-clone', group: 'subtle', dir: true, tip: 'The new slide slides in on top' },
    flash: { label: 'Flash', icon: 'fa-bolt', group: 'subtle', tip: 'A bright white flash' },
    // Exciting
    fallover: { label: 'Fall over', icon: 'fa-person-falling', group: 'exciting', tip: 'The old slide falls over backwards' },
    drape: { label: 'Drape', icon: 'fa-scroll', group: 'exciting', dirs: DIRS_LR, tip: 'The old slide slides down like cloth' },
    curtains: { label: 'Curtains', icon: 'fa-masks-theater', group: 'exciting', tip: 'Theatre curtains open to the new slide' },
    wind: { label: 'Wind', icon: 'fa-wind', group: 'exciting', dirs: DIRS_LR, tip: 'The old slide is blown away' },
    prestige: { label: 'Prestige', icon: 'fa-crown', group: 'exciting', tip: 'The old slide lifts up and floats away' },
    fracture: { label: 'Fracture', icon: 'fa-burst', group: 'exciting', tip: 'The old slide cracks and falls apart like glass' },
    crush: { label: 'Crush', icon: 'fa-compress', group: 'exciting', tip: 'The old slide is crumpled into a ball and thrown away' },
    peel: { label: 'Peel off', icon: 'fa-note-sticky', group: 'exciting', dirs: DIRS_CORNER, tip: 'The old slide peels off like a sticker' },
    pagecurl: { label: 'Page curl', icon: 'fa-book-open', group: 'exciting', dirs: DIRS_LR, tip: 'Turns like the page of a book' },
    airplane: { label: 'Airplane', icon: 'fa-paper-plane', group: 'exciting', tip: 'The old slide folds into a paper plane and flies off' },
    origami: { label: 'Origami', icon: 'fa-dove', group: 'exciting', tip: 'The old slide folds up and flies away' },
    dissolve: { label: 'Dissolve', icon: 'fa-braille', group: 'exciting', tip: 'Breaks up into little squares' },
    checker: { label: 'Checkerboard', icon: 'fa-chess-board', group: 'exciting', dir: true, tip: 'Squares fill in like a checkerboard' },
    blinds: { label: 'Blinds', icon: 'fa-bars', group: 'exciting', dir: true, tip: 'Opens in stripes like window blinds' },
    clock: { label: 'Clock', icon: 'fa-clock', group: 'exciting', tip: 'Sweeps around like a clock hand' },
    ripple: { label: 'Ripple', icon: 'fa-water', group: 'exciting', tip: 'Ripples out from the middle like water' },
    honeycomb: { label: 'Honeycomb', icon: 'fa-cubes', group: 'exciting', tip: 'Little hexagons pop in' },
    glitter: { label: 'Glitter', icon: 'fa-wand-magic-sparkles', group: 'exciting', dir: true, tip: 'Sparkling diamonds sweep across' },
    vortex: { label: 'Vortex', icon: 'fa-hurricane', group: 'exciting', dir: true, tip: 'The old slide swirls away in pieces' },
    shred: { label: 'Shred', icon: 'fa-receipt', group: 'exciting', tip: 'The old slide is shredded into strips' },
    switch: { label: 'Switch', icon: 'fa-right-left', group: 'exciting', dirs: DIRS_LR, tip: 'The two slides swap places like cards' },
    flip: { label: 'Flip', icon: 'fa-repeat', group: 'exciting', dir: true, tip: 'Turns over like a card' },
    gallery: { label: 'Gallery', icon: 'fa-images', group: 'exciting', dirs: DIRS_LR, tip: 'Slides past like pictures on a shiny floor' },
    cube: { label: 'Cube', icon: 'fa-cube', group: 'exciting', dir: true, tip: 'Turns like the side of a cube' },
    doors: { label: 'Doors', icon: 'fa-door-open', group: 'exciting', dirs: DIRS_VH, tip: 'The old slide opens like two doors' },
    box: { label: 'Box', icon: 'fa-box-open', group: 'exciting', dir: true, tip: 'Turns like you are standing inside a box' },
    comb: { label: 'Comb', icon: 'fa-grip-lines', group: 'exciting', dirs: DIRS_HV, tip: 'Strips slide in from both sides like a comb' },
    zoom: { label: 'Zoom', icon: 'fa-magnifying-glass-plus', group: 'exciting', tip: 'The new slide zooms in' },
    random: { label: 'Random', icon: 'fa-dice', group: 'exciting', tip: 'A surprise transition every time' },
    // Dynamic content
    pan: { label: 'Pan', icon: 'fa-arrows-up-down-left-right', group: 'dynamic', dir: true, tip: 'The camera pans across to the new slide' },
    ferris: { label: 'Ferris wheel', icon: 'fa-circle-notch', group: 'dynamic', dirs: DIRS_LR, tip: 'Swings round like a Ferris wheel' },
    conveyor: { label: 'Conveyor', icon: 'fa-film', group: 'dynamic', dirs: DIRS_LR, tip: 'Rides past on a conveyor belt' },
    rotate: { label: 'Rotate', icon: 'fa-rotate', group: 'dynamic', dir: true, tip: 'Spins round in 3D' },
    window: { label: 'Window', icon: 'fa-table-columns', group: 'dynamic', dirs: DIRS_VH, tip: 'The old slide swings open like windows' },
    orbit: { label: 'Orbit', icon: 'fa-satellite', group: 'dynamic', dirs: DIRS_LR, tip: 'Swings round in a circle' },
    flythrough: { label: 'Fly through', icon: 'fa-plane', group: 'dynamic', tip: 'Flies through the old slide to the new one' },
  };
  const transDirs = (k) => { const def = TRANSITIONS[k]; return !def ? null : def.dirs || (def.dir ? TRANS_DIRS : null); };
  const easeIO = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
  let DISSOLVE = null;
  function dissolveOrder() { if (!DISSOLVE) { const n = 48 * 27, r = rng(91), a = Array.from({ length: n }, (_, i) => i); for (let i = n - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } DISSOLVE = new Uint16Array(n); a.forEach((v, rank) => { DISSOLVE[v] = rank; }); } return DISSOLVE; }
  const RANDLISTS = new Map();
  function randList(n, seed) { const key = n + ':' + seed; let a = RANDLISTS.get(key); if (!a) { const r = rng(seed); a = new Float32Array(n); for (let i = 0; i < n; i++) a[i] = r(); RANDLISTS.set(key, a); } return a; }
  function shuffledRanks(n, seed) { const key = 'o' + n + ':' + seed; let o = RANDLISTS.get(key); if (!o) { const r = rng(seed), a = Array.from({ length: n }, (_, i) => i); for (let i = n - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } o = new Uint16Array(n); a.forEach((v, rank) => { o[v] = rank; }); RANDLISTS.set(key, o); } return o; }
  let MORPH_TMP = null;
  function morphTmp(w, h) { if (!MORPH_TMP) MORPH_TMP = mkCanvas(w, h); if (MORPH_TMP.width !== w || MORPH_TMP.height !== h) { MORPH_TMP.width = w; MORPH_TMP.height = h; } return MORPH_TMP; }
  let FRACT = null;
  function fractureShards() {
    if (FRACT) return FRACT;
    const r = rng(7), cols = 8, rows = 5, P = [], id = (i, j) => j * (cols + 1) + i, tris = [];
    for (let j = 0; j <= rows; j++) for (let i = 0; i <= cols; i++) { const ex = i === 0 || i === cols, ey = j === 0 || j === rows; P.push([(i + (ex ? 0 : (r() - 0.5) * 0.7)) / cols, (j + (ey ? 0 : (r() - 0.5) * 0.7)) / rows]); }
    for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) {
      const a = P[id(i, j)], b = P[id(i + 1, j)], c = P[id(i + 1, j + 1)], d = P[id(i, j + 1)];
      for (const tri of r() < 0.5 ? [[a, b, c], [a, c, d]] : [[a, b, d], [b, c, d]]) {
        const cx = (tri[0][0] + tri[1][0] + tri[2][0]) / 3, cy = (tri[0][1] + tri[1][1] + tri[2][1]) / 3;
        tris.push({ pts: tri.map((p) => [cx + (p[0] - cx) * 1.04, cy + (p[1] - cy) * 1.04]), cx, cy, vx: (cx - 0.5) * 1.3 + (r() - 0.5) * 0.5, vy: -0.2 - r() * 0.4, rs: (r() - 0.5) * 5, dl: Math.hypot(cx - 0.5, cy - 0.5) * 0.35 });
      }
    }
    return (FRACT = tris);
  }
  // "Random" picks one real transition for each pair of slides (and a new one every time you play)
  const TRANS_PICK = new WeakMap();
  function pickRandomTrans(A, B) {
    let p = TRANS_PICK.get(B);
    if (!p || p.A !== A) {
      const pool = Object.keys(TRANSITIONS).filter((k) => k !== 'none' && k !== 'random' && k !== 'cut'), type = pool[Math.floor(Math.random() * pool.length)], dl = transDirs(type);
      p = { A, type, dir: dl ? dl[Math.floor(Math.random() * dl.length)][0] : 'right' }; TRANS_PICK.set(B, p);
    }
    return p;
  }
  // [across, depth] point p turned by ang around point c (depth + is into the screen)
  const rotP = (p, ang, c) => { const ca = c ? c[0] : 0, cz = c ? c[1] : 0, a = p[0] - ca, z = p[1] - cz, cs = Math.cos(ang), sn = Math.sin(ang); return [ca + a * cs - z * sn, cz + a * sn + z * cs]; };
  // the two edges of a card centred at (ox, oz), half as wide as hs, turned by ang
  const cardEdges = (ox, oz, hs, ang) => [rotP([ox - hs, oz], ang, [ox, oz]), rotP([ox + hs, oz], ang, [ox, oz])];
  // Draws picture c as a flat card turned in 3D and seen in perspective, inside the frame rc.
  // P0 / P1 are the card's two edges as [across, depth] measured from the middle of the frame: the left & right
  // edge (turning around an up-down line), or the top & bottom edge when o.v (turning around a left-right line).
  // o.u0 / o.u1 = which part of the picture (0…1), o.size = the card's other side, o.off = shift along it.
  function card3D(g, c, rc, P0, P1, o) {
    o = o || {}; if (!c) return false;
    const { x, y, w, h: hh } = rc, v = !!o.v, F = o.F || 2 * Math.max(w, hh), near = o.near != null ? o.near : 1;
    const mAcross = v ? y + hh / 2 : x + w / 2, mOther = v ? x + w / 2 : y + hh / 2, size = o.size != null ? o.size : v ? w : hh, off = o.off || 0;
    const pr = (p) => { const k = F / Math.max(near, F + p[1]); return [mAcross + p[0] * k, k]; };
    const a = pr(P0), b = pr(P1), back = b[0] < a[0];
    if (o.cull && b[0] - a[0] <= 0.5) return false;
    const dx = P1[0] - P0[0], dz = P1[1] - P0[1], cosv = Math.abs(dx) / (Math.hypot(dx, dz) || 1);
    const shade = clamp((1 - cosv) * (o.shadeK != null ? o.shadeK : 0.5) + (o.shade || 0), 0, 0.95);
    const u0 = o.u0 || 0, u1 = o.u1 == null ? 1 : o.u1, n = clamp(Math.round(Math.abs(b[0] - a[0]) / 5), 8, 180);
    g.save(); if (o.alpha != null) g.globalAlpha = clamp(o.alpha, 0, 1);
    const outline = [];
    for (let i = 0; i < n; i++) {
      const f0 = i / n, f1 = (i + 1) / n, q0 = [P0[0] + dx * f0, P0[1] + dz * f0], q1 = [P0[0] + dx * f1, P0[1] + dz * f1];
      if (F + q0[1] < near || F + q1[1] < near) continue;
      const s0 = pr(q0), s1 = pr(q1), km = (s0[1] + s1[1]) / 2, ext = size * km, mid = mOther + off * km;
      const lo = Math.min(s0[0], s1[0]), sz = Math.abs(s1[0] - s0[0]) + 0.7, su = u0 + (u1 - u0) * f0, sw = (u1 - u0) / n;
      if (v) g.drawImage(c, 0, su * c.height, c.width, Math.max(0.01, sw * c.height), mid - ext / 2, lo, ext, sz);
      else g.drawImage(c, su * c.width, 0, Math.max(0.01, sw * c.width), c.height, lo, mid - ext / 2, sz, ext);
      if (!outline.length) outline.push([s0[0], mOther + off * s0[1], size * s0[1]]);
      outline[1] = [s1[0], mOther + off * s1[1], size * s1[1]];
    }
    // shading (and the white back of paper) in one piece, so there are no seams between the strips
    const tint = back && o.backTint ? o.backTint : null;
    if (outline.length === 2 && (shade > 0.01 || tint)) {
      const [p, q] = outline, path = () => { g.beginPath(); if (v) { g.moveTo(p[1] - p[2] / 2, p[0]); g.lineTo(p[1] + p[2] / 2, p[0]); g.lineTo(q[1] + q[2] / 2, q[0]); g.lineTo(q[1] - q[2] / 2, q[0]); } else { g.moveTo(p[0], p[1] - p[2] / 2); g.lineTo(q[0], q[1] - q[2] / 2); g.lineTo(q[0], q[1] + q[2] / 2); g.lineTo(p[0], p[1] + p[2] / 2); } g.closePath(); };
      if (tint) { path(); g.globalAlpha = (o.alpha != null ? o.alpha : 1) * tint[1]; g.fillStyle = tint[0]; g.fill(); }
      if (shade > 0.01) { path(); g.globalAlpha = (o.alpha != null ? o.alpha : 1) * shade; g.fillStyle = '#000'; g.fill(); }
    }
    g.restore(); return true;
  }
  // draws the in-between picture of going from A to B (t = 0…1) into rectangle r of g
  function drawTransition(g, A, B, t, tr, r) {
    const { x, y, w, h: hh } = r;
    let type = tr && TRANSITIONS[tr.type] ? tr.type : 'none', dir = tr ? tr.dir || 'right' : 'right';
    t = clamp(t, 0, 1);
    if (type === 'none' || !A || t >= 1) { if (B) g.drawImage(B, x, y, w, hh); return; }
    if (type === 'random') { const p = pickRandomTrans(A, B); type = p.type; dir = p.dir; }
    { const dl = transDirs(type); if (dl && !dl.some((dd) => dd[0] === dir)) dir = dl[0][0]; }
    const vx = dir === 'right' ? 1 : dir === 'left' ? -1 : 0, vy = dir === 'bottom' ? 1 : dir === 'top' ? -1 : 0;
    const img = (c, dx, dy, a) => { if (!c) return; g.globalAlpha = a == null ? 1 : clamp(a, 0, 1); g.drawImage(c, x + dx, y + dy, w, hh); g.globalAlpha = 1; };
    const imgS = (c, s, dx, dy, a) => { if (!c || s <= 0) return; g.globalAlpha = a == null ? 1 : clamp(a, 0, 1); g.drawImage(c, x + (w - w * s) / 2 + dx, y + (hh - hh * s) / 2 + dy, w * s, hh * s); g.globalAlpha = 1; };
    const clipped = (path) => { g.save(); g.beginPath(); path(); g.clip(); img(B, 0, 0); g.restore(); };
    const fillBlack = () => { g.globalAlpha = 1; g.fillStyle = '#000'; g.fillRect(x, y, w, hh); };
    const dark = (a) => { if (a <= 0.005) return; g.globalAlpha = clamp(a, 0, 1); g.fillStyle = '#000'; g.fillRect(x, y, w, hh); g.globalAlpha = 1; };
    const sub = (c, sx, sy, sw, sh, dx, dy, dw, dh) => { const kx = c.width / w, ky = c.height / hh; g.drawImage(c, sx * kx, sy * ky, Math.max(0.01, sw * kx), Math.max(0.01, sh * ky), dx, dy, dw, dh); };
    // 0 = this spot changes first, 1 = last (for effects that sweep across in a direction)
    const sweepOf = (px, py) => (vx > 0 ? 1 - (px - x) / w : vx < 0 ? (px - x) / w : vy > 0 ? 1 - (py - y) / hh : (py - y) / hh);
    const e = easeIO(t), cxs = x + w / 2, cys = y + hh / 2, V = !vx, sg = V ? vy : vx, S3 = V ? hh : w, h2 = S3 / 2;
    // folds the old slide over a straight line, showing its back (Peel off, Page curl)
    const fold = (nx, ny, curl) => {
      const cs = [[x, y], [x + w, y], [x, y + hh], [x + w, y + hh]].map(([a, b]) => a * nx + b * ny), dmin = Math.min(...cs), dmax = Math.max(...cs), span = dmax - dmin;
      const p = dmax - span * e, big = (w + hh) * 4, tx = -ny, ty = nx, ox = nx * p, oy = ny * p;
      const half = (side) => { g.moveTo(ox + tx * big, oy + ty * big); g.lineTo(ox - tx * big, oy - ty * big); g.lineTo(ox - tx * big + side * nx * big, oy - ty * big + side * ny * big); g.lineTo(ox + tx * big + side * nx * big, oy + ty * big + side * ny * big); g.closePath(); };
      img(B, 0, 0);
      g.save(); g.beginPath(); half(-1); g.clip(); img(A, 0, 0);
      const sh = Math.max(4, span * 0.05), sgr = g.createLinearGradient(nx * p, ny * p, nx * (p - sh), ny * (p - sh)); sgr.addColorStop(0, 'rgba(0,0,0,0.35)'); sgr.addColorStop(1, 'rgba(0,0,0,0)');
      g.fillStyle = sgr; g.fillRect(x, y, w, hh); g.restore();
      g.save(); g.transform(1 - 2 * nx * nx, -2 * nx * ny, -2 * nx * ny, 1 - 2 * ny * ny, 2 * p * nx, 2 * p * ny);
      g.beginPath(); half(1); g.clip(); g.beginPath(); g.rect(x, y, w, hh); g.clip();
      img(A, 0, 0); g.globalAlpha = 0.78; g.fillStyle = '#f4f4f4'; g.fillRect(x - big, y - big, w + big * 2, hh + big * 2); g.globalAlpha = 1;
      const lg = g.createLinearGradient(nx * p, ny * p, nx * (p + Math.max(1, dmax - p)), ny * (p + Math.max(1, dmax - p)));
      if (curl) { lg.addColorStop(0, 'rgba(0,0,0,0.45)'); lg.addColorStop(0.18, 'rgba(0,0,0,0.05)'); lg.addColorStop(0.45, 'rgba(255,255,255,0.25)'); lg.addColorStop(1, 'rgba(0,0,0,0.3)'); }
      else { lg.addColorStop(0, 'rgba(0,0,0,0.3)'); lg.addColorStop(0.3, 'rgba(0,0,0,0.05)'); lg.addColorStop(1, 'rgba(0,0,0,0.12)'); }
      g.fillStyle = lg; g.fillRect(x - big, y - big, w + big * 2, hh + big * 2);
      g.restore();
    };
    g.save(); g.beginPath(); g.rect(x, y, w, hh); g.clip();
    switch (type) {
      // ----- Subtle -----
      case 'fade': img(A, 0, 0); img(B, 0, 0, t); break;
      case 'morph': {
        // a soft (blurred) copy on top in the middle of the change: a small picture stretched up is a cheap blur
        const k = Math.sin(Math.PI * t), sw = Math.max(2, Math.round(w / 14)), sh = Math.max(2, Math.round(hh / 14)), tmp = morphTmp(sw, sh), tg = tmp.getContext('2d');
        const f = (c, s, a) => { imgS(c, s, 0, 0, a); if (k > 0.05) { tg.clearRect(0, 0, sw, sh); tg.imageSmoothingQuality = 'high'; tg.drawImage(c, 0, 0, sw, sh); g.imageSmoothingEnabled = true; imgS(tmp, s, 0, 0, a * k * 0.85); } };
        f(A, 1 + 0.05 * e, 1); f(B, 1.05 - 0.05 * e, e); break;
      }
      case 'black': g.fillStyle = '#000'; if (t < 0.5) { img(A, 0, 0); g.globalAlpha = t * 2; g.fillRect(x, y, w, hh); } else { img(B, 0, 0); g.globalAlpha = (1 - t) * 2; g.fillRect(x, y, w, hh); } g.globalAlpha = 1; break;
      case 'push': img(A, -vx * w * e, -vy * hh * e); img(B, vx * w * (1 - e), vy * hh * (1 - e)); break;
      case 'cover': img(A, 0, 0); img(B, vx * w * (1 - e), vy * hh * (1 - e)); break;
      case 'uncover': img(B, 0, 0); img(A, -vx * w * e, -vy * hh * e); break;
      case 'wipe': img(A, 0, 0); clipped(() => { if (vx > 0) g.rect(x + w * (1 - e), y, w * e, hh); else if (vx < 0) g.rect(x, y, w * e, hh); else if (vy > 0) g.rect(x, y + hh * (1 - e), w, hh * e); else g.rect(x, y, w, hh * e); }); break;
      case 'split': img(A, 0, 0); clipped(() => { if (vx) g.rect(x + (w * (1 - e)) / 2, y, w * e, hh); else g.rect(x, y + (hh * (1 - e)) / 2, w, hh * e); }); break;
      case 'reveal': fillBlack(); if (t < 0.5) { const u = easeIO(t * 2); img(A, -vx * w * 0.12 * u, 0, 1 - u); } else { const u = easeIO(t * 2 - 1); img(B, vx * w * 0.12 * (1 - u), 0, u); } break;
      case 'cut': if (vy && t > 0.4 && t < 0.6) fillBlack(); else img(t < 0.5 ? A : B, 0, 0); break;
      case 'bars': img(A, 0, 0); clipped(() => { const n = 90, ord = shuffledRanks(n, 23), lim = e * n; for (let k = 0; k < n; k++) if (ord[k] < lim) { if (vy) g.rect(x, y + (k * hh) / n, w, hh / n + 0.6); else g.rect(x + (k * w) / n, y, w / n + 0.6, hh); } }); break;
      case 'circle': img(A, 0, 0); clipped(() => g.arc(cxs, cys, Math.max(0.1, (e * Math.hypot(w, hh)) / 2), 0, Math.PI * 2)); break;
      case 'shape': img(A, 0, 0); clipped(() => { const rr = e * (w + hh) / 2; g.moveTo(cxs, cys - rr); g.lineTo(cxs + rr, cys); g.lineTo(cxs, cys + rr); g.lineTo(cxs - rr, cys); g.closePath(); }); break;
      case 'plus': img(A, 0, 0); clipped(() => { const L = e * Math.hypot(w, hh) / 2, T = e * Math.max(w, hh); g.rect(cxs - L, cys - T / 2, L * 2, T); g.rect(cxs - T / 2, cys - L, T, L * 2); }); break;
      case 'flash': g.fillStyle = '#fff'; if (t < 0.5) { img(A, 0, 0); g.globalAlpha = easeIO(t * 2); g.fillRect(x, y, w, hh); } else { img(B, 0, 0); g.globalAlpha = 1 - easeIO(t * 2 - 1); g.fillRect(x, y, w, hh); } g.globalAlpha = 1; break;
      // ----- Exciting -----
      case 'fallover': { img(B, 0, 0); dark(0.55 * (1 - e)); const a = Math.min(1, t * t * 1.1) * Math.PI / 2 * 0.98, hy = hh / 2; card3D(g, A, r, [hy - hh * Math.cos(a), hh * Math.sin(a)], [hy, 0], { v: true, shadeK: 0.75 }); break; }
      case 'drape': {
        img(B, 0, 0); dark(0.35 * (1 - e)); const n = 28, sw = w / n;
        for (let i = 0; i < n; i++) {
          const q = vx > 0 ? i : n - 1 - i, k = clamp((t - (q / n) * 0.45) / 0.55, 0, 1); if (k >= 1) continue;
          const off = hh * k * k * 1.03 + Math.sin(i * 0.8) * hh * 0.03 * Math.sin(Math.PI * k);
          sub(A, i * sw, 0, sw, hh, x + i * sw, y + off, sw + 0.6, hh);
          if (i % 2) { g.globalAlpha = 0.18 * Math.sin(Math.PI * Math.min(1, k * 2)); g.fillStyle = '#000'; g.fillRect(x + i * sw, y + off, sw + 0.6, hh); g.globalAlpha = 1; }
        }
        break;
      }
      case 'curtains': {
        fillBlack(); imgS(B, 0.9 + 0.1 * e, 0, 0, 1); dark(0.5 * (1 - e));
        const half = w / 2, wd = half * (1 - e), nf = 12, lift = hh * 0.05 * Math.sin(Math.PI * t);
        if (wd > 0.5) for (let side = 0; side < 2; side++) for (let j = 0; j < nf; j++) {
          const dw = wd / nf, dx = side ? x + w - wd + j * dw : x + j * dw, ly = y - lift * (side ? j / nf : 1 - j / nf);
          sub(A, side * half + (j * half) / nf, 0, half / nf, hh, dx, ly, dw + 0.6, hh);
          const a = e * (j % 2 ? 0.4 : 0.08); if (a > 0.01) { g.globalAlpha = a; g.fillStyle = '#000'; g.fillRect(dx, ly, dw + 0.6, hh); g.globalAlpha = 1; }
        }
        break;
      }
      case 'wind': {
        img(B, 0, 0); dark(0.4 * (1 - e)); const n = 12, sh = hh / n, R0 = randList(n * 3, 17);
        for (let i = 0; i < n; i++) {
          const k = clamp((t - R0[i] * 0.35) / 0.65, 0, 1), kk = k * k; if (kk >= 1) continue;
          g.save(); g.globalAlpha = 1 - kk * 0.5; g.translate(cxs - vx * w * 1.3 * kk, y + i * sh + sh / 2 - hh * 0.3 * kk * (R0[i + n] - 0.3)); g.rotate(-vx * 0.5 * kk * (R0[i + 2 * n] - 0.4));
          sub(A, 0, i * sh, w, sh, -w / 2, -sh / 2, w, sh + 0.7); g.restore();
        }
        break;
      }
      case 'prestige': {
        fillBlack(); const kb = easeIO(clamp((t - 0.35) / 0.65, 0, 1)); imgS(B, 0.9 + 0.1 * kb, 0, 0, kb);
        const ka = clamp(t / 0.7, 0, 1), a = easeIO(ka) * Math.PI * 0.42, hy = hh / 2, up = hh * 0.35 * easeIO(ka);
        if (ka < 1) card3D(g, A, r, [-hy - up, 0], [-hy - up + hh * Math.cos(a), -hh * Math.sin(a)], { v: true, alpha: 1 - ka * ka });
        break;
      }
      case 'fracture': {
        img(B, 0, 0); dark(0.6 * (1 - e));
        if (t < 0.15) { img(A, 0, 0); g.strokeStyle = 'rgba(255,255,255,' + (0.7 * t / 0.15).toFixed(3) + ')'; g.lineWidth = Math.max(1, w / 600); g.beginPath(); for (const s of fractureShards()) { s.pts.forEach((p, q) => (q ? g.lineTo(x + p[0] * w, y + p[1] * hh) : g.moveTo(x + p[0] * w, y + p[1] * hh))); g.closePath(); } g.stroke(); break; }
        const tt = (t - 0.15) / 0.85;
        for (const s of fractureShards()) {
          const k = clamp((tt - s.dl) / 0.75, 0, 1); if (k >= 1) continue;
          const px = x + s.cx * w, py = y + s.cy * hh;
          g.save(); g.globalAlpha = 1 - k * k; g.translate(px + s.vx * w * 0.7 * k, py + (s.vy * k + 1.4 * k * k) * hh); g.rotate(s.rs * k); g.translate(-px, -py);
          g.beginPath(); s.pts.forEach((p, q) => (q ? g.lineTo(x + p[0] * w, y + p[1] * hh) : g.moveTo(x + p[0] * w, y + p[1] * hh))); g.closePath(); g.clip(); g.drawImage(A, x, y, w, hh); g.restore();
        }
        break;
      }
      case 'crush': {
        img(B, 0, 0); dark(0.6 * (1 - e));
        const cols = 8, rows = 5, N = cols * rows, R0 = randList(N * 3, 29), p = easeIO(clamp(t / 0.6, 0, 1)), q = clamp((t - 0.55) / 0.45, 0, 1), qq = q * q;
        const bx = cxs + w * 0.75 * qq, by = cys - hh * 0.9 * qq + hh * 0.15 * Math.sin(Math.PI * q), ballR = Math.min(w, hh) * 0.16 * (1 - 0.6 * q), tw = w / cols, th = hh / rows;
        for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) {
          const k = j * cols + i, ox = x + (i + 0.5) * tw, oy = y + (j + 0.5) * th, ang = R0[k] * Math.PI * 2, rad = ballR * (0.3 + 0.7 * R0[k + N]);
          const tx = bx + Math.cos(ang) * rad, ty = by + Math.sin(ang) * rad, sc = Math.max(0.02, 1 - p * 0.72 - q * 0.22);
          g.save(); g.globalAlpha = 1 - qq; g.translate(ox + (tx - ox) * p, oy + (ty - oy) * p); g.rotate((R0[k + 2 * N] - 0.5) * 6 * p); g.scale(sc, sc);
          sub(A, i * tw, j * th, tw, th, -tw / 2 - 0.5, -th / 2 - 0.5, tw + 1, th + 1);
          if (p > 0.01) { g.globalAlpha = (1 - qq) * p * 0.35 * R0[k + N]; g.fillStyle = '#000'; g.fillRect(-tw / 2, -th / 2, tw, th); }
          g.restore();
        }
        break;
      }
      case 'peel': { const nx = vx < 0 ? -hh : hh, ny = w, l = Math.hypot(nx, ny); fold(nx / l, ny / l, false); break; }
      case 'pagecurl': fold(vx < 0 ? -1 : 1, 0, true); break;
      case 'airplane': {
        fillBlack(); const kb = easeIO(clamp((t - 0.3) / 0.7, 0, 1)); imgS(B, 0.92 + 0.08 * kb, 0, 0, 0.25 + 0.75 * kb);
        if (t < 0.45) { const ang = easeIO(t / 0.45) * Math.PI * 0.45, hx = w / 2; card3D(g, A, r, rotP([-hx, 0], ang), [0, 0], { u0: 0, u1: 0.5 }); card3D(g, A, r, [0, 0], rotP([hx, 0], -ang), { u0: 0.5, u1: 1 }); }
        else {
          const q = (t - 0.45) / 0.55, qq = q * q, L = w * 0.2 * (1 - 0.55 * q), W = L * 0.38;
          g.save(); g.translate(cxs + w * 0.85 * qq, cys - hh * 0.75 * qq + hh * 0.12 * Math.sin(Math.PI * q)); g.rotate(-0.45 - 0.2 * q);
          g.beginPath(); g.moveTo(L, 0); g.lineTo(-L, -W); g.lineTo(-L * 0.6, 0); g.lineTo(-L, W); g.closePath(); g.save(); g.clip();
          g.drawImage(A, -L, -W, L * 2, W * 2); g.globalAlpha = 0.35; g.fillStyle = '#fff'; g.fillRect(-L, -W, L * 2, W * 2); g.restore();
          g.strokeStyle = 'rgba(0,0,0,0.35)'; g.lineWidth = Math.max(1, w / 500); g.beginPath(); g.moveTo(L, 0); g.lineTo(-L * 0.6, 0); g.stroke(); g.restore();
        }
        break;
      }
      case 'origami': {
        fillBlack(); const kb = easeIO(clamp((t - 0.45) / 0.55, 0, 1)); img(B, 0, 0, kb); const hy = hh / 2;
        if (t < 0.5) {
          const ang = easeIO(t / 0.5) * Math.PI * 0.999;
          sub(A, 0, hy, w, hy, x, y + hy, w, hy);
          card3D(g, A, r, rotP([-hy, 0], ang), [0, 0], { v: true, u0: 0, u1: 0.5, backTint: ['#f2f2f2', 0.88] });
        } else {
          const q = easeIO((t - 0.5) / 0.5), sc = Math.max(0.02, 1 - 0.8 * q);
          g.save(); g.globalAlpha = 1 - q * q; g.translate(cxs - w * 0.55 * q, y + hy * 1.5 + hh * 0.35 * q * q); g.rotate(-1.3 * q); g.scale(sc * (1 - 0.5 * q), sc);
          g.save(); g.scale(1, -1); g.drawImage(A, 0, 0, A.width, A.height / 2, -w / 2, -hy / 2, w, hy); g.restore();
          g.globalAlpha *= 0.88; g.fillStyle = '#f2f2f2'; g.fillRect(-w / 2, -hy / 2, w, hy);
          g.globalAlpha = (1 - q * q) * 0.25; g.fillStyle = '#000'; g.fillRect(0, -hy / 2, w / 2, hy); g.restore();
        }
        break;
      }
      case 'dissolve': img(A, 0, 0); clipped(() => { const ord = dissolveOrder(), cols = 48, rows = 27, bw = w / cols, bh = hh / rows, lim = e * ord.length; for (let k = 0; k < ord.length; k++) if (ord[k] < lim) g.rect(x + (k % cols) * bw, y + Math.floor(k / cols) * bh, bw + 0.6, bh + 0.6); }); break;
      case 'checker': {
        img(A, 0, 0); const cs = Math.max(w, hh) / 12, cols = Math.ceil(w / cs), rows = Math.ceil(hh / cs), nA = vx ? cols : rows;
        clipped(() => { for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) {
          const idx = vx > 0 ? cols - 1 - i : vx < 0 ? i : vy > 0 ? rows - 1 - j : j, odd = (vx ? j : i) % 2, f = clamp(e * (nA + 0.5) - idx - odd * 0.5, 0, 1); if (f <= 0) continue;
          const cx0 = x + i * cs, cy0 = y + j * cs;
          if (vx > 0) g.rect(cx0 + cs * (1 - f), cy0, cs * f + 0.5, cs + 0.5); else if (vx < 0) g.rect(cx0, cy0, cs * f + 0.5, cs + 0.5); else if (vy > 0) g.rect(cx0, cy0 + cs * (1 - f), cs + 0.5, cs * f + 0.5); else g.rect(cx0, cy0, cs + 0.5, cs * f + 0.5);
        } });
        break;
      }
      case 'clock': img(A, 0, 0); clipped(() => { const R2 = Math.hypot(w, hh); g.moveTo(cxs, cys); g.arc(cxs, cys, R2, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * e); g.closePath(); }); break;
      case 'blinds': img(A, 0, 0); clipped(() => { const n = 8; for (let k = 0; k < n; k++) { if (vy) { const bh = hh / n; g.rect(x, y + k * bh, w, bh * e); } else { const bw = w / n; g.rect(x + k * bw, y, bw * e, hh); } } }); break;
      case 'ripple': {
        img(A, 0, 0); const Rr = (Math.hypot(w, hh) / 2) * 1.02 * e, K = 9;
        for (let k = K - 1; k >= 0; k--) { const rk = (Rr * (k + 1)) / K, sc = 1 + 0.05 * (1 - e) * Math.sin(k * 1.9 - t * 16); g.save(); g.beginPath(); g.arc(cxs, cys, Math.max(0.1, rk), 0, Math.PI * 2); g.clip(); imgS(B, sc, 0, 0, 1); g.restore(); }
        g.strokeStyle = '#fff'; g.lineWidth = Math.max(1, w / 260);
        for (let k = 0; k < 3; k++) { const rr = Rr - k * w * 0.035; if (rr > 1) { g.globalAlpha = 0.45 * (1 - e) * (1 - k / 3); g.beginPath(); g.arc(cxs, cys, rr, 0, Math.PI * 2); g.stroke(); } }
        g.globalAlpha = 1; break;
      }
      case 'honeycomb': {
        img(A, 0, 0); const s = Math.max(w, hh) / 16, hx = Math.sqrt(3) * s, hv = 1.5 * s, R0 = randList(1500, 61), cells = []; let k = 0;
        for (let j = -1; j * hv < hh + s; j++) for (let i = -1; i * hx < w + hx; i++) cells.push([x + i * hx + (j & 1 ? hx / 2 : 0), y + j * hv, clamp(e * 1.8 - R0[k++ % 1500] * 0.8, 0, 1)]);
        const hex = (a, b, rr) => { for (let q = 0; q < 6; q++) { const an = -Math.PI / 2 + (q * Math.PI) / 3, px = a + Math.cos(an) * rr, py = b + Math.sin(an) * rr; if (q) g.lineTo(px, py); else g.moveTo(px, py); } g.closePath(); };
        clipped(() => cells.forEach(([a, b, p]) => { if (p > 0) hex(a, b, s * 1.04 * p); }));
        g.strokeStyle = '#fff'; g.lineWidth = Math.max(1, w / 500);
        cells.forEach(([a, b, p]) => { if (p > 0 && p < 1) { g.globalAlpha = 0.55 * Math.sin(Math.PI * p); g.beginPath(); hex(a, b, s * p); g.stroke(); } });
        g.globalAlpha = 1; break;
      }
      case 'glitter': {
        img(A, 0, 0); const cs = Math.max(w, hh) / 22, cols = Math.ceil(w / cs) + 1, rows = Math.ceil(hh / cs) + 1, R0 = randList(cols * rows, 73), cells = [];
        for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) { const px = x + i * cs, py = y + j * cs; cells.push([px, py, clamp(e * 2 - (0.55 * sweepOf(px, py) + 0.45 * R0[j * cols + i]), 0, 1)]); }
        clipped(() => cells.forEach(([a, b, p]) => { if (p > 0) { const rr = cs * 1.03 * p; g.moveTo(a, b - rr); g.lineTo(a + rr, b); g.lineTo(a, b + rr); g.lineTo(a - rr, b); g.closePath(); } }));
        g.strokeStyle = '#fff'; g.lineWidth = Math.max(1, w / 700);
        cells.forEach(([a, b, p]) => { if (p > 0 && p < 1) { const s2 = cs * 0.7 * Math.sin(Math.PI * p); g.globalAlpha = 0.9 * Math.sin(Math.PI * p); g.beginPath(); g.moveTo(a - s2, b); g.lineTo(a + s2, b); g.moveTo(a, b - s2); g.lineTo(a, b + s2); g.stroke(); } });
        g.globalAlpha = 1; break;
      }
      case 'vortex': {
        img(B, 0, 0); dark(0.5 * (1 - e)); const cols = 16, rows = 9, tw = w / cols, th = hh / rows, R0 = randList(cols * rows, 41);
        for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) {
          const ccx = x + (i + 0.5) * tw, ccy = y + (j + 0.5) * th, k2 = clamp(t * 1.6 - (0.6 * sweepOf(ccx, ccy) + 0.4 * R0[j * cols + i]) * 0.6, 0, 1), ee = k2 * k2; if (ee >= 1) continue;
          const dx0 = ccx - cxs, dy0 = ccy - cys, ang = ee * 3 * (vx < 0 || vy < 0 ? -1 : 1), rad = 1 + ee * 1.8, sc = 1 - ee * 0.5;
          g.save(); g.globalAlpha = 1 - ee; g.translate(cxs + (dx0 * Math.cos(ang) - dy0 * Math.sin(ang)) * rad, cys + (dx0 * Math.sin(ang) + dy0 * Math.cos(ang)) * rad); g.rotate(ang * 1.5); g.scale(sc, sc);
          sub(A, i * tw, j * th, tw, th, -tw / 2 - 0.4, -th / 2 - 0.4, tw + 0.8, th + 0.8); g.restore();
        }
        break;
      }
      case 'shred': {
        img(B, 0, 0); dark(0.45 * (1 - e)); const n = 20, sw = w / n, R0 = randList(n * 3, 53);
        for (let i = 0; i < n; i++) for (let s2 = 0; s2 < 2; s2++) {
          const k = clamp((t - R0[i * 2 + s2] * 0.3) / 0.7, 0, 1), kk = k * k; if (kk >= 1) continue;
          const hw = sw / 2, sx = i * sw + s2 * hw, gap = sw * 0.18 * Math.min(1, k * 4) * (s2 ? 1 : -1);
          g.save(); g.translate(x + sx + hw / 2 + gap, y + hh / 2 + hh * 1.15 * kk * (s2 ? 1 : 0.88)); g.rotate((R0[i + 2 * n] - 0.5) * 0.25 * kk);
          sub(A, sx, 0, hw, hh, -hw / 2, -hh / 2, hw + 0.6, hh); g.restore();
        }
        break;
      }
      case 'switch': {
        fillBlack(); const bump = Math.sin(Math.PI * t), ra = 0.45 * bump;
        const card = (c, side, zz, rot) => { const [p0, p1] = cardEdges(side * w * 0.55 * bump, zz, w / 2, rot); card3D(g, c, r, p0, p1); };
        const dA = () => card(A, -vx, w * 0.7 * e, vx * ra), dB = () => card(B, vx, w * 0.7 * (1 - e), -vx * ra);
        if (t < 0.5) { dB(); dA(); } else { dA(); dB(); }
        break;
      }
      case 'flip': { const half = t < 0.5, k = Math.max(0.001, half ? 1 - easeIO(t * 2) : easeIO(t * 2 - 1)), c = half ? A : B; g.fillStyle = '#000'; g.fillRect(x, y, w, hh);
        if (vy) g.drawImage(c, x, y + (hh - hh * k) / 2, w, hh * k); else g.drawImage(c, x + (w - w * k) / 2, y, w * k, hh); break; }
      case 'gallery': {
        fillBlack(); const bump = t < 0.25 ? easeIO(t / 0.25) : t > 0.75 ? easeIO((1 - t) / 0.25) : 1, sc = 1 - 0.32 * bump, u = easeIO(clamp((t - 0.2) / 0.6, 0, 1));
        const sw = w * sc, sh = hh * sc, ty = cys - hh * 0.1 * bump - sh / 2, gap = w * 0.06;
        const put = (c, ccx) => { const lx = ccx - sw / 2; g.drawImage(c, lx, ty, sw, sh); if (bump > 0.01) { g.save(); g.globalAlpha = 0.3 * bump; g.translate(0, (ty + sh) * 2); g.scale(1, -1); g.drawImage(c, lx, ty, sw, sh); g.restore(); } };
        put(A, cxs - vx * u * (sw + gap)); put(B, cxs + vx * (1 - u) * (sw + gap));
        if (bump > 0.01) { const fl = g.createLinearGradient(0, ty + sh, 0, ty + sh * 1.5); fl.addColorStop(0, 'rgba(0,0,0,0.2)'); fl.addColorStop(1, '#000'); g.fillStyle = fl; g.fillRect(x, ty + sh, w, y + hh - ty - sh + 1); }
        break;
      }
      case 'cube': {
        fillBlack(); const ang = -sg * e * Math.PI / 2, push = S3 * 0.3 * Math.sin(Math.PI * t), pv = [0, h2];
        const T = (p) => { const q = rotP(p, ang, pv); return [q[0], q[1] + push]; };
        const fb = sg > 0 ? [[h2, 0], [h2, S3]] : [[-h2, S3], [-h2, 0]];
        card3D(g, A, r, T([-h2, 0]), T([h2, 0]), { v: V, cull: true }); card3D(g, B, r, T(fb[0]), T(fb[1]), { v: V, cull: true });
        break;
      }
      case 'doors': {
        fillBlack(); const ang = e * Math.PI / 2 * 0.92; imgS(B, 0.72 + 0.28 * e, 0, 0, 0.3 + 0.7 * e);
        card3D(g, A, r, [-h2, 0], rotP([0, 0], -ang, [-h2, 0]), { v: V, u0: 0, u1: 0.5 }); card3D(g, A, r, rotP([0, 0], ang, [h2, 0]), [h2, 0], { v: V, u0: 0.5, u1: 1 });
        break;
      }
      case 'box': {
        fillBlack(); const F = h2, ang = sg * e * Math.PI / 2, T = (p) => { const q = rotP(p, ang); return [q[0], q[1] - F]; };
        const wb = sg > 0 ? [[h2, h2], [h2, -h2]] : [[-h2, -h2], [-h2, h2]], o3 = { v: V, F, near: S3 * 0.03 };
        card3D(g, A, r, T([-h2, h2]), T([h2, h2]), o3); card3D(g, B, r, T(wb[0]), T(wb[1]), o3);
        break;
      }
      case 'comb': {
        img(A, 0, 0); const n = 10;
        for (let k = 0; k < n; k++) { const s2 = k % 2 ? 1 : -1; if (vx) { const sh = hh / n; sub(B, 0, k * sh, w, sh, x + s2 * w * (1 - e), y + k * sh, w, sh + 0.6); } else { const sw = w / n; sub(B, k * sw, 0, sw, hh, x + k * sw, y + s2 * hh * (1 - e), sw + 0.6, hh); } }
        break;
      }
      case 'zoom': { const sa = 1 + 0.35 * e, sb = 0.55 + 0.45 * e; g.globalAlpha = 1 - e; g.drawImage(A, x + (w - w * sa) / 2, y + (hh - hh * sa) / 2, w * sa, hh * sa); g.globalAlpha = e; g.drawImage(B, x + (w - w * sb) / 2, y + (hh - hh * sb) / 2, w * sb, hh * sb); g.globalAlpha = 1; break; }
      // ----- Dynamic content -----
      case 'pan': {
        fillBlack(); const sc = 1 - 0.18 * Math.sin(Math.PI * t), Lx = vx * w * 1.05, Ly = vy * hh * 1.05, sw = w * sc, sh = hh * sc;
        const put = (c, f) => g.drawImage(c, x + (w - sw) / 2 + Lx * f * sc, y + (hh - sh) / 2 + Ly * f * sc, sw, sh);
        put(A, -e); put(B, 1 - e); break;
      }
      case 'ferris': {
        fillBlack(); const R = hh * 2.4, Th = (w * 1.12) / R;
        for (const [c, th] of [[A, -vx * Th * e], [B, vx * Th * (1 - e)]]) img(c, R * Math.sin(th), R * (1 - Math.cos(th)));
        break;
      }
      case 'conveyor': {
        fillBlack(); const bump = Math.sin(Math.PI * t), rot = vx * 0.55 * Math.min(1, bump * 1.6), zz = w * 0.45 * bump, travel = w * 1.08;
        for (const [c, ox] of [[A, -vx * travel * e], [B, vx * travel * (1 - e)]]) { const [p0, p1] = cardEdges(ox, zz, w / 2, rot); card3D(g, c, r, p0, p1); }
        break;
      }
      case 'rotate': {
        fillBlack(); const ang = -sg * Math.PI * e, [p0, p1] = cardEdges(0, S3 * 0.6 * Math.sin(Math.PI * t), h2, ang);
        card3D(g, A, r, p0, p1, { v: V, cull: true }); card3D(g, B, r, p1, p0, { v: V, cull: true });
        break;
      }
      case 'window': {
        fillBlack(); const ang = e * Math.PI / 2 * 0.95;
        card3D(g, A, r, [-h2, 0], rotP([0, 0], ang, [-h2, 0]), { v: V, u0: 0, u1: 0.5 }); card3D(g, A, r, rotP([0, 0], -ang, [h2, 0]), [h2, 0], { v: V, u0: 0.5, u1: 1 });
        const k = easeIO(clamp((t - 0.25) / 0.75, 0, 1)); if (k > 0) imgS(B, 0.35 + 0.65 * k, 0, 0, k);
        break;
      }
      case 'orbit': {
        fillBlack(); const R = w * 0.9, phA = e * Math.PI / 2, phB = (1 - e) * Math.PI / 2;
        const at = (c, ph, side) => { const [p0, p1] = cardEdges(side * R * Math.sin(ph), R * (1 - Math.cos(ph)), w / 2, -side * ph * 0.9); return () => card3D(g, c, r, p0, p1, { shade: 0.35 * Math.sin(ph) }); };
        const dA = at(A, phA, -vx), dB = at(B, phB, vx); if (phA < phB) { dB(); dA(); } else { dA(); dB(); }
        break;
      }
      case 'flythrough': {
        fillBlack(); const kb = easeIO(clamp((t - 0.25) / 0.75, 0, 1)); imgS(B, 0.3 + 0.7 * kb, 0, 0, kb);
        const ka = clamp(t / 0.6, 0, 1); if (ka < 1) imgS(A, 1 + 3 * ka * ka, 0, 0, 1 - ka);
        break;
      }
      default: img(B, 0, 0);
    }
    g.restore(); g.globalAlpha = 1;
  }
  function openTransitionModal() {
    const d = S.doc; if (!d) return;
    finishInteractions('tool');
    const sl = curSlide(), i = d.slideIdx, prev = i > 0 ? d.slides[i - 1] : d.slides.length > 1 ? d.slides[d.slides.length - 1] : null;
    const st = { ...sl.trans }; let dur = sl.duration;
    // a small live preview: the slide before → this slide
    const pw = 360, ph = Math.max(60, Math.round((pw * d.h) / d.w)), prevC = mkCanvas(pw, ph), curC = mkCanvas(pw, ph);
    const fillPrev = () => { const g = prevC.getContext('2d'); g.fillStyle = '#111'; g.fillRect(0, 0, pw, ph); if (prev) g.drawImage(composeSlideFull(prev), 0, 0, pw, ph); };
    fillPrev(); { const g = curC.getContext('2d'); g.fillStyle = checkerPattern(g); g.fillRect(0, 0, pw, ph); g.drawImage(composeSlideFull(sl), 0, 0, pw, ph); }
    const pv = h('canvas', { width: pw, height: ph, class: 'ps-trans-preview' }); let raf = 0;
    const play = () => { cancelAnimationFrame(raf); TRANS_PICK.delete(curC); const t0 = performance.now(), g = pv.getContext('2d'); const step = (now) => { const t = st.type === 'none' ? 1 : (now - t0) / st.dur; g.clearRect(0, 0, pw, ph); drawTransition(g, prevC, curC, t, st, { x: 0, y: 0, w: pw, h: ph }); if (t < 1.4) raf = requestAnimationFrame(step); }; raf = requestAnimationFrame(step); };
    const grid = h('div', { class: 'ps-trans-grid' });
    const dirRow = h('div', { class: 'ps-chips' });
    const syncDir = () => { dirRow.innerHTML = ''; const dl = transDirs(st.type); dirRow.hidden = !dl; if (!dl) return; if (!dl.some((dd) => dd[0] === st.dir)) st.dir = dl[0][0]; for (const [v, label, ic] of dl) { const b = h('button', { type: 'button', class: 'ps-chip' + (st.dir === v ? ' ps-on' : '') }, icon(ic), ' ' + label); b.addEventListener('click', () => { st.dir = v; syncDir(); play(); }); dirRow.appendChild(b); } };
    for (const [gk, glabel] of TRANS_GROUPS) {
      grid.appendChild(h('div', { class: 'ps-trans-group' }, glabel));
      for (const [k, def] of Object.entries(TRANSITIONS)) {
        if (def.group !== gk) continue;
        const b = h('button', { type: 'button', class: 'ps-fx-tile' + (st.type === k ? ' ps-on' : ''), 'data-tip': def.label + '|' + def.tip }, icon(def.icon), h('span', null, def.label));
        b.addEventListener('click', () => { st.type = k; grid.querySelectorAll('.ps-fx-tile').forEach((x) => x.classList.toggle('ps-on', x === b)); syncDir(); play(); });
        grid.appendChild(b);
      }
    }
    syncDir();
    const tdurOut = h('span', { class: 'ps-ctx-val' }, (st.dur / 1000).toFixed(1) + ' s');
    const tdur = h('input', { type: 'range', min: 100, max: 3000, step: 50, value: st.dur, class: 'accent-[#8b5cf6]' });
    tdur.addEventListener('input', () => { st.dur = +tdur.value; tdurOut.textContent = (st.dur / 1000).toFixed(1) + ' s'; });
    tdur.addEventListener('change', play);
    const show = h('input', { type: 'number', min: 0.02, max: 60, step: 0.05, value: Math.round(dur) / 1000, style: 'width:90px;' });
    show.addEventListener('change', () => { dur = clamp(Math.round(+show.value * 1000) || 500, 20, 60000); show.value = dur / 1000; });
    setTimeout(() => { syncSlider(tdur); play(); }, 0);
    const save = (all) => { setSlideProps(all ? d.slides : [sl], all ? { trans: st } : { trans: st, duration: dur }, all ? 'Transition for all slides' : 'Slide transition'); cancelAnimationFrame(raf); closeModal(); toast(all ? `${TRANSITIONS[st.type].label} on every slide` : `Slide ${i + 1}: ${TRANSITIONS[st.type].label}`); };
    openModal(h('h3', null, icon('fa-wand-magic-sparkles'), ` Slide ${i + 1} — transition`),
      h('div', { class: 'ps-note' }, 'How this slide appears after the one before it (like PowerPoint). Plays in Play, Present and in exported GIFs / videos.'),
      pv, grid, dirRow,
      h('div', { class: 'ps-row' }, h('label', null, 'Speed'), tdur, tdurOut),
      h('div', { class: 'ps-row' }, h('label', null, 'Then show for'), show, h('span', { class: 'ps-note' }, 'seconds')),
      h('div', { class: 'ps-modal-actions' },
        h('button', { type: 'button', class: 'ps-btn', onclick: () => { cancelAnimationFrame(raf); closeModal(); } }, 'Cancel'),
        h('button', { type: 'button', class: 'ps-btn', onclick: play }, icon('fa-play'), ' Preview'),
        h('button', { type: 'button', class: 'ps-btn', onclick: () => save(true) }, 'Apply to all'),
        h('button', { type: 'button', class: 'ps-btn ps-primary', onclick: () => save(false) }, 'OK')));
  }
  function openTimingModal() {
    const d = S.doc; if (!d) return;
    const A = S.anim;
    const speeds = [['4 fps', 250], ['8 fps', 125], ['12 fps', 83], ['24 fps', 42], ['0.5 s', 500], ['1 s', 1000], ['2 s', 2000], ['5 s', 5000]];
    const chips = h('div', { class: 'ps-chips' });
    for (const [label, ms] of speeds) { const b = h('button', { type: 'button', class: 'ps-chip' }, label); b.addEventListener('click', () => { setSlideProps(d.slides, { duration: ms }, 'Timing for all slides'); toast(`Every slide now shows for ${fmtDur(ms)}`); }); chips.appendChild(b); }
    const num = (key, min, max) => { const inp = h('input', { type: 'number', min, max, value: A[key], style: 'width:70px;' }); inp.addEventListener('change', () => { A[key] = clamp(Math.round(+inp.value || 0), min, max); inp.value = A[key]; saveAnim(); requestRender(); }); return inp; };
    const chk = (key, label) => { const c = h('input', { type: 'checkbox', checked: !!A[key] }); c.addEventListener('change', () => { A[key] = c.checked; saveAnim(); renderSlides(); requestRender(); }); return h('label', { class: 'ps-check' }, c, ' ' + label); };
    const op = h('input', { type: 'range', min: 5, max: 80, value: A.onionOpacity, class: 'accent-[#8b5cf6]' }), opv = h('span', { class: 'ps-ctx-val' }, A.onionOpacity + '%');
    op.addEventListener('input', () => { A.onionOpacity = +op.value; opv.textContent = op.value + '%'; saveAnim(); requestRender(); });
    setTimeout(() => syncSlider(op), 0);
    openModal(h('h3', null, icon('fa-stopwatch'), ' Timing & onion skin'),
      h('div', { class: 'ps-card-title' }, 'Speed of every slide'), chips,
      h('div', { class: 'ps-note' }, 'fps = frames per second, for animations. Seconds are for slideshows. Each slide can also have its own time (double-click it).'),
      chk('loop', 'Loop — start again after the last slide'),
      h('div', { class: 'ps-card-title' }, 'Onion skin'),
      chk('onion', 'Show onion skin while drawing'),
      h('div', { class: 'ps-row' }, h('label', null, 'Slides before'), num('before', 0, 5), h('label', { style: 'min-width:0;margin-left:10px;' }, 'after'), num('after', 0, 5)),
      h('div', { class: 'ps-row' }, h('label', null, 'Strength'), op, opv),
      chk('onionTint', 'Color them (red = before, green = after)'),
      chk('onionSkipBg', 'Leave out the bottom (Background) layer'),
      h('div', { class: 'ps-modal-actions' }, h('button', { type: 'button', class: 'ps-btn ps-primary', onclick: closeModal }, 'Done')));
  }
  function saveAnim() { try { localStorage.setItem('ctsPaintAnim', JSON.stringify(S.anim)); } catch (e) { /* ignore */ } markDirty(); }
  function toggleOnion() {
    S.anim.onion = !S.anim.onion; saveAnim(); renderSlides(); requestRender();
    if (S.anim.onion && S.doc.slides.length < 2) toast('Onion skin is on — add a slide (Duplicate slide) to see the ghost of this one');
    else toast(S.anim.onion ? 'Onion skin on — red = slide before, green = slide after' : 'Onion skin off');
  }

  // ---- Player: Play (animation, with timings) and Present (PowerPoint slideshow, click for next) ----
  const PL = { on: false, auto: false, idx: 0, from: -1, t0: 0, frames: null, raf: 0, fsBefore: null };
  function slideFrame(sl, w, hh, bg) { // one slide as its own picture at a given size
    const c = mkCanvas(w, hh), g = c.getContext('2d');
    if (bg) { g.fillStyle = bg; g.fillRect(0, 0, w, hh); }
    g.imageSmoothingQuality = 'high'; g.drawImage(composeSlideFull(sl), 0, 0, w, hh); return c;
  }
  async function openPlayer(startIdx, auto, present) {
    const d = S.doc; if (!d) return;
    finishInteractions('tool'); discardPreview(); closePicker(); syncSlide();
    PL.fsBefore = null;
    if (present && window.psFullscreen) { try { const was = await window.psFullscreen.get(); if (!was) { PL.fsBefore = false; await window.psFullscreen.set(true); } } catch (e) { /* ignore */ } }
    E.player.hidden = false; E.player.classList.toggle('ps-present', !!present);
    await new Promise((r) => requestAnimationFrame(r));
    const cv = E.playerCanvas, r = cv.getBoundingClientRect(), dpr = window.devicePixelRatio || 1;
    cv.width = Math.max(1, Math.round(r.width * dpr)); cv.height = Math.max(1, Math.round(r.height * dpr));
    const k = Math.min(cv.width / d.w, cv.height / d.h, 1.5), fw = Math.max(1, Math.round(d.w * k)), fh = Math.max(1, Math.round(d.h * k));
    PL.rect = { x: Math.round((cv.width - fw) / 2), y: Math.round((cv.height - fh) / 2), w: fw, h: fh };
    PL.frames = d.slides.map((sl) => slideFrame(sl, fw, fh, d.kind === 'decal' ? null : '#ffffff'));
    Object.assign(PL, { on: true, auto: !!auto, present: !!present, idx: clamp(startIdx, 0, d.slides.length - 1), from: -1, t0: performance.now() });
    $('psPlLoop').checked = !!S.anim.loop; syncPlayerUI();
    cancelAnimationFrame(PL.raf); PL.raf = requestAnimationFrame(playerTick);
  }
  function syncPlayerUI() {
    const d = S.doc; $('psPlInfo').textContent = `${PL.idx + 1} / ${d.slides.length}`;
    const b = $('psPlPlay'); b.innerHTML = ''; b.appendChild(icon(PL.auto ? 'fa-pause' : 'fa-play'));
  }
  function playerTick(now) {
    if (!PL.on) return;
    const d = S.doc, sl = d.slides[PL.idx], g = E.playerCanvas.getContext('2d'), r = PL.rect;
    const tr = sl.trans, tdur = PL.from >= 0 && tr.type !== 'none' ? tr.dur : 0, el = now - PL.t0;
    g.setTransform(1, 0, 0, 1, 0, 0); g.fillStyle = '#000'; g.fillRect(0, 0, E.playerCanvas.width, E.playerCanvas.height);
    if (d.kind === 'decal') { g.fillStyle = checkerPattern(g); g.fillRect(r.x, r.y, r.w, r.h); }
    drawTransition(g, PL.from >= 0 ? PL.frames[PL.from] : null, PL.frames[PL.idx], tdur ? el / tdur : 1, tr, r);
    if (PL.auto && el >= tdur + sl.duration) playerGo(PL.idx + 1, true);
    PL.raf = requestAnimationFrame(playerTick);
  }
  function playerGo(i, animate) {
    const n = S.doc.slides.length;
    if (i >= n) { if (S.anim.loop) i = 0; else { PL.auto = false; syncPlayerUI(); return; } }
    if (i < 0) i = S.anim.loop ? n - 1 : 0;
    if (i === PL.idx && !animate) return;
    PL.from = animate && i !== PL.idx ? PL.idx : -1; PL.idx = i; PL.t0 = performance.now(); syncPlayerUI();
  }
  async function closePlayer() {
    if (!PL.on) return;
    PL.on = false; cancelAnimationFrame(PL.raf); PL.frames = null; E.player.hidden = true;
    if (PL.fsBefore === false && window.psFullscreen) { try { await window.psFullscreen.set(false); } catch (e) { /* ignore */ } }
    gotoSlide(PL.idx); // like PowerPoint: you land on the slide where you stopped
  }
  function playerKey(e) {
    const k = e.key;
    if (k === 'Escape') closePlayer();
    else if (k === 'ArrowRight' || k === 'ArrowDown' || k === 'PageDown' || k === ' ' || k === 'Enter' || k === 'n') { PL.auto = false; playerGo(PL.idx + 1, true); }
    else if (k === 'ArrowLeft' || k === 'ArrowUp' || k === 'PageUp' || k === 'Backspace') { PL.auto = false; playerGo(PL.idx - 1, false); }
    else if (k === 'Home') playerGo(0, false); else if (k === 'End') playerGo(S.doc.slides.length - 1, false);
    else if (k === 'p' || k === 'k') { PL.auto = !PL.auto; PL.t0 = performance.now(); syncPlayerUI(); }
    else return;
    e.preventDefault();
  }
  function bindPlayer() {
    E.player = $('psPlayer'); E.playerCanvas = $('psPlayerCanvas');
    E.playerCanvas.addEventListener('click', () => { PL.auto = false; playerGo(PL.idx + 1, true); });
    E.playerCanvas.addEventListener('contextmenu', (e) => { e.preventDefault(); PL.auto = false; playerGo(PL.idx - 1, false); });
    $('psPlPrev').addEventListener('click', () => { PL.auto = false; playerGo(PL.idx - 1, false); });
    $('psPlNext').addEventListener('click', () => { PL.auto = false; playerGo(PL.idx + 1, true); });
    $('psPlPlay').addEventListener('click', () => { PL.auto = !PL.auto; PL.t0 = performance.now(); if (PL.auto && PL.idx === S.doc.slides.length - 1 && !S.anim.loop) playerGo(0, false); syncPlayerUI(); });
    $('psPlLoop').addEventListener('change', (e) => { S.anim.loop = e.target.checked; saveAnim(); });
    $('psPlClose').addEventListener('click', closePlayer);
    window.addEventListener('resize', () => { if (PL.on) { const keep = { idx: PL.idx, auto: PL.auto, present: PL.present }; PL.on = false; cancelAnimationFrame(PL.raf); openPlayer(keep.idx, keep.auto, false).then(() => { PL.present = keep.present; }); } });
  }

  // ---- Export animation: GIF, video (WebM / MP4) and sprite sheets ----
  // The timeline as a list of steps: a transition between two slides, or a slide held still.
  function animTimeline(withTrans) {
    const d = S.doc, n = d.slides.length, steps = [];
    d.slides.forEach((sl, i) => {
      if (withTrans && i > 0 && sl.trans.type !== 'none') steps.push({ kind: 'trans', a: i - 1, b: i, tr: sl.trans, ms: sl.trans.dur });
      steps.push({ kind: 'hold', b: i, ms: sl.duration });
    });
    if (withTrans && S.anim.loop && n > 1 && d.slides[0].trans.type !== 'none') steps.push({ kind: 'trans', a: n - 1, b: 0, tr: d.slides[0].trans, ms: d.slides[0].trans.dur, wrap: true });
    return steps;
  }
  // keeps just a few slide pictures in memory while exporting
  function frameCache(w, hh, bg) {
    const m = new Map();
    return (i) => { if (m.has(i)) return m.get(i); if (m.size >= 3) m.delete(m.keys().next().value); const c = slideFrame(S.doc.slides[i], w, hh, bg); m.set(i, c); return c; };
  }
  // ---- a small GIF89a encoder (median-cut colors + LZW), so GIFs work offline ----
  function gifPalette(px, transparent) {
    const n = px.length / 4, step = Math.max(1, Math.floor(n / 60000)), pts = [];
    for (let i = 0; i < n; i += step) { const k = i * 4; if (transparent && px[k + 3] < 128) continue; pts.push((px[k] << 16) | (px[k + 1] << 8) | px[k + 2]); }
    const maxColors = transparent ? 255 : 256;
    let boxes = [pts.length ? pts : [0]];
    const range = (b) => { let r0 = 255, r1 = 0, g0 = 255, g1 = 0, b0 = 255, b1 = 0; for (const c of b) { const r = c >> 16, g = (c >> 8) & 255, bl = c & 255; if (r < r0) r0 = r; if (r > r1) r1 = r; if (g < g0) g0 = g; if (g > g1) g1 = g; if (bl < b0) b0 = bl; if (bl > b1) b1 = bl; } return [r1 - r0, g1 - g0, b1 - b0]; };
    while (boxes.length < maxColors) {
      let bi = -1, best = 0, ch = 0;
      boxes.forEach((b, i) => { if (b.length < 2) return; const rg = range(b), m = Math.max(...rg); const score = m * Math.sqrt(b.length); if (score > best) { best = score; bi = i; ch = rg.indexOf(m); } });
      if (bi < 0 || best === 0) break;
      const b = boxes[bi], sh = ch === 0 ? 16 : ch === 1 ? 8 : 0;
      b.sort((p, q) => ((p >> sh) & 255) - ((q >> sh) & 255));
      const mid = b.length >> 1; boxes.splice(bi, 1, b.slice(0, mid), b.slice(mid));
    }
    const pal = boxes.map((b) => { let r = 0, g = 0, bl = 0; for (const c of b) { r += c >> 16; g += (c >> 8) & 255; bl += c & 255; } const k = b.length || 1; return [Math.round(r / k), Math.round(g / k), Math.round(bl / k)]; });
    return pal;
  }
  function gifIndex(px, pal, transparent) {
    const n = px.length / 4, out = new Uint8Array(n), cache = new Int16Array(32768).fill(-1), tIdx = pal.length;
    for (let i = 0; i < n; i++) {
      const k = i * 4;
      if (transparent && px[k + 3] < 128) { out[i] = tIdx; continue; }
      const key = ((px[k] >> 3) << 10) | ((px[k + 1] >> 3) << 5) | (px[k + 2] >> 3);
      let v = cache[key];
      if (v < 0) {
        const r = px[k], g = px[k + 1], b = px[k + 2]; let bd = Infinity;
        for (let j = 0; j < pal.length; j++) { const p = pal[j], dd = (p[0] - r) * (p[0] - r) * 2 + (p[1] - g) * (p[1] - g) * 4 + (p[2] - b) * (p[2] - b) * 3; if (dd < bd) { bd = dd; v = j; } }
        cache[key] = v;
      }
      out[i] = v;
    }
    return out;
  }
  function lzwEncode(out, idx, minCode) {
    out.push(minCode);
    const clear = 1 << minCode, eoi = clear + 1; let next = eoi + 1, size = minCode + 1, cur = 0, shift = 0, block = [];
    const flush = () => { if (block.length) { out.push(block.length, ...block); block = []; } };
    const emit = (c) => { cur |= c << shift; shift += size; while (shift >= 8) { block.push(cur & 255); cur >>>= 8; shift -= 8; if (block.length === 255) flush(); } };
    let table = new Map(); emit(clear);
    let prefix = idx[0];
    for (let i = 1; i < idx.length; i++) {
      const k = idx[i], key = prefix * 256 + k, c = table.get(key);
      if (c !== undefined) { prefix = c; continue; }
      emit(prefix);
      if (next < 4096) { table.set(key, next++); if (next > (1 << size) && size < 12) size++; }
      else { emit(clear); table = new Map(); next = eoi + 1; size = minCode + 1; }
      prefix = k;
    }
    emit(prefix); emit(eoi);
    if (shift > 0) { block.push(cur & 255); if (block.length === 255) flush(); }
    flush(); out.push(0);
  }
  function gifEncode(frames, w, hh, loop, transparent) {
    const out = [], str = (t) => { for (let i = 0; i < t.length; i++) out.push(t.charCodeAt(i)); }, u16 = (v) => out.push(v & 255, (v >> 8) & 255);
    str('GIF89a'); u16(w); u16(hh); out.push(0x70, 0, 0); // no global palette
    if (loop) { out.push(0x21, 0xff, 11); str('NETSCAPE2.0'); out.push(3, 1); u16(0); out.push(0); }
    for (const f of frames) {
      const pal = f.pal, tIdx = pal.length;
      out.push(0x21, 0xf9, 4, (transparent ? 2 << 2 : 1 << 2) | (transparent ? 1 : 0)); u16(Math.max(2, Math.round(f.delay / 10))); out.push(transparent ? tIdx : 0, 0);
      out.push(0x2c); u16(0); u16(0); u16(w); u16(hh); out.push(0x80 | 7); // local palette, 256 entries
      for (let j = 0; j < 256; j++) { const p = pal[j] || [0, 0, 0]; out.push(p[0], p[1], p[2]); }
      lzwEncode(out, f.idx, 8);
    }
    out.push(0x3b);
    return new Uint8Array(out);
  }
  const bytesToDataUrl = (bytes, mime) => new Promise((res) => { const rd = new FileReader(); rd.onload = () => res(rd.result); rd.readAsDataURL(new Blob([bytes], { type: mime })); });
  function progressModal(title) {
    const bar = h('div', { class: 'ps-progress' }, h('div', { class: 'ps-progress-fill' })), msg = h('div', { class: 'ps-note' }, 'Starting…');
    let cancelled = false;
    openModal(h('h3', null, title), msg, bar, h('div', { class: 'ps-modal-actions' }, h('button', { type: 'button', class: 'ps-btn', onclick: () => { cancelled = true; } }, 'Cancel')));
    return { set(t, text) { bar.firstChild.style.width = Math.round(clamp(t, 0, 1) * 100) + '%'; if (text) msg.textContent = text; }, get cancelled() { return cancelled; } };
  }
  async function exportGif(scale, withTrans, name) {
    const d = S.doc, w = Math.max(1, Math.round(d.w * scale)), hh = Math.max(1, Math.round(d.h * scale)), transparent = d.kind === 'decal';
    const steps = animTimeline(withTrans), get = frameCache(w, hh, transparent ? null : '#ffffff'), fps = 20, frames = [];
    const work2 = mkCanvas(w, hh), wg = work2.getContext('2d', { willReadFrequently: true });
    let total = 0; for (const st of steps) total += st.kind === 'hold' ? 1 : Math.max(1, Math.round((st.ms / 1000) * fps));
    const pm = progressModal('Making your GIF…'); let done = 0;
    for (const st of steps) {
      const count = st.kind === 'hold' ? 1 : Math.max(1, Math.round((st.ms / 1000) * fps));
      for (let f = 0; f < count; f++) {
        if (pm.cancelled) { closeModal(); toast('GIF cancelled'); return; }
        wg.globalAlpha = 1; wg.globalCompositeOperation = 'source-over'; wg.clearRect(0, 0, w, hh);
        if (st.kind === 'hold') wg.drawImage(get(st.b), 0, 0);
        else drawTransition(wg, get(st.a), get(st.b), (f + 1) / (count + 1), st.tr, { x: 0, y: 0, w, h: hh });
        const px = wg.getImageData(0, 0, w, hh).data, pal = gifPalette(px, transparent);
        frames.push({ pal, idx: gifIndex(px, pal, transparent), delay: st.kind === 'hold' ? st.ms : st.ms / count });
        done++; pm.set(done / total, `Frame ${done} of ${total}`);
        await new Promise((r) => setTimeout(r, 0));
      }
    }
    pm.set(1, 'Saving…');
    const bytes = gifEncode(frames, w, hh, S.anim.loop, transparent);
    closeModal();
    await saveToDisk(await bytesToDataUrl(bytes, 'image/gif'), name + '.gif', true);
  }
  function videoMime(kind) {
    const MR = window.MediaRecorder; if (!MR) return null;
    const list = kind === 'mp4' ? ['video/mp4;codecs=avc1.42E01E', 'video/mp4;codecs=avc1', 'video/mp4'] : ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'];
    return list.find((m) => { try { return MR.isTypeSupported(m); } catch (e) { return false; } }) || null;
  }
  async function exportVideo(kind, scale, withTrans, name) {
    const d = S.doc, mime = videoMime(kind);
    if (!mime) { toast(kind === 'mp4' ? 'MP4 recording is not available here — try WebM' : 'Video recording is not available here — try GIF'); return; }
    let w = Math.round(d.w * scale), hh = Math.round(d.h * scale); w += w % 2; hh += hh % 2; // video sizes must be even
    const steps = animTimeline(withTrans), get = frameCache(w, hh, '#ffffff'), c = mkCanvas(w, hh), g = c.getContext('2d');
    let total = 0; for (const st of steps) total += st.ms;
    if (!S.anim.loop || true) total += 0;
    const stream = c.captureStream(30), rec = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: Math.min(16e6, Math.max(2e6, w * hh * 6)) }), chunks = [];
    rec.ondataavailable = (e) => { if (e.data && e.data.size) chunks.push(e.data); };
    const stopped = new Promise((r) => { rec.onstop = r; });
    const pm = progressModal(`Recording the ${kind.toUpperCase()} video…`);
    const drawAt = (ms) => {
      let acc = 0;
      for (const st of steps) {
        if (ms < acc + st.ms || st === steps[steps.length - 1]) {
          g.fillStyle = '#ffffff'; g.fillRect(0, 0, w, hh);
          if (st.kind === 'hold') g.drawImage(get(st.b), 0, 0); else drawTransition(g, get(st.a), get(st.b), (ms - acc) / st.ms, st.tr, { x: 0, y: 0, w, h: hh });
          return;
        }
        acc += st.ms;
      }
    };
    drawAt(0); rec.start(200);
    const t0 = performance.now();
    await new Promise((resolve) => {
      const tick = () => {
        const el = performance.now() - t0;
        if (pm.cancelled || el >= total) { drawAt(total - 1); resolve(); return; }
        drawAt(el); pm.set(el / total, `${(el / 1000).toFixed(1)} of ${(total / 1000).toFixed(1)} seconds (it records in real time)`);
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });
    await new Promise((r) => setTimeout(r, 120));
    rec.stop(); await stopped; stream.getTracks().forEach((t) => t.stop());
    closeModal();
    if (pm.cancelled) { toast('Video cancelled'); return; }
    const blob = new Blob(chunks, { type: mime.split(';')[0] });
    await saveToDisk(await blobToDataUrl(blob), name + (kind === 'mp4' ? '.mp4' : '.webm'), true);
  }
  // Sprite sheet: every slide side by side in a grid — for Roblox flipbook animations (ImageRectOffset / ImageRectSize)
  async function exportSpriteSheet(scale, cols, name) {
    const d = S.doc, n = d.slides.length, fw = Math.max(1, Math.round(d.w * scale)), fh = Math.max(1, Math.round(d.h * scale));
    cols = clamp(cols || Math.ceil(Math.sqrt(n)), 1, n); const rows = Math.ceil(n / cols);
    if (fw * cols > 8192 || fh * rows > 8192) { toast(`That sheet would be ${fw * cols} × ${fh * rows} px — too big. Pick a smaller size.`); return; }
    const c = mkCanvas(fw * cols, fh * rows), g = c.getContext('2d'); g.imageSmoothingQuality = 'high';
    d.slides.forEach((sl, i) => g.drawImage(composeSlideFull(sl), (i % cols) * fw, Math.floor(i / cols) * fh, fw, fh));
    const ok = await saveToDisk(c.toDataURL('image/png'), name + '_sheet.png', true);
    if (ok) toast(`Sprite sheet: ${n} frames, ${cols} × ${rows} grid, each frame ${fw} × ${fh} px (sheet ${fw * cols} × ${fh * rows})`);
  }
  function openAnimExport() {
    const d = S.doc; if (!d) return;
    finishInteractions('tool'); syncSlide();
    const n = d.slides.length;
    const nameIn = h('input', { type: 'text', value: safeName(d.name), style: 'width:100%;' });
    const fmt = h('select', { style: 'width:100%;' },
      h('option', { value: 'gif' }, 'GIF — plays everywhere, loops (best for short animations)'),
      h('option', { value: 'webm' }, 'Video (WebM) — smooth, small file'),
      videoMime('mp4') ? h('option', { value: 'mp4' }, 'Video (MP4) — for phones, TikTok, YouTube') : null,
      h('option', { value: 'sheet' }, 'Sprite sheet PNG — all slides in a grid (Roblox flipbook)'));
    const size = h('select', { style: 'width:100%;' }, ...[1, 0.5, 0.25].map((k) => h('option', { value: k }, `${Math.round(k * 100)}%  (${Math.round(d.w * k)} × ${Math.round(d.h * k)})`)));
    size.value = d.w * d.h > 800000 ? '0.5' : '1';
    const trans = h('input', { type: 'checkbox', checked: d.slides.some((sl) => sl.trans.type !== 'none') });
    const cols = h('input', { type: 'number', min: 1, max: n, value: Math.ceil(Math.sqrt(n)), style: 'width:80px;' });
    const transRow = h('label', { class: 'ps-check' }, trans, ' Include transitions'), colsRow = h('label', { class: 'ps-field' }, 'Columns in the grid', cols);
    let total = 0; for (const st of animTimeline(true)) total += st.ms;
    const note = h('div', { class: 'ps-note' });
    const sync = () => { const f = fmt.value; transRow.hidden = f === 'sheet'; colsRow.hidden = f !== 'sheet';
      note.textContent = f === 'sheet' ? `${n} frame${n === 1 ? '' : 's'} in one PNG. In Roblox, show one frame at a time with ImageRectSize and ImageRectOffset.` : f === 'gif' ? `${n} slide${n === 1 ? '' : 's'}, about ${(total / 1000).toFixed(1)} s${S.anim.loop ? ', loops forever' : ''}. Big GIFs take a moment to make.` : `About ${(total / 1000).toFixed(1)} s long. Recording happens in real time.`; };
    fmt.addEventListener('change', sync); sync();
    const go = h('button', { type: 'button', class: 'ps-btn ps-primary' }, icon('fa-file-export'), ' Export');
    go.addEventListener('click', async () => {
      const name = safeName(nameIn.value || d.name), f = fmt.value, k = parseFloat(size.value); closeModal();
      try {
        if (f === 'gif') await exportGif(k, trans.checked, name);
        else if (f === 'sheet') await exportSpriteSheet(k, +cols.value, name);
        else await exportVideo(f, k, trans.checked, name);
      } catch (e) { closeModal(); toast('Export failed: ' + (e.message || e)); }
    });
    openModal(h('h3', null, icon('fa-file-video'), ' Export animation'),
      h('label', { class: 'ps-field' }, 'File name', nameIn), h('label', { class: 'ps-field' }, 'Save as', fmt), h('label', { class: 'ps-field' }, 'Size', size), transRow, colsRow, note,
      h('div', { class: 'ps-modal-actions' }, h('button', { type: 'button', class: 'ps-btn', onclick: closeModal }, 'Cancel'), go));
  }
  function bindSlides() {
    E.slides = $('psSlides'); E.slideList = $('psSlideList');
    try { const a = JSON.parse(localStorage.getItem('ctsPaintAnim') || 'null'); if (a && typeof a === 'object') for (const k of Object.keys(S.anim)) if (typeof a[k] === typeof S.anim[k]) S.anim[k] = a[k]; } catch (e) { /* ignore */ }
    $('psSlidesBtn').addEventListener('click', () => toggleSlides());
    $('psSlidesHide').addEventListener('click', () => toggleSlides(false));
    $('psPlayBtn').addEventListener('click', () => { if (S.doc) openPlayer(S.doc.slides.length > 1 ? S.doc.slideIdx : 0, true, false); });
    $('psPresentBtn').addEventListener('click', () => { if (S.doc) openPlayer(0, false, true); });
    $('psTransBtn').addEventListener('click', openTransitionModal);
    $('psOnionBtn').addEventListener('click', toggleOnion);
    $('psTimingBtn').addEventListener('click', openTimingModal);
    $('psAnimExportBtn').addEventListener('click', openAnimExport);
    // scroll the strip sideways with the mouse wheel
    E.slideList.addEventListener('wheel', (e) => { if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) { E.slideList.scrollLeft += e.deltaY; e.preventDefault(); } }, { passive: false });
    bindPlayer();
  }

  // ------------------------------------------------------------------
  // Navigator & Reference window
  // ------------------------------------------------------------------
  const NAV = { tab: 'nav', last: 0, drag: false, gray: false, t: 0 };
  function refWinOpen() { return E.refWin && !E.refWin.hidden; }
  function toggleRefWin(on) {
    if (!E.refWin) return;
    E.refWin.hidden = on == null ? !E.refWin.hidden : !on;
    $('psRefBtn').classList.toggle('ps-on', !E.refWin.hidden);
    try { localStorage.setItem('ctsPaintRefWin', E.refWin.hidden ? '0' : '1'); } catch (e) { /* ignore */ }
    if (!E.refWin.hidden) { syncNavZoom(); drawNavigator(true); }
  }
  // the visible part of the canvas, as 4 corners in picture pixels (works with a turned or mirrored view)
  function viewQuad() {
    const r = R.view.getBoundingClientRect(), cx = r.width / 2, cy = r.height / 2, c = Math.cos(-(S.view.rot || 0)), s2 = Math.sin(-(S.view.rot || 0));
    return [[0, 0], [r.width, 0], [r.width, r.height], [0, r.height]].map(([sx, sy]) => {
      if (S.viewMirror) sx = r.width - sx;
      const dx = sx - cx, dy = sy - cy, vx = cx + dx * c - dy * s2, vy = cy + dx * s2 + dy * c;
      return [(vx - S.view.panX) / S.view.zoom, (vy - S.view.panY) / S.view.zoom];
    });
  }
  function navLayout() {
    const cv = E.navCanvas, d = S.doc, bw = Math.max(120, Math.round(cv.clientWidth || 220)), dpr = window.devicePixelRatio || 1;
    const sc = bw / d.w, bh = Math.max(40, Math.round(d.h * sc));
    if (cv.width !== Math.round(bw * dpr) || cv.height !== Math.round(bh * dpr)) { cv.width = Math.round(bw * dpr); cv.height = Math.round(bh * dpr); cv.style.height = bh + 'px'; }
    return { sc, bw, bh, dpr };
  }
  function drawNavigator(force) {
    if (!refWinOpen() || NAV.tab !== 'nav' || !S.doc || !W.comp) return;
    const now = performance.now();
    if (!force && now - NAV.last < 120) { if (!NAV.t) NAV.t = setTimeout(() => { NAV.t = 0; drawNavigator(true); }, 130); return; }
    NAV.last = now;
    const { sc, bw, bh, dpr } = navLayout(), g = E.navCanvas.getContext('2d');
    g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, bw, bh);
    g.fillStyle = checkerPattern(g); g.fillRect(0, 0, bw, bh);
    g.imageSmoothingQuality = 'medium'; g.drawImage(W.comp, 0, 0, bw, bh);
    const q = viewQuad();
    g.beginPath(); q.forEach(([x, y], i) => (i ? g.lineTo(x * sc, y * sc) : g.moveTo(x * sc, y * sc))); g.closePath();
    g.lineWidth = 3; g.strokeStyle = 'rgba(0,0,0,.55)'; g.stroke(); g.lineWidth = 1.5; g.strokeStyle = '#a78bfa'; g.stroke();
  }
  function navJump(e) {
    const r = E.navCanvas.getBoundingClientRect(), d = S.doc, x = ((e.clientX - r.left) / r.width) * d.w, y = ((e.clientY - r.top) / r.height) * d.h;
    S.view.panX = R.cw / 2 - x * S.view.zoom; S.view.panY = R.ch / 2 - y * S.view.zoom; requestRender(); drawNavigator(true);
  }
  const NAV_MIN = Math.log(0.05), NAV_MAX = Math.log(16);
  function syncNavZoom() { const z = $('psNavZoom'); if (z && S.doc) { z.value = Math.round(((Math.log(S.view.zoom) - NAV_MIN) / (NAV_MAX - NAV_MIN)) * 100); syncSlider(z); } }
  function setRefImage(src) {
    const img = $('psRefImg'); img.src = src; img.hidden = false; $('psRefEmpty').hidden = true;
    NAV.refCanvas = null;
    img.onload = () => { const c = mkCanvas(img.naturalWidth, img.naturalHeight); c.getContext('2d', { willReadFrequently: true }).drawImage(img, 0, 0); NAV.refCanvas = c; };
    setRefTab('ref');
  }
  function setRefTab(t) {
    NAV.tab = t;
    E.refWin.querySelectorAll('[data-ps-rtab]').forEach((b) => b.classList.toggle('ps-on', b.dataset.psRtab === t));
    E.refWin.querySelectorAll('[data-ps-rpage]').forEach((p) => { p.hidden = p.dataset.psRpage !== t; });
    if (t === 'nav') { syncNavZoom(); drawNavigator(true); }
  }
  function bindRefWin() {
    E.refWin = $('psRefWin'); E.navCanvas = $('psNavCanvas');
    $('psRefBtn').addEventListener('click', () => toggleRefWin());
    $('psRefClose').addEventListener('click', () => toggleRefWin(false));
    E.refWin.querySelectorAll('[data-ps-rtab]').forEach((b) => b.addEventListener('click', () => setRefTab(b.dataset.psRtab)));
    E.navCanvas.addEventListener('pointerdown', (e) => { if (!S.doc) return; NAV.drag = true; E.navCanvas.setPointerCapture(e.pointerId); navJump(e); });
    E.navCanvas.addEventListener('pointermove', (e) => { if (NAV.drag) navJump(e); });
    ['pointerup', 'pointercancel'].forEach((ev) => E.navCanvas.addEventListener(ev, () => { NAV.drag = false; }));
    $('psNavZoom').addEventListener('input', (e) => { if (!S.doc) return; zoomAt(R.cw / 2, R.ch / 2, Math.exp(NAV_MIN + (+e.target.value / 100) * (NAV_MAX - NAV_MIN))); });
    $('psNavIn').addEventListener('click', () => { zoomStep(1); syncNavZoom(); });
    $('psNavOut').addEventListener('click', () => { zoomStep(-1); syncNavZoom(); });
    $('psRefOpen').addEventListener('click', () => $('psRefFile').click());
    $('psRefFile').addEventListener('change', (e) => { const f = e.target.files[0]; e.target.value = ''; if (!f) return; const rd = new FileReader(); rd.onload = () => setRefImage(rd.result); rd.readAsDataURL(f); });
    $('psRefCanvas').addEventListener('click', () => { if (!S.doc) return; setRefImage(flatten(Math.min(1, 1200 / Math.max(S.doc.w, S.doc.h))).toDataURL('image/png')); toast('A copy of your canvas is now in the reference window'); });
    $('psRefGray').addEventListener('click', () => { NAV.gray = !NAV.gray; $('psRefImg').style.filter = NAV.gray ? 'grayscale(1)' : ''; $('psRefGray').classList.toggle('ps-on', NAV.gray); });
    $('psRefImg').addEventListener('click', (e) => { // pick a color from the reference
      const img = e.target, c = NAV.refCanvas; if (!c) return;
      const r = img.getBoundingClientRect(), x = Math.floor(((e.clientX - r.left) / r.width) * c.width), y = Math.floor(((e.clientY - r.top) / r.height) * c.height);
      try { const px = c.getContext('2d', { willReadFrequently: true }).getImageData(clamp(x, 0, c.width - 1), clamp(y, 0, c.height - 1), 1, 1).data; if (px[3] < 10) return; const hex = rgbToHex(px[0], px[1], px[2]); setColor(hex, true); addRecent(hex); toast('Color picked from the reference: ' + hex.toUpperCase()); } catch (er) { /* ignore */ }
    });
    $('psRefWrap').addEventListener('paste', (e) => e.stopPropagation());
    // drag the window by its header
    const head = $('psRefHead'); let dr = null;
    head.addEventListener('pointerdown', (e) => { if (e.target.closest('button')) return; const r = E.refWin.getBoundingClientRect(), pr = E.stage.getBoundingClientRect(); dr = { dx: e.clientX - r.left, dy: e.clientY - r.top, pr }; head.setPointerCapture(e.pointerId); });
    head.addEventListener('pointermove', (e) => {
      if (!dr) return; const w = E.refWin.offsetWidth, hh = E.refWin.offsetHeight;
      E.refWin.style.left = clamp(e.clientX - dr.pr.left - dr.dx, 0, dr.pr.width - w) + 'px'; E.refWin.style.top = clamp(e.clientY - dr.pr.top - dr.dy, 0, dr.pr.height - hh) + 'px'; E.refWin.style.right = 'auto';
    });
    ['pointerup', 'pointercancel'].forEach((ev) => head.addEventListener(ev, () => { dr = null; }));
    try { new ResizeObserver(() => drawNavigator(true)).observe(E.refWin); } catch (e) { /* ignore */ }
    try { if (localStorage.getItem('ctsPaintRefWin') === '1') toggleRefWin(true); } catch (e) { /* ignore */ }
  }

  // ------------------------------------------------------------------
  // Toast, tooltip, modal, menus
  // ------------------------------------------------------------------
  let toastT = 0;
  function toast(msg) {
    const el = E.editor && E.editor.hidden && E.startToast ? E.startToast : E.toast;
    if (!el) return;
    [E.toast, E.startToast].forEach((t) => t && t !== el && t.classList.remove('ps-show'));
    el.textContent = msg; el.classList.add('ps-show');
    clearTimeout(toastT); toastT = setTimeout(() => el.classList.remove('ps-show'), 2600);
  }
  let tipT = 0, tipEl = null;
  function bindTooltips() {
    E.panel.addEventListener('mouseover', (e) => {
      const el = e.target.closest && e.target.closest('[data-tip]');
      if (!el || el === tipEl) return;
      tipEl = el; clearTimeout(tipT); E.tip.hidden = true;
      tipT = setTimeout(() => {
        if (tipEl !== el || !document.body.contains(el)) return;
        const [title, desc] = String(el.getAttribute('data-tip')).split('|');
        E.tip.innerHTML = ''; E.tip.appendChild(desc ? h('b', null, title) : document.createTextNode(title)); if (desc) E.tip.appendChild(document.createTextNode(desc));
        E.tip.hidden = false;
        const r = el.getBoundingClientRect(), tw = E.tip.offsetWidth, th = E.tip.offsetHeight;
        let left = r.left + r.width / 2 - tw / 2, top = r.bottom + 8;
        if (r.left < 120 && r.width < 100) { left = r.right + 8; top = r.top + r.height / 2 - th / 2; }
        if (top + th > window.innerHeight - 6) top = r.top - th - 8;
        E.tip.style.left = clamp(left, 6, window.innerWidth - tw - 6) + 'px'; E.tip.style.top = clamp(top, 6, window.innerHeight - th - 6) + 'px';
      }, 500);
    });
    E.panel.addEventListener('mouseout', (e) => {
      if (!tipEl) return;
      if (e.relatedTarget && tipEl.contains(e.relatedTarget)) return;
      tipEl = null; clearTimeout(tipT); E.tip.hidden = true;
    });
    E.panel.addEventListener('pointerdown', () => { tipEl = null; clearTimeout(tipT); E.tip.hidden = true; }, true);
  }
  function openModal(...kids) { E.modal.innerHTML = ''; kids.forEach((k) => k && E.modal.appendChild(k)); E.modalBack.hidden = false; }
  function closeModal() { E.modalBack.hidden = true; E.modal.innerHTML = ''; }
  const modalOpen = () => E.modalBack && !E.modalBack.hidden;
  const SIZE_PRESETS = [
    ['3840×2160', '4K Ultra HD (16:9)', 3840, 2160], ['2560×1440', 'QHD (16:9)', 2560, 1440], ['1920×1080', 'Full HD (16:9)', 1920, 1080],
    ['1280×720', 'HD (16:9)', 1280, 720], ['1024×768', 'Standard (4:3)', 1024, 768], ['1080×1080', 'Square post (1:1)', 1080, 1080],
    ['1080×1350', 'Portrait post (4:5)', 1080, 1350], ['1080×1920', 'Phone / story (9:16)', 1080, 1920], ['1024×1024', 'Square 1024', 1024, 1024],
    ['512×512', 'Icon 512', 512, 512], ['256×256', 'Icon 256', 256, 256],
  ];
  function openResizeModal() {
    if (E.moreMenu) E.moreMenu.hidden = true;
    const d = S.doc; if (!d) return;
    finishInteractions('tool');
    const num = (v, extra) => h('input', { type: 'number', min: 16, max: 4096, value: v, ...(extra || {}) });
    const wIn = num(d.w), hIn = num(d.h), pIn = h('input', { type: 'number', min: 1, max: 1000, value: 100 });
    const keep = h('input', { type: 'checkbox', checked: true });
    const preset = h('select', null, h('option', { value: '' }, `Custom (now ${d.w} × ${d.h})`),
      ...SIZE_PRESETS.map(([k, label, w, hh]) => h('option', { value: k }, `${w} × ${hh} — ${label}`)));
    const MODES = [
      ['scale', 'Stretch', 'fa-up-right-and-down-left-from-center', 'Make the drawing exactly the new size (it gets wider / taller to match)'],
      ['fit', 'Fit', 'fa-compress', 'Keep the drawing\'s shape and fit it inside — adds empty space on the sides if needed'],
      ['fill', 'Fill', 'fa-expand', 'Keep the drawing\'s shape and fill the whole canvas — trims the edges if needed'],
      ['canvas', 'Canvas only', 'fa-vector-square', 'Keep the drawing the same size — just add or cut space around it'],
    ];
    let mode = 'scale';
    const modeHint = h('div', { class: 'ps-resize-hint' });
    const modeBtns = MODES.map(([v, label, ic, tip]) => {
      const b = h('button', { type: 'button', class: 'ps-chip' + (v === mode ? ' ps-on' : ''), 'data-tip': `${label}|${tip}` }, h('i', { class: 'fa-solid ' + ic }), ' ' + label);
      b.addEventListener('click', () => { mode = v; modeBtns.forEach((x) => x.classList.toggle('ps-on', x === b)); refresh(); });
      return b;
    });
    const summary = h('div', { class: 'ps-resize-summary' });
    const prev = h('div', { class: 'ps-resize-prev' }), prevBox = h('div', { class: 'ps-resize-box' }), prevArt = h('div', { class: 'ps-resize-art' });
    prevBox.appendChild(prevArt); prev.appendChild(prevBox);
    const ratio = d.w / d.h;
    function refresh() {
      const nw = clamp(Math.round(+wIn.value || d.w), 16, 4096), nh = clamp(Math.round(+hIn.value || d.h), 16, 4096);
      const sameShape = Math.abs(nw / nh - ratio) < 0.01;
      summary.textContent = `${d.w} × ${d.h}  →  ${nw} × ${nh} px` + (sameShape ? `  (${Math.round((nw / d.w) * 1000) / 10}%, same shape)` : '  (different shape)');
      modeHint.textContent = MODES.find((m) => m[0] === mode)[3] + (sameShape && mode !== 'canvas' ? '. Same shape, so the whole drawing is resized perfectly.' : '');
      // little preview: outer box = new canvas, inner = where the drawing goes
      const S0 = 150, bk = S0 / Math.max(nw, nh), bw = nw * bk, bh = nh * bk;
      prevBox.style.width = bw + 'px'; prevBox.style.height = bh + 'px';
      let aw, ah;
      if (mode === 'scale') { aw = nw; ah = nh; } else if (mode === 'canvas') { aw = d.w; ah = d.h; }
      else { const k = mode === 'fit' ? Math.min(nw / d.w, nh / d.h) : Math.max(nw / d.w, nh / d.h); aw = d.w * k; ah = d.h * k; }
      prevArt.style.width = aw * bk + 'px'; prevArt.style.height = ah * bk + 'px';
      prevArt.style.left = (bw - aw * bk) / 2 + 'px'; prevArt.style.top = (bh - ah * bk) / 2 + 'px';
    }
    wIn.addEventListener('input', () => { preset.value = ''; if (keep.checked) hIn.value = Math.round((+wIn.value || d.w) / ratio); pIn.value = Math.round(((+wIn.value || d.w) / d.w) * 100); refresh(); });
    hIn.addEventListener('input', () => { preset.value = ''; if (keep.checked) wIn.value = Math.round((+hIn.value || d.h) * ratio); pIn.value = Math.round(((+hIn.value || d.h) / d.h) * 100); refresh(); });
    pIn.addEventListener('input', () => { preset.value = ''; const k = Math.max(1, +pIn.value || 100) / 100; wIn.value = Math.round(d.w * k); hIn.value = Math.round(d.h * k); keep.checked = true; refresh(); });
    keep.addEventListener('change', () => { if (keep.checked) { hIn.value = Math.round((+wIn.value || d.w) / ratio); refresh(); } });
    preset.addEventListener('change', () => {
      const p = SIZE_PRESETS.find((x) => x[0] === preset.value); if (!p) return;
      wIn.value = p[2]; hIn.value = p[3]; pIn.value = Math.round((p[2] / d.w) * 100);
      keep.checked = Math.abs(p[2] / p[3] - ratio) < 0.01; refresh();
    });
    const quick = (label, k) => h('button', { type: 'button', class: 'ps-chip', onclick: () => { pIn.value = k * 100; pIn.dispatchEvent(new Event('input')); } }, label);
    openModal(h('h3', null, 'Canvas size'),
      h('label', { class: 'ps-field' }, 'Size', preset),
      h('div', { class: 'ps-row', style: 'gap:10px;flex-wrap:wrap;align-items:flex-end;' },
        h('label', { class: 'ps-field' }, 'Width (px)', wIn), h('label', { class: 'ps-field' }, 'Height (px)', hIn), h('label', { class: 'ps-field' }, 'Percent', pIn)),
      h('div', { class: 'ps-row', style: 'gap:6px;flex-wrap:wrap;' }, quick('50%', 0.5), quick('75%', 0.75), quick('150%', 1.5), quick('200%', 2)),
      h('label', { class: 'ps-check' }, keep, ' Keep the same shape (untick to make it wider or taller)'),
      h('div', { class: 'ps-field' }, 'How', h('div', { class: 'ps-row', style: 'gap:6px;flex-wrap:wrap;' }, ...modeBtns), modeHint),
      h('div', { class: 'ps-row', style: 'gap:14px;align-items:center;' }, prev, summary),
      h('div', { class: 'ps-modal-actions' }, h('button', { type: 'button', class: 'ps-btn', onclick: closeModal }, 'Cancel'),
        h('button', { type: 'button', class: 'ps-btn ps-primary', onclick: () => { closeModal(); resizeDoc(+wIn.value || d.w, +hIn.value || d.h, mode); } }, 'Resize')));
    refresh();
  }
  function openShortcuts() {
    E.moreMenu.hidden = true;
    const rows = [['B', 'Draw'], ['E', 'Erase'], ['G', 'Fill'], ['Shift+E', 'Erase color (click a color to remove it)'], ['Shift+G', 'Gradient'], ['I', 'Pick color'], ['S', 'Select'], ['W', 'Magic wand'], ['V', 'Move'], ['Shift+C', 'Crop'],
      ['T', 'Text'], ['U', 'Shapes'], ['L', 'Line'], ['C', 'Curve'], ['K', 'Clone stamp'], ['O', 'Lighten / Darken'], ['N', 'Smudge'], ['R', 'Blur / Sharpen brush'], ['Q', 'Liquify'], ['H', 'Hand'],
      ['X', 'Swap your two colors'], ['D', 'Black & white colors'],
      ['[  ]', 'Brush smaller / bigger'], ['Alt (hold)', 'Pick color while drawing'], ['Space (hold)', 'Move the view'], ['Shift+Space+drag', 'Turn the view'], ['4 / 6', 'Turn the view 15° left / right'], ['5', 'Straighten the view'], ['Alt+Scroll', 'Turn the view'], ['Scroll', 'Zoom'], ['0 / 1', 'Fit / 100%'], ['Hold still after a stroke', 'QuickShape: snap to a clean shape'],
      ['Ctrl+Z / Ctrl+Y', 'Undo / Redo'], ['Ctrl+A / Ctrl+D', 'Select all / Deselect'], ['Esc', 'Deselect (with any tool)'], ['Ctrl+Shift+I', 'Invert selection'], ['Shift / Alt (hold)', 'Add to / take away from the selection'],
      ['Ctrl+C / X / V', 'Copy / Cut / Paste'], ['Delete', 'Delete selection'], ['Alt+Backspace', 'Fill with color'],
      ['Ctrl+;', 'Smart guides on / off'], ["Ctrl+'", 'Grid on / off'], ['Ctrl (hold)', 'Move without snapping'],
      ['Ctrl+G / Ctrl+Shift+G', 'Put in a new folder / remove the folder'], ['Ctrl+] / Ctrl+[', 'Move layer or folder up / down (in and out of folders)'], ['Shift+click a mask', 'Turn the mask off / on'],
      ['Ctrl+M', 'New slide'], [', / .', 'Previous / next slide'], ['F5', 'Present the slides (like PowerPoint)'], ['Shift+F5', 'Play the animation from this slide'],
      ['Ctrl+J / Ctrl+Shift+J', 'Copy / cut selection to a new layer'], ['Ctrl+Shift+E', 'Merge visible layers'], ['Ctrl+Alt+G', 'Clip to layer below on / off'], ['Ctrl+click a layer', 'Select what is on that layer'],
      ['Enter / Esc', 'Finish / Cancel'], ['Ctrl+S', 'Save project'], ['Ctrl+E', 'Export'], ['M', 'Mirror view'], ['Alt+Enter / F11', 'Fullscreen on / off'], ['Alt+F4', 'Close Paint Studio']];
    openModal(h('h3', null, 'Keyboard shortcuts'),
      h('div', { style: 'display:grid;grid-template-columns:auto 1fr;gap:6px 14px;max-height:60vh;overflow:auto;' }, ...rows.flatMap(([k, v]) => [h('span', { class: 'ps-kbd', style: 'justify-self:start;' }, k), h('span', null, v)])),
      h('div', { class: 'ps-modal-actions' }, h('button', { type: 'button', class: 'ps-btn ps-primary', onclick: closeModal }, 'Got it')));
  }

  async function openSettings() {
    E.moreMenu.hidden = true;
    const FS = window.psFullscreen;
    const box = h('input', { type: 'checkbox' });
    box.checked = FS ? await FS.get() : false;
    const note = h('div', { class: 'ps-preset-sub', style: 'margin-top:-6px;' }, 'Fills the whole screen with no window frame. Paint Studio remembers this for the next start.');
    box.addEventListener('change', async () => {
      if (!FS) return;
      box.disabled = true;
      const on = await FS.set(box.checked);
      if (on === null) { box.checked = !box.checked; toast('Could not change fullscreen'); }
      else box.checked = on;
      box.disabled = false;
    });
    const onFs = (ev) => { if (document.body.contains(box)) box.checked = !!ev.detail.fullscreen; else window.removeEventListener('ps-fullscreen', onFs); };
    window.addEventListener('ps-fullscreen', onFs);
    // Language: every menu, button, tip and message switches right away
    const I18N = window.PSI18N;
    const langSel = h('select', { style: 'min-width:220px;', 'data-no-i18n': true });
    if (I18N) for (const [code, label] of I18N.languages) langSel.appendChild(h('option', { value: code }, label));
    langSel.value = I18N ? I18N.lang : 'en';
    langSel.disabled = !I18N;
    langSel.addEventListener('change', () => { if (I18N) I18N.setLanguage(langSel.value); });
    openModal(h('h3', null, h('i', { class: 'fa-solid fa-gear', style: 'margin-right:8px;' }), 'Settings'),
      h('label', { class: 'ps-field' }, h('span', null, h('i', { class: 'fa-solid fa-language', style: 'margin-right:6px;' }), 'Language'), langSel),
      h('div', { class: 'ps-preset-sub', style: 'margin-top:-6px;margin-bottom:6px;' }, 'Menus, buttons, tips and messages switch right away. Your drawings and layer names stay as they are.'),
      h('label', { class: 'ps-check', style: 'font-size:14px;' }, box, 'Fullscreen'),
      note,
      h('div', { class: 'ps-preset-sub' }, 'Shortcut: press ', h('span', { class: 'ps-kbd' }, 'Alt+Enter'), ' (or ', h('span', { class: 'ps-kbd' }, 'F11'), ') any time to switch fullscreen on or off.'),
      h('div', { class: 'ps-modal-actions' },
        h('button', { type: 'button', class: 'ps-btn ps-close-app', style: 'margin-right:auto;', onclick: () => { closeModal(); if (window.psCloseApp) window.psCloseApp(); } }, h('i', { class: 'fa-solid fa-power-off', style: 'margin-right:6px;' }), 'Close Paint Studio'),
        h('button', { type: 'button', class: 'ps-btn ps-primary', onclick: closeModal }, 'Done')));
  }

  // ------------------------------------------------------------------
  // Finishing in-progress work
  // ------------------------------------------------------------------
  // reason 'undo' cancels things; anything else commits them. Returns true if it consumed an undo.
  function finishInteractions(reason) {
    let consumed = false;
    if (TX.layer) closeTextEditor();
    if (CV.active) { if (reason === 'undo') { cancelCurve(); consumed = true; } else finishCurve(); }
    if (TR.active) { if (reason === 'undo') { cancelTransform(); consumed = true; } else commitTransform(); }
    if (ST.active) endStroke();
    if (SM.active) endSmudge();
    if (LQ.active) endLiquify();
    if (GM.active) endGroupMove();
    return consumed;
  }
  function closeEverything() {
    if (TX.layer) { TX.layer = null; E.textPanel.hidden = true; }
    CV.active = false; CV.pts = [];
    if (TR.active) { TR.active = false; TR.float = null; }
    if (ST.active) { cancelAnimationFrame(ST.raf); ST.active = false; }
    LIVE.on = false; LIVE.tone = false; LIVE.behind = false; LIVE.bmode = null; DR = null; PV.canvas = null; PV.layer = null; PV.mode = null; CR = null; S.guides = [];
    if (E.moreMenu) E.moreMenu.hidden = true;
    closePicker(); if (E.modalBack) closeModal();
    if (E.panel) resetAdjustUI();
  }
  async function pasteInternal() {
    if (S.clip) { pasteCanvas(S.clip.canvas, S.clip.x, S.clip.y); return; }
    try {
      if (navigator.clipboard && navigator.clipboard.read) {
        const items = await navigator.clipboard.read();
        for (const it of items) { const type = it.types.find((t) => t.startsWith('image/')); if (type) { const blob = await it.getType(type); const bmp = await createImageBitmap(blob); const c = mkCanvas(bmp.width, bmp.height); c.getContext('2d').drawImage(bmp, 0, 0); pasteCanvas(c); return; } }
      }
    } catch (e) { /* ignore */ }
    toast('Nothing to paste — copy something first');
  }

  // ------------------------------------------------------------------
  // Pointer input on the canvas
  // ------------------------------------------------------------------
  let DR = null; // current drag
  const DR_isPan = () => !!(DR && DR.kind === 'pan');
  const PICK_TOOLS = ['brush', 'eraser', 'fill', 'shape', 'line', 'curve', 'text', 'gradient'];
  function onPointerDown(e) {
    if (!S.doc || modalOpen()) return;
    closePicker(); E.moreMenu.hidden = true;
    if (document.activeElement && document.activeElement !== document.body && !E.textPanel.contains(document.activeElement)) { try { document.activeElement.blur(); } catch (er) { /* ignore */ } }
    const p = toDoc(e); R.hover = p;
    if (e.button === 0 && e.shiftKey && (S.spaceDown || S.tool === 'hand')) { // rotate the view (Krita: Shift+Space+drag)
      e.preventDefault(); R.view.setPointerCapture(e.pointerId);
      DR = { kind: 'rotview', a0: viewAngleAt(e), rot0: S.view.rot || 0 }; return;
    }
    if (e.button === 1 || (e.button === 0 && (S.spaceDown || S.tool === 'hand'))) {
      e.preventDefault(); R.view.setPointerCapture(e.pointerId);
      DR = { kind: 'pan', sx: p.sx, sy: p.sy, px: S.view.panX, py: S.view.panY }; updateCursor(); return;
    }
    if (e.button !== 0) return;
    R.view.setPointerCapture(e.pointerId);
    const L = activeLayer();
    if (e.altKey && PICK_TOOLS.includes(S.tool)) { DR = { kind: 'pick' }; pickAt(p); return; }
    if (rulerShown()) { const part = rulerHit(p); if (part) { startRulerDrag(p, part); return; } }
    switch (S.tool) {
      case 'brush': case 'eraser': {
        if (!canEdit(L)) return;
        const ru = rulerShown(), sp = ru ? rulerSnap(p) : p;
        beginStroke(L, sp, S.tool); DR = { kind: 'stroke', ruler: ru, rlast: ru ? sp : null };
        if (ru) { ST.noSmooth = true; ST.qsTried = true; } // the ruler steadies the line; no QuickShape
        break;
      }
      case 'clone':
        if (e.altKey) { S.clone.src = { x: p.x, y: p.y }; S.clone.off = null; toast('Copy-from spot set. Now paint where you want the copy.'); buildContext(); requestRender(); return; }
        if (!canEdit(L)) return;
        if (!S.clone.src) { toast('First hold Alt and click the spot you want to copy from'); return; }
        beginStroke(L, p, 'clone'); DR = { kind: 'stroke' }; break;
      case 'smudge':
        if (!canEdit(L)) return;
        beginSmudge(L, p); DR = { kind: 'smudge' }; break;
      case 'liquify':
        if (!canEdit(L)) return;
        if (beginLiquify(L, p)) DR = { kind: 'liquify' }; break;
      case 'blur':
        if (!canEdit(L)) return;
        beginStroke(L, p, 'blur'); DR = { kind: 'stroke' }; break;
      case 'dodge':
        if (!canEdit(L)) return;
        beginStroke(L, p, (S.dodge.mode === 'lighten') !== e.altKey ? 'dodge' : 'burn'); DR = { kind: 'stroke' }; break;
      case 'fill':
        if (S.fill.how === 'lasso') {
          if (!canEdit(L)) return;
          beforeEdit(); warnIfOutsideSelection(p); snapshotLayer(L);
          DR = { kind: 'lassofill', mode: 'lasso', erase: S.fill.mode === 'erase', pts: [{ x: p.x, y: p.y }], tb: L.text };
          break;
        }
        doFill(L, p); break;
      case 'picker': DR = { kind: 'pick' }; pickAt(p); break;
      case 'gradient': {
        if (!canEdit(L)) return;
        beforeEdit(); warnIfOutsideSelection(p);
        const targets = guideTargets(null), a = snapPoint(p, targets, e);
        DR = { kind: 'gradient', a, b: a, tb: L.text, targets, moved: false };
        snapshotLayer(L); drawGradient(a, a); LIVE.on = true; LIVE.alpha = S.gradient.opacity / 100; LIVE.erase = false; LIVE.tone = false; LIVE.behind = S.gradient.place === 'behind'; liveChanged();
        if (LIVE.behind && layerIsSolid(L)) toast('This layer is already fully filled, so a gradient behind it won\'t show. Pick "Put it: On top", or use an empty layer.');
        break;
      }
      case 'crop':
        if (CR && p.x >= CR.x && p.y >= CR.y && p.x <= CR.x + CR.w && p.y <= CR.y + CR.h) { DR = { kind: 'cropmove', start: p, ox: CR.x, oy: CR.y, targets: guideTargets(null) }; break; }
        { const targets = guideTargets(null), a = snapPoint(p, targets, e); DR = { kind: 'crop', a, b: a, targets }; CR = null; }
        break;
      case 'line': {
        if (!canEdit(L)) return;
        const targets = guideTargets(null), a = snapPoint(p, targets, e);
        beforeEdit(); warnIfOutsideSelection(a); DR = { kind: 'line', a, b: a, o: brushOptions('brush'), tb: L.text, targets };
        snapshotLayer(L); stampPolyline([a, a], DR.o); LIVE.on = true; LIVE.alpha = DR.o.alpha; LIVE.erase = false; LIVE.tone = false; LIVE.behind = false; LIVE.grain = !!DR.o.texture; LIVE.bmode = DR.o.bmode || null; liveChanged(); break;
      }
      case 'curve':
        if (!canEdit(L)) return;
        if (!CV.active) { beforeEdit(); warnIfOutsideSelection(p); CV.active = true; CV.pts = []; }
        CV.pts.push({ x: p.x, y: p.y }); CV.hover = null; curvePreview(); buildContext(); break;
      case 'shape': {
        if (!canEdit(L)) return;
        const targets = guideTargets(null), a = snapPoint(p, targets, e);
        beforeEdit(); warnIfOutsideSelection(a); DR = { kind: 'shape', a, b: a, tb: L.text, moved: false, targets };
        snapshotLayer(L); bufBegin(); LIVE.on = true; LIVE.alpha = 1; LIVE.erase = false; LIVE.tone = false; break;
      }
      case 'select': {
        if (TR.active) commitTransform();
        if (S.sel && !e.shiftKey && !e.altKey && selHandleHit(p)) { // PowerPoint-style: grab a handle to resize / rotate right away
          setTool('move');
          if (beginTransform()) { const hit = trHit(p); startTrDrag(p, hit || 'move', activeLayer()); buildContext(); }
          break;
        }
        const op = e.shiftKey && e.altKey ? 'inter' : e.shiftKey ? 'add' : e.altKey ? 'sub' : S.selOp;
        if (S.selMode === 'wand') { wandSelect(p, op); break; }
        const targets = S.selMode === 'lasso' ? null : guideTargets(null), a = S.selMode === 'lasso' ? p : snapPoint(p, targets, e);
        DR = { kind: 'select', mode: S.selMode, op, a, b: a, pts: [{ x: p.x, y: p.y }], targets }; break;
      }
      case 'move': {
        if (!L) return;
        if (L.isGroup) { if (TR.active) commitTransform(); if (beginGroupMove(L, p)) DR = { kind: 'grpmove' }; break; }
        if (L.text) {
          if (!canEdit(L)) return;
          DR = { kind: 'textmove', L, start: p, ox: L.text.x, oy: L.text.y, moved: false, inEditor: false, tb0: L.textBounds ? { ...L.textBounds } : null, targets: guideTargets(L) }; break;
        }
        if (TR.active) {
          const hit = trHit(p);
          if (!hit) { commitTransform(); return; }
          startTrDrag(p, hit, L);
        } else if (beginTransform()) {
          startTrDrag(p, 'move', L);
        }
        break;
      }
      case 'text': {
        const hit = textLayerAt(p);
        if (TX.layer && hit === TX.layer) { DR = { kind: 'textmove', L: hit, start: p, ox: hit.text.x, oy: hit.text.y, moved: false, inEditor: true, tb0: { ...hit.textBounds }, targets: guideTargets(hit) }; break; }
        if (TX.layer) closeTextEditor();
        if (hit) {
          setActiveLayer(S.doc.layers.indexOf(hit));
          if (hit.locked) { toast('This layer is locked'); break; }
          openTextEditor(hit, false);
          DR = { kind: 'textmove', L: hit, start: p, ox: hit.text.x, oy: hit.text.y, moved: false, inEditor: true, tb0: { ...hit.textBounds }, targets: guideTargets(hit) };
        } else {
          if (!canAddLayer()) break;
          beforeEdit();
          const d = S.doc, nl = makeLayer(nextLayerName('Text'), d.w, d.h);
          nl.text = defaultText(p);
          placeNew(nl); renderTextLayer(nl); refreshLayers();
          openTextEditor(nl, true);
        }
        break;
      }
      default: break;
    }
  }
  function onPointerMove(e) {
    if (!S.doc) return;
    const p = toDoc(e); R.hover = p;
    if (!DR) {
      if (S.tool === 'select' && S.sel) {
        const cur = selHandleHit(p) ? 'pointer' : 'crosshair';
        if (cur !== R.hoverCursor) { R.hoverCursor = cur; updateCursor(); }
      }
      if (S.tool === 'move' && TR.active) {
        const hit = trHit(p), cur = hit === 'rotate' ? 'alias' : hit === 'scale' ? 'nwse-resize' : hit === 'side' ? (TR.hitSide % 2 ? 'ew-resize' : 'ns-resize') : hit === 'move' ? 'move' : 'default';
        if (cur !== R.hoverCursor) { R.hoverCursor = cur; updateCursor(); }
      }
      if (S.tool === 'crop') {
        const cur = CR && p.x >= CR.x && p.y >= CR.y && p.x <= CR.x + CR.w && p.y <= CR.y + CR.h ? 'move' : 'crosshair';
        if (cur !== R.hoverCursor) { R.hoverCursor = cur; updateCursor(); }
      }
      { const hv = rulerShown() && !!rulerHit(p); if (hv !== !!R.rulerHover) { R.rulerHover = hv; updateCursor(); } }
      if (CV.active) { CV.hover = { x: p.x, y: p.y }; curvePreview(); return; }
      if (BRUSH_CURSOR_TOOLS.includes(S.tool)) requestRender();
      return;
    }
    switch (DR.kind) {
      case 'pan':
        S.view.panX = DR.px + (p.sx - DR.sx); S.view.panY = DR.py + (p.sy - DR.sy); requestRender(); break;
      case 'pick': pickAt(p); break;
      case 'stroke': {
        const evs = e.getCoalescedEvents ? e.getCoalescedEvents() : [], mv = DR.ruler ? rulerStrokeTo : strokeMove;
        if (evs.length > 1) for (const ce of evs) mv(toDoc(ce)); else mv(p);
        break;
      }
      case 'ruler': rulerDragTo(p, e); break;
      case 'smudge': {
        const evs = e.getCoalescedEvents ? e.getCoalescedEvents() : [];
        if (evs.length > 1) for (const ce of evs) smudgeTo(toDoc(ce)); else smudgeTo(p);
        break;
      }
      case 'liquify': liquifyTo(p); break;
      case 'grpmove': groupMoveTo(p); break;
      case 'rotview': {
        const a = viewAngleAt(e); let r = DR.rot0 + (S.viewMirror ? -1 : 1) * (a - DR.a0);
        const deg = ((((r * 180) / Math.PI) % 360) + 360) % 360;
        for (const sn of [0, 90, 180, 270, 360]) if (Math.abs(deg - sn) < 4) r = ((sn % 360) * Math.PI) / 180; // gently snaps to straight angles
        setViewRotation(r, true); break;
      }
      case 'line': {
        if (e.shiftKey) { S.guides = []; DR.b = snapAngle(DR.a, p); } else DR.b = snapPoint(p, DR.targets, e);
        stampPolyline([DR.a, DR.b], DR.o); liveChanged(); break;
      }
      case 'shape': {
        const q = snapPoint(p, DR.targets, e);
        DR.b = q; DR.moved = true; DR.rect = drawShapePreview(DR.a, q, e.shiftKey, e.altKey); DR.box = shapePath(DR.a, q, e.shiftKey, e.altKey).bounds; liveChanged(); break;
      }
      case 'gradient': {
        if (e.shiftKey) { S.guides = []; DR.b = snapAngle(DR.a, p); } else DR.b = snapPoint(p, DR.targets, e);
        DR.moved = DR.moved || Math.hypot(DR.b.x - DR.a.x, DR.b.y - DR.a.y) * S.view.zoom > 3;
        drawGradient(DR.a, DR.b); liveChanged(); break;
      }
      case 'crop': {
        DR.b = snapPoint(p, DR.targets, e); CR = cropBoxFrom(DR.a, DR.b, e.shiftKey); requestRender(); break;
      }
      case 'cropmove': {
        const nx = DR.ox + (p.x - DR.start.x), ny = DR.oy + (p.y - DR.start.y);
        const sn = snapBox({ x: nx, y: ny, w: CR.w, h: CR.h }, DR.targets, e);
        CR.x = nx + sn.dx; CR.y = ny + sn.dy; requestRender(); break;
      }
      case 'lassofill': {
        const last = DR.pts[DR.pts.length - 1];
        if (Math.hypot(p.x - last.x, p.y - last.y) * S.view.zoom > 2) { DR.pts.push({ x: p.x, y: p.y }); lassoFillPreview(DR); }
        break;
      }
      case 'select':
        DR.b = DR.mode === 'lasso' ? p : snapPoint(p, DR.targets, e);
        if (DR.mode === 'lasso') { const last = DR.pts[DR.pts.length - 1]; if (Math.hypot(p.x - last.x, p.y - last.y) * S.view.zoom > 2) DR.pts.push({ x: p.x, y: p.y }); }
        requestRender(); break;
      case 'textmove': {
        const dx = p.x - DR.start.x, dy = p.y - DR.start.y;
        if (!DR.moved && Math.hypot(dx, dy) * S.view.zoom < 3) break;
        let sx = 0, sy = 0;
        if (DR.tb0) { const sn = snapBox({ x: DR.tb0.x + Math.round(dx), y: DR.tb0.y + Math.round(dy), w: DR.tb0.w, h: DR.tb0.h }, DR.targets, e); sx = sn.dx; sy = sn.dy; }
        DR.moved = true; DR.L.text.x = Math.round(DR.ox + dx) + sx; DR.L.text.y = Math.round(DR.oy + dy) + sy; renderTextLayer(DR.L); break;
      }
      case 'tr-move': {
        if (TR.persp) {
          let dx = p.x - DR.start.x, dy = p.y - DR.start.y;
          TR.quad = DR.quad0.map((q) => ({ x: q.x + dx, y: q.y + dy }));
          const sn = snapBox(trBBox(), DR.targets, e); if (sn.dx || sn.dy) TR.quad = TR.quad.map((q) => ({ x: q.x + sn.dx, y: q.y + sn.dy }));
          TR.warpDirty = true; liveChanged(); break;
        }
        TR.tx = DR.tx + (p.x - DR.start.x); TR.ty = DR.ty + (p.y - DR.start.y);
        const sn = snapBox(trBBox(), DR.targets, e); TR.tx += sn.dx; TR.ty += sn.dy;
        liveChanged(); break;
      }
      case 'tr-scale': {
        if (TR.persp) { // perspective: this corner moves on its own
          const i = DR.corner, dx = p.x - DR.start.x, dy = p.y - DR.start.y;
          TR.quad = DR.quad0.map((q, k) => (k === i ? { x: q.x + dx, y: q.y + dy } : { ...q }));
          TR.warpDirty = true; liveChanged(); break;
        }
        // PowerPoint-style: the opposite corner stays put. Keeps the shape; hold Shift to stretch freely.
        const i = DR.corner, A = DR.c0[(i + 2) % 4], C = DR.c0[i];
        const unrot = new DOMMatrix().rotateSelf((-TR.rot * 180) / Math.PI), rotm = new DOMMatrix().rotateSelf((TR.rot * 180) / Math.PI);
        const vc = unrot.transformPoint(new DOMPoint(C.x - A.x, C.y - A.y)), lp = unrot.transformPoint(new DOMPoint(p.x - A.x, p.y - A.y));
        const sgx = Math.sign(vc.x) || 1, sgy = Math.sign(vc.y) || 1, W0 = Math.abs(vc.x) || 1, H0 = Math.abs(vc.y) || 1;
        let nw, nh;
        if (e.shiftKey) { nw = Math.max(2, lp.x * sgx); nh = Math.max(2, lp.y * sgy); }
        else { const k = Math.max(2 / Math.max(W0, H0), (lp.x * vc.x + lp.y * vc.y) / (vc.x * vc.x + vc.y * vc.y)); nw = W0 * k; nh = H0 * k; }
        TR.sx = Math.sign(DR.sx || 1) * (nw / TR.b.w); TR.sy = Math.sign(DR.sy || 1) * (nh / TR.b.h);
        const ctr = rotm.transformPoint(new DOMPoint((sgx * nw) / 2, (sgy * nh) / 2));
        TR.tx = A.x + ctr.x - TR.cx; TR.ty = A.y + ctr.y - TR.cy;
        liveChanged(); syncTransformInputs(); break;
      }
      case 'tr-side': { // PowerPoint-style: drag an edge to make it only wider or only taller (opposite edge stays put)
        if (TR.persp) { // perspective: move this whole side (both of its corners)
          const j = DR.side, dx = p.x - DR.start.x, dy = p.y - DR.start.y;
          TR.quad = DR.quad0.map((q, k) => (k === j || k === (j + 1) % 4 ? { x: q.x + dx, y: q.y + dy } : { ...q }));
          TR.warpDirty = true; liveChanged(); break;
        }
        const i = DR.side, horiz = i % 2 === 1, c0x = TR.cx + DR.tx, c0y = TR.cy + DR.ty;
        const unrot = new DOMMatrix().rotateSelf((-TR.rot * 180) / Math.PI), rotm = new DOMMatrix().rotateSelf((TR.rot * 180) / Math.PI);
        const lp = unrot.transformPoint(new DOMPoint(p.x - c0x, p.y - c0y));
        const dirSign = i === 1 || i === 2 ? 1 : -1, s0 = horiz ? DR.sx : DR.sy;
        const dir = dirSign * Math.sign(s0 || 1); // where this handle sits in the rotated frame
        const full = horiz ? TR.b.w : TR.b.h, half = (full * Math.abs(s0)) / 2, opp = -dir * half;
        const ext = Math.max(2, dir * ((horiz ? lp.x : lp.y) - opp));
        const shift = opp + (dir * ext) / 2;
        if (horiz) { TR.sx = Math.sign(s0 || 1) * (ext / TR.b.w); TR.sy = DR.sy; } else { TR.sy = Math.sign(s0 || 1) * (ext / TR.b.h); TR.sx = DR.sx; }
        const wc = rotm.transformPoint(new DOMPoint(horiz ? shift : 0, horiz ? 0 : shift));
        TR.tx = DR.tx + wc.x; TR.ty = DR.ty + wc.y;
        liveChanged(); syncTransformInputs(); break;
      }
      case 'tr-rotate': {
        const cx = TR.cx + TR.tx, cy = TR.cy + TR.ty;
        let r = DR.rot + Math.atan2(p.y - cy, p.x - cx) - DR.a0;
        // turns in steps (Angle step: 45°, 15°, 5°…). Shift does the opposite: free when a step is set, 15° when free.
        r = S.rotStep > 0 ? snapRot(r, e.shiftKey) : e.shiftKey ? normRot(Math.round(r / (Math.PI / 12)) * (Math.PI / 12)) : snapRot(r, false);
        TR.rot = r; liveChanged(); syncTransformInputs(); break;
      }
      default: break;
    }
  }
  function onPointerUp(e) {
    if (!DR) return;
    const dr = DR; DR = null;
    try { R.view.releasePointerCapture(e.pointerId); } catch (er) { /* ignore */ }
    const L = activeLayer();
    switch (dr.kind) {
      case 'pan': updateCursor(); break;
      case 'stroke': endStroke(); break;
      case 'smudge': endSmudge(); break;
      case 'liquify': endLiquify(); break;
      case 'grpmove': endGroupMove(); break;
      case 'rotview': updateCursor(); break;
      case 'ruler': updateCursor(); break;
      case 'line':
        rasterizeText(L); commitBuffer(L, dr.o.alpha, false);
        recordPixelEdit(L, bbRect(), 'Line', dr.tb); addRecent(S.color); break;
      case 'gradient':
        if (!dr.moved) { cancelLive(); toast('Drag across the canvas to draw a gradient'); break; }
        rasterizeText(L); commitBuffer(L, S.gradient.opacity / 100, false);
        recordPixelEdit(L, S.sel ? S.sel.bounds : fullRect(), 'Gradient', dr.tb); addRecent(S.color); break;
      case 'crop':
        if (!CR || CR.w * S.view.zoom < 4 || CR.h * S.view.zoom < 4) CR = null;
        buildContext(); break;
      case 'cropmove': buildContext(); break;
      case 'shape':
        if (!dr.moved || !dr.rect) { cancelLive(); break; }
        rasterizeText(L); commitBuffer(L, 1, false);
        recordPixelEdit(L, dr.rect, 'Shape', dr.tb); addRecent(S.color); break;
      case 'select': finishSelectDrag(dr); break;
      case 'lassofill': finishLassoFill(dr); break;
      case 'textmove':
        if (dr.moved && !dr.inEditor) {
          const T = dr.L, ox = dr.ox, oy = dr.oy, nx = T.text.x, ny = T.text.y;
          pushHistory({ label: 'Move text', undo() { if (T.text) { T.text.x = ox; T.text.y = oy; renderTextLayer(T, true); } }, redo() { if (T.text) { T.text.x = nx; T.text.y = ny; renderTextLayer(T, true); } } });
        }
        break;
      default: break;
    }
    if (S.guides.length) S.guides = [];
    requestRender();
  }
  // Tidy a freehand lasso so it closes as ONE clean loop: if the end of the stroke crosses or comes close
  // to its own start, cut off the loose tails there (otherwise the straight closing line leaves a thin
  // sliver / doubled dashed line, which shows up clearly after Invert).
  function segCross(a, b, c, d) {
    const r1x = b.x - a.x, r1y = b.y - a.y, r2x = d.x - c.x, r2y = d.y - c.y, den = r1x * r2y - r1y * r2x;
    if (Math.abs(den) < 1e-9) return null;
    const t = ((c.x - a.x) * r2y - (c.y - a.y) * r2x) / den, u = ((c.x - a.x) * r1y - (c.y - a.y) * r1x) / den;
    return t >= 0 && t <= 1 && u >= 0 && u <= 1 ? { x: a.x + r1x * t, y: a.y + r1y * t } : null;
  }
  function segDist2(p, a, b) {
    const vx = b.x - a.x, vy = b.y - a.y, L = vx * vx + vy * vy;
    let t = L ? ((p.x - a.x) * vx + (p.y - a.y) * vy) / L : 0; t = t < 0 ? 0 : t > 1 ? 1 : t;
    const dx = a.x + vx * t - p.x, dy = a.y + vy * t - p.y; return dx * dx + dy * dy;
  }
  // Looks at the start tail and the end tail; where they cross or run side by side, keeps only the
  // innermost meeting point (where the tails join the real shape) so the loose tails get cut off.
  function cleanLasso(pts, tol) {
    const n = pts.length; if (n < 8) return pts;
    const lim = Math.max(3, Math.floor(n * 0.35)), t2 = tol * tol;
    let best = null;
    for (let i = 0; i < Math.min(lim, n - 1); i++) {
      for (let j = n - 1; j >= Math.max(n - 1 - lim, i + 7); j--) {
        if (best && j - i >= best.span) continue; // only an even tighter (more inner) meeting point helps
        const X = segCross(pts[i], pts[i + 1], pts[j - 1], pts[j]);
        if (X) { best = { span: j - i, loop: [X, ...pts.slice(i + 1, j), X] }; continue; }
        if (segDist2(pts[i], pts[j - 1], pts[j]) <= t2 || segDist2(pts[j], pts[i], pts[i + 1]) <= t2) best = { span: j - i, loop: pts.slice(i, j + 1) };
      }
    }
    return best && best.loop.length >= 4 ? best.loop : pts;
  }
  function finishSelectDrag(dr) {
    const a = dr.a, b = dr.b, op = dr.op || 'new';
    const tiny = Math.hypot(b.x - a.x, b.y - a.y) * S.view.zoom < 4;
    let p, bounds;
    if (dr.mode === 'lasso') {
      if (dr.pts.length < 3 || tiny) { if (op === 'new') clearSelection(); return; }
      dr.pts = cleanLasso(dr.pts, 28 / S.view.zoom);
      p = new Path2D(); dr.pts.forEach((q, i) => (i ? p.lineTo(q.x, q.y) : p.moveTo(q.x, q.y))); p.closePath();
      bounds = boxOf(dr.pts);
    } else {
      if (tiny) { if (op === 'new') clearSelection(); return; }
      const x = Math.min(a.x, b.x), y = Math.min(a.y, b.y), w = Math.abs(b.x - a.x), hh = Math.abs(b.y - a.y);
      p = new Path2D(); if (dr.mode === 'rect') p.rect(x, y, w, hh); else p.ellipse(x + w / 2, y + hh / 2, w / 2, hh / 2, 0, 0, Math.PI * 2);
      bounds = { x, y, w, h: hh };
    }
    if (op === 'new' || !S.sel) {
      if (op === 'sub' || op === 'inter') { toast('There is no selection to take away from yet'); return; }
      setSelection(p, bounds);
      toast('Selected! The size shows at the top. Press Esc to deselect with any tool.');
    } else applySelPiece(pieceFromPath(p), op);
  }
  function drawSelectDrag(g) {
    const z = S.view.zoom, dr = DR;
    g.save(); g.translate(S.view.panX, S.view.panY); g.scale(z, z); g.lineWidth = 1.2 / z; g.setLineDash([5 / z, 5 / z]); g.strokeStyle = '#8b5cf6';
    g.beginPath();
    if (dr.mode === 'lasso') dr.pts.forEach((q, i) => (i ? g.lineTo(q.x, q.y) : g.moveTo(q.x, q.y)));
    else { const x = Math.min(dr.a.x, dr.b.x), y = Math.min(dr.a.y, dr.b.y), w = Math.abs(dr.b.x - dr.a.x), hh = Math.abs(dr.b.y - dr.a.y); if (dr.mode === 'rect') g.rect(x, y, w, hh); else g.ellipse(x + w / 2, y + hh / 2, w / 2, hh / 2, 0, 0, Math.PI * 2); }
    g.stroke(); g.restore();
  }
  function onWheel(e) {
    if (!S.doc || e.ctrlKey) return; // Ctrl+wheel is the app's UI zoom
    e.preventDefault();
    const p = toDoc(e);
    let dy = e.deltaY; if (e.deltaMode === 1) dy *= 40;
    if (e.shiftKey) { S.view.panX -= dy; requestRender(); return; }
    if (e.altKey) { rotateViewBy(dy > 0 ? 5 : -5); return; }
    zoomAt(p.sx, p.sy, S.view.zoom * Math.exp(-dy * 0.0015));
  }

  // ------------------------------------------------------------------
  // Keyboard
  // ------------------------------------------------------------------
  function paintActive() { return inited && E.panel && !E.panel.classList.contains('hidden') && !E.editor.hidden && !modalOpen(); }
  function isTyping(t) { return t && (t.tagName === 'INPUT' && !['range', 'checkbox', 'button'].includes(t.type) || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable); }
  function onKeyDown(e) {
    if (PL.on) { playerKey(e); return; }
    if (e.key === 'F5' && inited && S.doc && !E.editor.hidden && !modalOpen()) { e.preventDefault(); if (e.shiftKey) openPlayer(S.doc.slideIdx, true, false); else openPlayer(0, false, true); return; }
    if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'o' && inited && !modalOpen() && !isTyping(e.target)) { e.preventDefault(); openProjectDialog(); return; }
    if (!paintActive()) { if (inited && modalOpen() && e.key === 'Escape') closeModal(); return; }
    if (isTyping(e.target)) { if (e.key === 'Escape' && TX.layer) { closeTextEditor(); e.preventDefault(); } return; }
    const k = e.key.toLowerCase(), ctrl = e.ctrlKey || e.metaKey;
    if (e.code === 'Space') { e.preventDefault(); if (!S.spaceDown) { S.spaceDown = true; updateCursor(); } return; }
    if (e.key === 'Alt') { e.preventDefault(); if (!S.altDown) { S.altDown = true; updateCursor(); } return; }
    if (ctrl) {
      if (k === 'z' && !e.shiftKey) { e.preventDefault(); undo(); }
      else if ((k === 'z' && e.shiftKey) || k === 'y') { e.preventDefault(); redo(); }
      else if (k === 's' && e.shiftKey) { e.preventDefault(); openExportModal('project'); }
      else if (k === 's') { e.preventDefault(); quickSave(); }
      else if (k === 'e' && !e.shiftKey) { e.preventDefault(); openExportModal(); }
      else if (k === 'a') { e.preventDefault(); finishInteractions('tool'); selectAll(); }
      else if (k === 'd') { e.preventDefault(); finishInteractions('tool'); clearSelection(); }
      else if (k === 'i' && e.shiftKey) { e.preventDefault(); finishInteractions('tool'); invertSelection(); }
      else if (e.key === ';') { e.preventDefault(); setSmartGuides(!S.smartGuides); }
      else if (e.key === "'") { e.preventDefault(); toggleGrid(); }
      else if (k === 'c') { e.preventDefault(); copySelection(false); }
      else if (k === 'x') { e.preventDefault(); copySelection(true); }
      else if (k === 'j') { e.preventDefault(); layerVia(e.shiftKey); }
      else if (k === 'e' && e.shiftKey) { e.preventDefault(); mergeVisible(); }
      else if (k === 'g' && e.altKey) { e.preventDefault(); const L = curLayer(); setLayerClip(L, !(L && L.clip)); }
      else if (k === 'g' && e.shiftKey) { e.preventDefault(); ungroup(); }
      else if (k === 'm') { e.preventDefault(); newSlide(); }
      else if (k === 'g') { e.preventDefault(); groupActive(); }
      else if (e.key === ']') { e.preventDefault(); moveUnitStep(1); }
      else if (e.key === '[') { e.preventDefault(); moveUnitStep(-1); }
      return; // Ctrl+V is handled by the paste event
    }
    if (TR.active && e.key.startsWith('Arrow')) {
      e.preventDefault(); const st = e.shiftKey ? 10 : 1;
      if (e.key === 'ArrowLeft') TR.tx -= st; else if (e.key === 'ArrowRight') TR.tx += st; else if (e.key === 'ArrowUp') TR.ty -= st; else TR.ty += st;
      liveChanged(); return;
    }
    if (e.key === 'Enter') { if (TR.active) commitTransform(); else if (CV.active) finishCurve(); else if (CR) applyCrop(); e.preventDefault(); return; }
    if (e.key === 'Escape') { if (TR.active) cancelTransform(); else if (CV.active) cancelCurve(); else if (CR) cancelCrop(); else if (!E.shapeMenu.hidden) closeShapeMenu(); else if (!E.moreMenu.hidden) E.moreMenu.hidden = true; else if (S.sel) { clearSelection(); toast('Deselected'); } return; }
    if (e.key === 'Backspace' && e.altKey) { e.preventDefault(); fillSelection(S.color); return; }
    if (e.key === 'Delete' || e.key === 'Backspace') { if (S.sel) { e.preventDefault(); finishInteractions('tool'); deleteSelection(); } return; }
    if (e.key === '[' || e.key === ']') {
      const dir = e.key === ']' ? 1 : -1, cur = toolSize();
      setToolSize(cur * (dir > 0 ? 1.2 : 1 / 1.2) + dir); buildContext(); updateCursor(); requestRender(); return;
    }
    if (!e.repeat) {
      if (e.shiftKey && k === 'g') { setTool('gradient'); return; }
      if (e.shiftKey && k === 'e') { setFillMode('erase'); return; }
      if (!e.shiftKey && k === 'g') { setFillMode('fill'); return; }
      if (e.shiftKey && k === 'c') { setTool('crop'); return; }
      if (k === 'w') { S.selMode = 'wand'; if (S.tool === 'select') buildContext(); else setTool('select'); return; }
      const map = { b: 'brush', e: 'eraser', g: 'fill', i: 'picker', s: 'select', v: 'move', t: 'text', u: 'shape', l: 'line', c: 'curve', h: 'hand', k: 'clone', o: 'dodge', n: 'smudge', r: 'blur', q: 'liquify' };
      if (map[k]) { setTool(map[k]); return; }
    }
    if (k === ',' || e.key === '<') { gotoSlide(S.doc.slideIdx - 1); return; }
    if (k === '.' || e.key === '>') { gotoSlide(S.doc.slideIdx + 1); return; }
    if (k === 'x' && !e.repeat) { swapColors(); return; }
    if (k === 'd' && !e.repeat) { resetColors(); return; }
    if (k === "'" && !e.repeat) { toggleGrid(); return; }
    if (e.code === 'Numpad4' || k === '4') { rotateViewBy(-15); return; }
    if (e.code === 'Numpad6' || k === '6') { rotateViewBy(15); return; }
    if (e.code === 'Numpad5' || k === '5') { setViewRotation(0); return; }
    if (k === '0') fitView(); else if (k === '1') setZoom100(); else if (k === '=' || k === '+') zoomStep(1); else if (k === '-') zoomStep(-1);
    else if (k === 'm') { S.viewMirror = !S.viewMirror; updateHint(); requestRender(); }
  }
  function onKeyUp(e) {
    if (e.code === 'Space' && S.spaceDown) { S.spaceDown = false; updateCursor(); }
    if (e.key === 'Alt' && S.altDown) { S.altDown = false; updateCursor(); }
  }
  async function onPaste(e) {
    if (!paintActive() || isTyping(e.target)) return;
    if (refWinOpen() && NAV.tab === 'ref' && E.refWin.matches(':hover')) { // paste a picture into the reference window
      const items = (e.clipboardData && e.clipboardData.items) || [];
      for (const it of items) if (it.type && it.type.startsWith('image/')) { e.preventDefault(); const rd = new FileReader(); rd.onload = () => setRefImage(rd.result); rd.readAsDataURL(it.getAsFile()); return; }
    }
    const items = (e.clipboardData && e.clipboardData.items) || [];
    let file = null; for (const it of items) if (it.type && it.type.startsWith('image/')) { file = it.getAsFile(); break; }
    e.preventDefault();
    if (S.clip && (!file || !S.clip.sysOk)) { pasteCanvas(S.clip.canvas, S.clip.x, S.clip.y); return; }
    if (file) {
      try {
        const img = await loadImageFromFile(file);
        if (S.clip && img.naturalWidth === S.clip.canvas.width && img.naturalHeight === S.clip.canvas.height) { pasteCanvas(S.clip.canvas, S.clip.x, S.clip.y); return; }
        const c = mkCanvas(img.naturalWidth, img.naturalHeight); c.getContext('2d').drawImage(img, 0, 0); pasteCanvas(c);
      } catch (er) { toast('Could not paste that image'); }
      return;
    }
    toast('Nothing to paste — copy something first');
  }

  // ------------------------------------------------------------------
  // Init & wiring
  // ------------------------------------------------------------------
  function init() {
    if (inited) return true;
    const panel = $('panel-paint'); if (!panel) return false;
    E = {
      panel, start: $('psStart'), editor: $('psEditor'), view: $('psView'), stage: $('psStage'), context: $('psContext'), toolbar: $('psToolbar'),
      title: $('psTitle'), undoBtn: $('psUndoBtn'), redoBtn: $('psRedoBtn'), zoomLabel: $('psZoomLabel'), iconBtn: $('psIconOverlayBtn'), tileBtn: $('psTileBtn'),
      hint: $('psHint'), toast: $('psToast'), tip: $('psTip'), moreBtn: $('psMoreBtn'), moreMenu: $('psMoreMenu'), side: $('psSide'),
      colorBtn: $('psColorBtn'), color2Btn: $('psColor2Btn'), hexInput: $('psHexInput'), palette: $('psPalette'), recent: $('psRecent'), myColors: $('psMyColors'),
      layerList: $('psLayerList'), layerOpacity: $('psLayerOpacity'), layerOpacityVal: $('psLayerOpacityVal'), layerBlend: $('psLayerBlend'),
      layerAlphaLock: $('psLayerAlphaLock'), layerRef: $('psLayerRef'), layerClip: $('psLayerClip'), layerMerge: $('psLayerMerge'), layerUp: $('psLayerUp'), layerDown: $('psLayerDown'), layerDel: $('psLayerDel'),
      textPanel: $('psTextPanel'), textInput: $('psTextInput'), textFont: $('psTextFont'), textSize: $('psTextSize'), textSizeVal: $('psTextSizeVal'),
      textOutline: $('psTextOutline'), textOutlineVal: $('psTextOutlineVal'), textShadow: $('psTextShadow'), textGlow: $('psTextGlow'),
      textColor: $('psTextColor'), textOutlineColor: $('psTextOutlineColor'), textBold: $('psTextBold'),
      picker: $('psPicker'), pickSV: $('psPickSV'), pickHue: $('psPickHue'), pickHex: $('psPickHex'), pickPreview: $('psPickPreview'), pickPalette: $('psPickPalette'),
      modalBack: $('psModalBack'), modal: $('psModal'), recoverBox: $('psRecoverBox'), recoverImg: $('psRecoverImg'), recoverInfo: $('psRecoverInfo'), recoverBtn: $('psRecoverBtn'),
      fxColor: $('psFxColor'), fxColor2: $('psFxColor2'), guidesBtn: $('psGuidesBtn'), shapeMenu: $('psShapeMenu'),
      selBar: $('psSelBar'), selKind: $('psSelKind'), selW: $('psSelW'), selH: $('psSelH'), selPos: $('psSelPos'), selRot: $('psSelRot'), selRotWrap: $('psSelRotWrap'), selActs: $('psSelActs'),
    };
    try { const g = localStorage.getItem('ctsPaintSmartGuides'); if (g != null) S.smartGuides = g === '1'; } catch (e) { /* ignore */ }
    try { const v = localStorage.getItem('ctsPaintRotStep'); if (v != null && ROT_STEPS.includes(+v)) S.rotStep = +v; S.rotSharp = localStorage.getItem('ctsPaintRotSharp') === '1'; } catch (e) { /* ignore */ }
    try { const v = localStorage.getItem('ctsPaintRulerType'); if (v && RULER_TYPES.some((t) => t.v === v)) S.ruler.type = v; } catch (e) { /* ignore */ }
    try { const r = JSON.parse(localStorage.getItem('ctsPaintShapeRecent') || 'null'); if (Array.isArray(r) && r.length) S.shapeRecent = r.filter((k) => SHAPES[k]).slice(0, 8); } catch (e) { /* ignore */ }
    try { const bf = JSON.parse(localStorage.getItem('ctsPaintBrushFx') || 'null'); if (bf && typeof bf === 'object') for (const k of Object.keys(BRUSH_FX_DEFAULT)) if (typeof bf[k] === typeof BRUSH_FX_DEFAULT[k]) S.brushFx[k] = bf[k]; } catch (e) { /* ignore */ }
    R.view = E.view; R.vctx = E.view.getContext('2d');
    try { S.recent = (JSON.parse(localStorage.getItem('ctsPaintRecent') || '[]') || []).filter((c) => normHex(c)).slice(0, 10); } catch (e) { S.recent = []; }
    inited = true;

    // start screen
    panel.querySelectorAll('[data-ps-preset]').forEach((b) => b.addEventListener('click', () => {
      const k = b.dataset.psPreset;
      if (k === 'custom') { $('psCustomBox').hidden = false; $('psCustomW').focus(); return; }
      createDoc(DOC_PRESETS[k]);
    }));
    $('psCustomCreate').addEventListener('click', () => {
      const w = +$('psCustomW').value, hh = +$('psCustomH').value;
      if (!(w >= 16 && hh >= 16 && w <= 4096 && hh <= 4096)) { toastStart('Width and height must be between 16 and 4096'); return; }
      createDoc({ w, h: hh, bg: $('psCustomBg').value, kind: 'custom', name: 'Drawing' });
    });
    $('psOpenImageBtn').addEventListener('click', () => $('psFileImage').click());
    $('psOpenProjectBtn').addEventListener('click', openProjectDialog);
    $('psFileImage').addEventListener('change', (e) => { const f = e.target.files[0]; e.target.value = ''; if (f) openImageAsDoc(f); });
    $('psFileProject').addEventListener('change', (e) => { const f = e.target.files[0]; e.target.value = ''; if (f) openProjectFile(f); });
    $('psFileLayer').addEventListener('change', async (e) => { const f = e.target.files[0]; e.target.value = ''; if (!f) return; try { addImageLayer(await loadImageFromFile(f), f.name.replace(/\.[^.]+$/, '')); } catch (er) { toast(er.message); } });

    // topbar
    $('psHomeBtn').addEventListener('click', goHome);
    E.title.addEventListener('change', () => { if (S.doc) { S.doc.name = E.title.value.trim() || 'Untitled'; E.title.value = S.doc.name; markDirty(); } });
    E.title.addEventListener('keydown', (e) => { if (e.key === 'Enter') E.title.blur(); });
    E.undoBtn.addEventListener('click', undo); E.redoBtn.addEventListener('click', redo);
    $('psZoomIn').addEventListener('click', () => zoomStep(1)); $('psZoomOut').addEventListener('click', () => zoomStep(-1));
    $('psFitBtn').addEventListener('click', () => fitView());
    E.iconBtn.addEventListener('click', () => { S.iconOverlay = !S.iconOverlay; updateTopbar(); requestRender(); });
    E.tileBtn.addEventListener('click', () => { S.tilePreview = !S.tilePreview; updateTopbar(); fitView(); });
    $('psSaveBtn').addEventListener('click', quickSave); $('psExportBtn').addEventListener('click', () => openExportModal('png'));
    $('psSideToggle').addEventListener('click', () => { E.side.classList.toggle('ps-collapsed'); requestRender(); });
    E.guidesBtn.addEventListener('click', () => setSmartGuides(!S.smartGuides));
    syncGuidesUI();

    // selection / size bar on the canvas (works with every tool)
    $('psSelDeselect').addEventListener('click', deselectAnywhere);
    $('psSelInvert').addEventListener('click', () => { finishInteractions('tool'); invertSelection(); });
    $('psSelCrop').addEventListener('click', cropToSelection);

    // toolbar
    E.toolbar.querySelectorAll('[data-ps-tool]').forEach((b) => b.addEventListener('click', () => setTool(b.dataset.psTool)));
    E.moreBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (!E.moreMenu.hidden) { E.moreMenu.hidden = true; return; }
      const pr = panel.getBoundingClientRect(), br = E.moreBtn.getBoundingClientRect();
      E.moreMenu.style.left = (br.right - pr.left + 6) + 'px'; E.moreMenu.hidden = false;
      E.moreMenu.style.top = clamp(br.top - pr.top - 120, 6, Math.max(6, pr.height - E.moreMenu.offsetHeight - 6)) + 'px';
    });
    E.moreMenu.querySelectorAll('[data-ps-tool]').forEach((b) => b.addEventListener('click', () => setTool(b.dataset.psTool)));
    $('psMenuCanvasFlip').addEventListener('click', () => { E.moreMenu.hidden = true; S.viewMirror = !S.viewMirror; updateHint(); requestRender(); });
    $('psMenuResize').addEventListener('click', openResizeModal);
    E.sizeBtn = $('psSizeBtn'); if (E.sizeBtn) E.sizeBtn.addEventListener('click', openResizeModal);
    const menuDo = (id, fn) => $(id).addEventListener('click', () => { E.moreMenu.hidden = true; if (S.doc) fn(); });
    menuDo('psMenuCropSel', cropToSelection);
    menuDo('psMenuRotR', () => rotateDoc(1)); menuDo('psMenuRotL', () => rotateDoc(-1));
    menuDo('psMenuFlipH', () => flipDoc('x')); menuDo('psMenuFlipV', () => flipDoc('y'));
    menuDo('psMenuGuides', () => setSmartGuides(!S.smartGuides));
    menuDo('psMenuRotViewL', () => rotateViewBy(-15)); menuDo('psMenuRotViewR', () => rotateViewBy(15)); menuDo('psMenuRotView0', () => setViewRotation(0));
    $('psRotBtn').addEventListener('click', () => setViewRotation(0));
    $('psMenuShortcuts').addEventListener('click', openShortcuts);
    $('psMenuEraseColor').addEventListener('click', () => { E.moreMenu.hidden = true; setFillMode('erase'); });
    $('psMenuGrid').addEventListener('click', () => { E.moreMenu.hidden = true; toggleGrid(); });
    $('psMenuGridSet').addEventListener('click', openGridModal);
    menuDo('psMenuTrim', trimCanvas);
    $('psMenuHistory').addEventListener('click', () => { if (S.doc) openHistory(); });
    try { const gr = JSON.parse(localStorage.getItem('ctsPaintGrid') || 'null'); if (gr && typeof gr === 'object') Object.assign(S.grid, { on: !!gr.on, pixel: gr.pixel !== false, size: clamp(+gr.size || 32, 2, 1024) }); } catch (e) { /* ignore */ }
    syncGridUI();
    $('psSettingsBtn').addEventListener('click', openSettings);
    $('psStartSettingsBtn').addEventListener('click', openSettings);
    $('psCloseAppBtn').addEventListener('click', () => window.psCloseApp && window.psCloseApp());
    $('psStartCloseBtn').addEventListener('click', () => window.psCloseApp && window.psCloseApp());
    window.addEventListener('ps-fullscreen', (ev) => toast(ev.detail.fullscreen ? 'Fullscreen on — press Alt+Enter to leave' : 'Fullscreen off'));
    document.addEventListener('pointerdown', (e) => {
      if (!inited) return;
      if (!E.moreMenu.hidden && !E.moreMenu.contains(e.target) && !E.moreBtn.contains(e.target)) E.moreMenu.hidden = true;
      if (!E.picker.hidden && !E.picker.contains(e.target) && (!CP.anchor || !CP.anchor.contains(e.target))) closePicker();
      if (!E.shapeMenu.hidden && !E.shapeMenu.contains(e.target) && !(e.target.closest && e.target.closest('.ps-shape-all'))) closeShapeMenu();
    }, true);

    // canvas
    E.view.addEventListener('pointerdown', onPointerDown);
    E.view.addEventListener('pointermove', onPointerMove);
    E.view.addEventListener('pointerup', onPointerUp);
    E.view.addEventListener('pointercancel', onPointerUp);
    E.view.addEventListener('pointerleave', () => { if (!DR) { R.hover = null; if (CV.active) { CV.hover = null; curvePreview(); } requestRender(); } });
    E.view.addEventListener('dblclick', () => { if (S.tool === 'curve' && CV.active) finishCurve(); });
    E.view.addEventListener('wheel', onWheel, { passive: false });
    E.view.addEventListener('contextmenu', (e) => e.preventDefault());
    try { new ResizeObserver(() => requestRender()).observe(E.stage); } catch (e) { window.addEventListener('resize', requestRender); }

    // drag & drop images / projects
    const dropTarget = panel;
    dropTarget.addEventListener('dragover', (e) => {
      if (dragLayerId || !e.dataTransfer || !Array.from(e.dataTransfer.types || []).includes('Files')) return;
      e.preventDefault(); if (!E.editor.hidden) E.stage.classList.add('ps-dropping');
    });
    dropTarget.addEventListener('dragleave', (e) => { if (!panel.contains(e.relatedTarget)) E.stage.classList.remove('ps-dropping'); });
    dropTarget.addEventListener('drop', async (e) => {
      if (dragLayerId) return;
      const files = e.dataTransfer && Array.from(e.dataTransfer.files || []); E.stage.classList.remove('ps-dropping');
      if (!files || !files.length) return;
      e.preventDefault();
      const f = files[0];
      if (/\.ctspaint$/i.test(f.name)) { if (f.pywebviewFullPath) openProjectPath(f.pywebviewFullPath); else openProjectFile(f); return; }
      if (!f.type.startsWith('image/')) { toast('Drop a PNG, JPG or WebP image'); return; }
      if (E.editor.hidden || !S.doc) { openImageAsDoc(f); return; }
      try { for (const file of files.filter((x) => x.type.startsWith('image/'))) addImageLayer(await loadImageFromFile(file), file.name.replace(/\.[^.]+$/, '')); } catch (er) { toast(er.message); }
    });

    // colors
    renderSwatches(E.palette, PALETTE, (c) => setColor(c)); renderRecent();
    try { S.myColors = (JSON.parse(localStorage.getItem('ctsPaintMyColors') || '[]') || []).map(normHex).filter(Boolean).slice(0, 40); } catch (e) { S.myColors = []; }
    renderMyColors(); setColor2(S.color2);
    E.color2Btn.addEventListener('click', () => openPicker(E.color2Btn, S.color2, (hex) => { setColor2(hex); if (S.tool === 'gradient') buildContext(); }));
    $('psColorSwap').addEventListener('click', swapColors);
    $('psMyColorAdd').addEventListener('click', () => addMyColor(S.color));
    renderSwatches(E.pickPalette, PALETTE, (c) => { const { r, g, b } = hexToRgb(c); const hv = rgbToHsv(r, g, b); CP.h = hv.h; CP.s = hv.s; CP.v = hv.v; pickerEmit(); });
    E.colorBtn.addEventListener('click', () => openPicker(E.colorBtn, S.color, (hex) => setColor(hex, true)));
    E.hexInput.addEventListener('change', () => { const v = normHex(E.hexInput.value); if (v) setColor(v, true); else E.hexInput.value = S.color.toUpperCase(); });
    E.hexInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') E.hexInput.blur(); });
    bindPickerCanvas(E.pickSV, 'sv'); bindPickerCanvas(E.pickHue, 'hue');
    buildPickSliders();
    E.picker.querySelectorAll('[data-ps-ptab]').forEach((b) => b.addEventListener('click', () => {
      E.picker.querySelectorAll('[data-ps-ptab]').forEach((x) => x.classList.toggle('ps-on', x === b));
      E.picker.querySelectorAll('[data-ps-ppage]').forEach((pg) => { pg.hidden = pg.dataset.psPpage !== b.dataset.psPtab; });
      try { localStorage.setItem('ctsPaintPickTab', b.dataset.psPtab); } catch (e) { /* ignore */ }
      drawPicker();
    }));
    try { const pt = localStorage.getItem('ctsPaintPickTab'); const b = pt && E.picker.querySelector(`[data-ps-ptab="${pt}"]`); if (b) b.click(); } catch (e) { /* ignore */ }
    $('psPickHarmonyKind').addEventListener('change', drawHarmony);
    $('psPickHarmonySave').addEventListener('click', () => { const cols = harmonyColors(); let n = 0; for (const c of cols) { const x = normHex(c); if (x && !S.myColors.includes(x) && S.myColors.length < 40) { S.myColors.push(x); n++; } } saveMyColors(); renderMyColors(); toast(n ? `Saved ${n} colors to My colors` : 'Those colors are already saved'); });
    E.pickHex.addEventListener('change', () => { const v = normHex(E.pickHex.value); if (!v) return; const { r, g, b } = hexToRgb(v); const hv = rgbToHsv(r, g, b); CP.h = hv.h; CP.s = hv.s; CP.v = hv.v; pickerEmit(); });

    // side tabs
    panel.querySelectorAll('[data-ps-tab]').forEach((b) => b.addEventListener('click', () => {
      const tab = b.dataset.psTab;
      panel.querySelectorAll('[data-ps-tab]').forEach((x) => x.classList.toggle('ps-on', x === b));
      panel.querySelectorAll('[data-ps-page]').forEach((pg) => { pg.hidden = pg.dataset.psPage !== tab; });
      finishInteractions('tool'); discardPreview(); FX.touched = false;
      setTimeout(() => panel.querySelectorAll('[data-ps-page]:not([hidden]) input[type="range"]').forEach(syncSlider), 0);
      if (tab === 'adjust') drawCurves();
    }));

    // layers panel
    $('psLayerAdd').addEventListener('click', () => addLayer());
    $('psLayerDup').addEventListener('click', duplicateLayer);
    E.layerMerge.addEventListener('click', mergeDown);
    E.layerDel.addEventListener('click', () => deleteLayer());
    E.layerUp.addEventListener('click', () => moveUnitStep(1));
    E.layerDown.addEventListener('click', () => moveUnitStep(-1));
    $('psLayerGroup').addEventListener('click', groupActive);
    $('psLayerMaskBtn').addEventListener('click', () => { const L = curLayer(); if (L && L.mask) setMaskEdit(true); else addMask(S.sel ? 'sel' : 'white'); });
    $('psFolderMerge').addEventListener('click', mergeGroup);
    $('psFolderUngroup').addEventListener('click', ungroup);
    $('psMaskAdd').addEventListener('click', () => addMask('white'));
    $('psMaskFromSel').addEventListener('click', () => addMask('sel'));
    $('psMaskHideAll').addEventListener('click', () => addMask('black'));
    $('psMaskEditLayer').addEventListener('click', () => setMaskEdit(false));
    $('psMaskEditMask').addEventListener('click', () => setMaskEdit(true));
    $('psMaskInvert').addEventListener('click', () => { setMaskEdit(true); filterLayer('invert(1)', 'Invert mask'); });
    $('psMaskToggle').addEventListener('click', () => toggleMaskOn());
    $('psMaskApply').addEventListener('click', () => deleteMask(true));
    $('psMaskDelete').addEventListener('click', () => deleteMask(false));
    $('psLayerImport').addEventListener('click', () => $('psFileLayer').click());
    $('psLayerClear').addEventListener('click', clearLayer);
    let opStart = null;
    E.layerOpacity.addEventListener('pointerdown', () => { const L = curLayer(); opStart = L ? L.opacity : null; });
    E.layerOpacity.addEventListener('input', () => { const L = curLayer(); if (!L) return; if (opStart == null) opStart = L.opacity; L.opacity = +E.layerOpacity.value / 100; E.layerOpacityVal.textContent = E.layerOpacity.value + '%'; R.cacheValid = false; invalidate(); });
    E.layerOpacity.addEventListener('change', () => {
      const L = curLayer(); if (!L || opStart == null) return; const a = opStart, b = L.opacity; opStart = null;
      if (a !== b) pushHistory({ label: 'Layer opacity', undo() { L.opacity = a; }, redo() { L.opacity = b; } });
      renderLayerList();
    });
    E.layerBlend.addEventListener('change', () => {
      const L = curLayer(); if (!L) return; const a = L.blend, b = E.layerBlend.value; L.blend = b;
      pushHistory({ label: 'Blend mode', undo() { L.blend = a; }, redo() { L.blend = b; } }); invalidate();
    });
    E.layerAlphaLock.addEventListener('change', () => { const L = curLayer(); if (L) { L.alphaLock = E.layerAlphaLock.checked; markDirty(); renderLayerList(); if (L.alphaLock) toast('Now you can only paint where this layer already has color'); } });
    E.layerClip.addEventListener('change', () => setLayerClip(curLayer(), E.layerClip.checked));
    $('psLayerViaCopy').addEventListener('click', () => layerVia(false));
    $('psLayerViaCut').addEventListener('click', () => layerVia(true));
    $('psLayerSelPix').addEventListener('click', () => selectLayerPixels());
    $('psLayerTrim').addEventListener('click', trimCanvas);
    $('psLayerMergeVis').addEventListener('click', mergeVisible);
    $('psLayerFlatten').addEventListener('click', flattenImage);
    E.layerRef.addEventListener('change', () => { const L = curLayer(); if (L) { L.reference = E.layerRef.checked; if (L.reference && L.opacity === 1) { L.opacity = 0.5; syncLayerProps(); } markDirty(); invalidate(); renderLayerList(); } });

    // adjust
    panel.querySelectorAll('[data-ps-adj]').forEach((inp) => inp.addEventListener('input', () => { ADJ[inp.dataset.psAdj] = +inp.value; inp.nextElementSibling.textContent = inp.value; schedulePreview(); }));
    $('psAdjReset').addEventListener('click', resetAdjustUI);
    E.curves = $('psCurves'); bindCurves(); drawCurves();
    $('psRemoveBg').addEventListener('click', removeBackground);
    $('psAdjApply').addEventListener('click', () => applyPreviewToLayer('Adjust'));
    const cmp = $('psAdjCompare');
    cmp.addEventListener('pointerdown', () => { PV.hold = true; liveChanged(); });
    ['pointerup', 'pointerleave', 'pointercancel'].forEach((ev) => cmp.addEventListener(ev, () => { if (PV.hold) { PV.hold = false; liveChanged(); } }));
    panel.querySelectorAll('[data-ps-quick]').forEach((b) => b.addEventListener('click', () => {
      const q = b.dataset.psQuick;
      if (q === 'flipH') flipActive('x'); else if (q === 'flipV') flipActive('y');
      else if (q === 'invert') filterLayer('invert(1)', 'Invert'); else if (q === 'gray') filterLayer('grayscale(1)', 'Black & white'); else if (q === 'offset') offsetHalf();
      else if (q === 'auto') autoFix(); else if (q === 'sepia') filterLayer('sepia(1)', 'Sepia');
    }));

    // effects: tiles for every effect, one settings card that adapts to the chosen effect
    const fxRows = [...panel.querySelectorAll('[data-fx-row]')];
    for (const [kind, def] of Object.entries(FX_DEFS)) {
      const tile = h('button', { type: 'button', class: 'ps-fx-tile' + (kind === FX.kind ? ' ps-on' : ''), 'data-ps-fx': kind, 'data-tip': def.tip }, icon(def.icon), h('span', null, def.label));
      $(def.group === 'style' ? 'psFxStyleGrid' : 'psFxVideoGrid').appendChild(tile);
    }
    const fxSync = () => {
      const def = FX_DEFS[FX.kind], P = fxParams();
      $('psFxName').textContent = def.label;
      $('psFxDesc').textContent = def.tip.split('|')[1] || '';
      fxRows.forEach((row, i) => {
        const sd = def.sliders[i]; row.hidden = !sd; if (!sd) return;
        const [key, label, min, max] = sd, inp = row.querySelector('input'), out = row.querySelector('.ps-ctx-val');
        row.querySelector('label').textContent = label; row.dataset.key = key;
        inp.min = min; inp.max = max; inp.value = P[key]; out.textContent = P[key];
      });
      const sel = $('psFxMode');
      $('psFxModeRow').hidden = !def.modes;
      if (def.modes) {
        $('psFxModeLabel').textContent = def.modeLabel || 'Style';
        sel.innerHTML = ''; for (const [v, t] of def.modes) sel.appendChild(h('option', { value: v }, t));
        sel.value = P.mode;
      }
      const nc = def.colors || 0;
      $('psFxColorRow').hidden = !nc && !def.seed;
      $('psFxColorLabel').textContent = nc ? (def.colorLabel || 'Color') : '';
      E.fxColor.hidden = nc < 1; E.fxColor2.hidden = nc < 2;
      E.fxColor.style.background = P.c1; E.fxColor2.style.background = P.c2;
      $('psFxShuffle').hidden = !def.seed;
      $('psFxApply').lastChild.textContent = FX.kind === 'pixel' ? ' Apply pixelate' : ' Apply effect';
      setTimeout(() => E.panel.querySelectorAll('[data-ps-page="effects"] input[type="range"]').forEach(syncSlider), 0);
    };
    panel.querySelectorAll('[data-ps-fx]').forEach((b) => b.addEventListener('click', () => {
      panel.querySelectorAll('[data-ps-fx]').forEach((x) => x.classList.toggle('ps-on', x === b));
      FX.kind = b.dataset.psFx;
      FX.touched = true; fxSync(); schedulePreview();
    }));
    fxRows.forEach((row) => {
      const inp = row.querySelector('input'), out = row.querySelector('.ps-ctx-val');
      inp.addEventListener('input', () => { const key = row.dataset.key; if (!key) return; fxParams()[key] = +inp.value; out.textContent = inp.value; FX.touched = true; schedulePreview(); });
    });
    $('psFxMode').addEventListener('change', (e) => { fxParams().mode = e.target.value; FX.touched = true; schedulePreview(); });
    E.fxColor.addEventListener('click', () => openPicker(E.fxColor, fxParams().c1, (hex) => { fxParams().c1 = hex; E.fxColor.style.background = hex; FX.touched = true; schedulePreview(); }));
    E.fxColor2.addEventListener('click', () => openPicker(E.fxColor2, fxParams().c2, (hex) => { fxParams().c2 = hex; E.fxColor2.style.background = hex; FX.touched = true; schedulePreview(); }));
    $('psFxShuffle').addEventListener('click', () => { FX.seed = (FX.seed % 9973) + 1; FX.touched = true; schedulePreview(); });
    $('psFxPreview').addEventListener('change', (e) => { FX.preview = e.target.checked; FX.touched = true; schedulePreview(); });
    $('psFxApply').addEventListener('click', () => applyPreviewToLayer('Effect'));
    fxSync();

    // text panel
    E.textInput.addEventListener('input', () => updateText({ str: E.textInput.value }));
    E.textFont.addEventListener('change', () => {
      const fam = E.textFont.value; updateText({ font: fam });
      if (!FONTS.isReady(fam)) {
        if (FONTS.needsDownload(fam)) toast(`Downloading “${fam}” (one time)…`);
        FONTS.ensure(fam).then((ok) => {
          if (TX.layer && TX.layer.text && TX.layer.text.font === fam) { renderTextLayer(TX.layer); }
          if (!ok) toast(FONTS.lastError || `Couldn't load “${fam}”`); else if (FONTS.justDownloaded === fam) toast(`“${fam}” is ready — it works offline now`);
        });
      }
    });
    $('psFontAdd').addEventListener('click', () => $('psFontFile').click());
    $('psFontFile').addEventListener('change', async (e) => {
      const f = e.target.files[0]; e.target.value = ''; if (!f) return;
      toast('Adding font…');
      const fam = await FONTS.upload(f);
      if (!fam) { toast(FONTS.lastError || 'Could not add that font'); return; }
      FONTS.fillAll(); E.textFont.value = fam; updateText({ font: fam }); syncTextPanel();
      toast(`Added “${fam}” — it's now in every font list in Create Tools Studio`);
    });
    E.textSize.addEventListener('input', () => updateText({ size: +E.textSize.value }));
    E.textOutline.addEventListener('input', () => updateText({ outline: +E.textOutline.value }));
    E.textShadow.addEventListener('change', () => updateText({ shadow: E.textShadow.checked }));
    E.textGlow.addEventListener('change', () => updateText({ glow: E.textGlow.checked }));
    E.textBold.addEventListener('click', () => { const t = TX.layer && TX.layer.text; if (t) updateText({ bold: !t.bold }); });
    panel.querySelectorAll('[data-ps-talign]').forEach((b) => b.addEventListener('click', () => updateText({ align: b.dataset.psTalign })));
    panel.querySelectorAll('[data-ps-tstyle]').forEach((b) => b.addEventListener('click', () => {
      const t = TX.layer && TX.layer.text; if (!t) return; const st = TEXT_STYLES[b.dataset.psTstyle];
      updateText({ style: b.dataset.psTstyle, outline: Math.round(t.size * st.outlineK), shadow: st.shadow, glow: st.glow, outlineColor: st.glow && t.outlineColor === '#000000' ? '#ffffff' : t.outlineColor });
    }));
    E.textColor.addEventListener('click', () => { const t = TX.layer && TX.layer.text; if (t) openPicker(E.textColor, t.color, (hex) => updateText({ color: hex })); });
    E.textOutlineColor.addEventListener('click', () => { const t = TX.layer && TX.layer.text; if (t) openPicker(E.textOutlineColor, t.outlineColor, (hex) => updateText({ outlineColor: hex })); });
    $('psTextDone').addEventListener('click', closeTextEditor);
    $('psTextDelete').addEventListener('click', () => { const L = TX.layer; if (!L) return; if (TX.isNew) { L.text.str = ''; closeTextEditor(); } else { TX.layer = null; E.textPanel.hidden = true; L.text = JSON.parse(TX.before); renderTextLayer(L); deleteLayer(L); } });
    E.textInput.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); closeTextEditor(); } });

    // modal backdrop click closes
    E.modalBack.addEventListener('pointerdown', (e) => { if (e.target === E.modalBack) closeModal(); });

    // keyboard & clipboard
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', () => { S.spaceDown = false; S.altDown = false; if (inited) updateCursor(); });
    document.addEventListener('paste', onPaste);

    bindRefWin();
    bindSlides();
    bindTooltips();
    bindFiles();
    showRecover();
    setTool('brush');
    return true;
  }
  function toastStart(msg) { const box = $('psCustomBox'); let n = box.querySelector('.ps-note'); if (!n) { n = h('div', { class: 'ps-note', style: 'width:100%;color:#ef4444;' }); box.appendChild(n); } n.textContent = msg; }

  // ------------------------------------------------------------------
  // Lifecycle (start-up / leaving)
  // ------------------------------------------------------------------
  function onActivate() {
    if (!init()) return;
    if (S.doc && !E.editor.hidden) { startAutosaveTimer(); R.cacheValid = false; R.compDirty = true; requestRender(); }
    else showRecover();
  }
  function onDeactivate() {
    if (!inited) return;
    finishInteractions('tool');
    closePicker(); if (modalOpen()) closeModal(); E.moreMenu.hidden = true;
    stopAutosaveTimer();
    const done = () => { freeWork(); };
    if (S.doc) autosave().then(done, done); else done();
  }
  // Fonts: fill the font picker once the app is idle
  const bootFonts = () => FONTS.load().then(() => FONTS.fillAll());
  if (window.requestIdleCallback) requestIdleCallback(bootFonts, { timeout: 5000 }); else setTimeout(bootFonts, 1500);

  // Called by the app right before the window closes: keep the last drawing as a backup
  window.psBeforeClose = async () => {
    try { if (inited && S.doc) { finishInteractions('tool'); for (let i = 0; autosaveBusy && i < 80; i++) await new Promise((r) => setTimeout(r, 50)); await autosave(true); } } catch (e) { /* ignore */ }
    window.__psBackupDone = true;
    return true;
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => onActivate()); else onActivate();

  // Small debug/test surface
  window.psPaint = { state: S, createDoc, setTool, undo, redo, setColor, fitView, setSmartGuides, setActive: setActiveLayer, _activate: onActivate, _deactivate: onDeactivate,
    _t: { gifEncode, gifPalette, gifIndex, drawTransition, TRANSITIONS, openPlayer, closePlayer, newSlide, duplicateSlide, deleteSlide, gotoSlide, moveSlide, serializeProject, buildDocFromLayers, composeSlideFull, addMask, deleteMask, groupActive, ungroup, mergeGroup, moveUnitTo, moveUnitStep, setMaskEdit, PL, recognizeShape, openBrushStudio, blendDraw, SHAPE_LIST, H, growSelection, addLayer, contentBounds, rotateDoc, flipDoc, cropDoc, FX_DEFS, doFill, setFillMode, mergeVisible, flattenImage, layerVia, selectLayerPixels, setLayerClip, trimCanvas, swapColors, toggleGrid, flatten, ADJ, adjustCanvas, jumpHistory, openHistory, selectAll } };
})();
