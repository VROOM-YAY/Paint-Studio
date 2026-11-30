// =====================================================================
// Paint Studio — translations
// ---------------------------------------------------------------------
// The app is written in English. This file swaps the English text on screen
// (buttons, menus, tips, messages, dialogs) for the chosen language, live,
// without touching the drawing code: it watches the page and translates
// every piece of text the moment it appears.
//
//   i18n/keys.js   every English string, by id
//   i18n/xx.js     PSI18N.add('xx', { id: 'translation', ... })
//
// In a key, {} stands for something filled in by the app (a name, a number…) and {#} for a number only.
// A translation can use {} in the same order, or {1} {2} … to reorder them.
// Missing translations simply stay in English.
// =====================================================================
(function () {
  'use strict';
  const LANGS = [
    ['en', 'English'],
    ['es', 'Español'],
    ['pt', 'Português (Brasil)'],
    ['fr', 'Français'],
    ['de', 'Deutsch'],
    ['id', 'Bahasa Indonesia'],
    ['ru', 'Русский'],
    ['ja', '日本語'],
    ['zh', '简体中文'],
  ];
  const HTML_LANG = { en: 'en', es: 'es', pt: 'pt-BR', fr: 'fr', de: 'de', id: 'id', ru: 'ru', ja: 'ja', zh: 'zh-CN' };
  const STORE = 'ps-language';
  const ATTRS = ['title', 'placeholder', 'data-tip', 'aria-label', 'alt', 'label'];
  // Text the user owns (layer and file names, paths) is never translated…
  const USER_TEXT = '.ps-file-name, .ps-file-where, .ps-layer-name, [translate="no"], [data-no-i18n]';
  // …except the default names the app gives new layers
  const DEFAULT_NAME = /^(Background|(Layer|Folder|Text) \d+)$/;

  const packs = {};
  let lang = 'en';
  let dict = null; // Map english -> translation
  let pats = []; // [{ re, out }]
  const cache = new Map();
  const textRec = new WeakMap(); // text node -> { o: english, t: shown }
  const attrRec = new WeakMap(); // element -> { attr: { o, t } }

  const esc = (s) => s.replace(/[.*+?^$()|[\]\\]/g, '\\$&');
  function fill(out, groups) {
    let n = 0;
    return out.replace(/\{(\d*)\}/g, (m, k) => {
      const g = groups[k ? +k - 1 : n++];
      if (g === undefined) return '';
      const t = g.trim() && lookup(g.trim());
      return t ? g.replace(g.trim(), t) : g;
    });
  }
  function lookup(core) {
    if (!dict) return null;
    const hit = dict.get(core);
    if (hit !== undefined) return hit;
    if (cache.has(core)) return cache.get(core);
    let res = null;
    const pieces = (sep) => {
      const joined = core.split(sep).map((p) => lookup(p.trim()) || p).join(sep);
      return joined !== core ? joined : null;
    };
    if (core.includes('|')) res = pieces('|'); // "Title|Description" tips
    else {
      for (const p of pats) {
        const m = p.re.exec(core);
        if (m) { res = fill(p.out, m.slice(1)); break; }
      }
      if (res == null && core.includes(' • ')) res = pieces(' • '); // "Blend • 50% • Mask off"
    }
    if (cache.size > 6000) cache.clear();
    cache.set(core, res);
    return res;
  }
  // Translate one string, keeping the spaces around it
  function tr(s) {
    if (!dict || !s || !/[A-Za-z]/.test(s)) return null;
    const m = /^(\s*)([\s\S]*?)(\s*)$/.exec(s);
    const core = m[2].replace(/\s+/g, ' ');
    const t = lookup(core);
    return t == null ? null : m[1] + t + m[3];
  }

  function build() {
    dict = null; pats = []; cache.clear();
    const pack = packs[lang];
    const keys = window.PS_I18N_KEYS || {};
    if (lang === 'en' || !pack) return;
    dict = new Map();
    for (const id in pack) {
      const en = keys[id], out = pack[id];
      if (!en || !out) continue;
      if (en.includes('{}') || en.includes('{#}')) {
        // {} = any text, {#} = a number
        const re = new RegExp('^' + en.split(/(\{#?\})/).map((part) => part === '{}' ? '([\\s\\S]*?)' : part === '{#}' ? '(\\d+)' : esc(part)).join('') + '$');
        pats.push({ re, out, w: en.replace(/\{#?\}/g, '').length });
      } else {
        dict.set(en, out);
        // "Saved:" + a file name, "Could not open:" + a reason…
        if (/:$/.test(en)) pats.push({ re: new RegExp('^' + esc(en) + ' ([\\s\\S]+)$'), out: out + ' {}', w: en.length });
      }
    }
    pats.sort((a, b) => b.w - a.w); // most specific first
  }

  // ---- applying to the page ----
  function skipText(node, en) {
    const p = node.parentElement;
    if (!p) return true;
    const tag = p.tagName;
    if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'TEXTAREA' || p.isContentEditable) return true;
    if (p.closest(USER_TEXT)) {
      // default layer names may be translated; anything the user typed may not
      if (p.matches('.ps-layer-name') && DEFAULT_NAME.test(en.trim())) return false;
      return !p.closest('.ps-layer-name') || p.matches('.ps-layer-name');
    }
    return false;
  }
  function doText(node) {
    const cur = node.nodeValue;
    if (!cur) return;
    const rec = textRec.get(node);
    const en = rec && cur === rec.t ? rec.o : cur;
    if (skipText(node, en)) return;
    const out = lang === 'en' ? en : (tr(en) ?? en);
    if (out !== cur) node.nodeValue = out;
    if (out !== en) textRec.set(node, { o: en, t: out }); else if (rec) textRec.delete(node);
  }
  function doAttr(el, name) {
    const cur = el.getAttribute(name);
    if (cur == null || el.closest('[translate="no"]')) return;
    let recs = attrRec.get(el);
    const rec = recs && recs[name];
    const en = rec && cur === rec.t ? rec.o : cur;
    const out = lang === 'en' ? en : (tr(en) ?? en);
    if (out !== cur) el.setAttribute(name, out);
    if (out !== en) { if (!recs) attrRec.set(el, (recs = {})); recs[name] = { o: en, t: out }; } else if (rec) delete recs[name];
  }
  const ATTR_SEL = ATTRS.map((a) => '[' + a + ']').join(',');
  function doTree(root) {
    if (!root) return;
    if (root.nodeType === 3) { doText(root); return; }
    if (root.nodeType !== 1 && root.nodeType !== 11) return;
    if (root.nodeType === 1) {
      if (root.tagName === 'SCRIPT' || root.tagName === 'STYLE') return;
      for (const a of ATTRS) if (root.hasAttribute(a)) doAttr(root, a);
    }
    const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let n = w.nextNode(); n; n = w.nextNode()) doText(n);
    root.querySelectorAll(ATTR_SEL).forEach((el) => { for (const a of ATTRS) if (el.hasAttribute(a)) doAttr(el, a); });
  }

  let observer = null;
  function watch() {
    if (observer || !document.body) return;
    observer = new MutationObserver((list) => {
      if (lang === 'en' && !dict) {
        // still put back English on nodes translated earlier
        for (const r of list) if (r.type === 'characterData' && textRec.has(r.target)) doText(r.target);
        return;
      }
      for (const r of list) {
        if (r.type === 'childList') r.addedNodes.forEach(doTree);
        else if (r.type === 'characterData') doText(r.target);
        else if (r.type === 'attributes') doAttr(r.target, r.attributeName);
      }
    });
    observer.observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ATTRS });
  }

  function readSaved() {
    try { return localStorage.getItem(STORE) || 'en'; } catch (e) { return 'en'; }
  }
  function setLanguage(code, opts) {
    if (!LANGS.some((l) => l[0] === code)) code = 'en';
    const changed = code !== lang;
    lang = code;
    build();
    document.documentElement.lang = HTML_LANG[code] || code;
    if (document.body) doTree(document.body);
    try { localStorage.setItem(STORE, code); } catch (e) { /* ignore */ }
    if (!(opts && opts.noSave)) {
      const api = window.pywebview && window.pywebview.api;
      if (api && api.set_language) { try { api.set_language(code); } catch (e) { /* ignore */ } }
    }
    if (changed) window.dispatchEvent(new CustomEvent('ps-language', { detail: { lang: code } }));
    return code;
  }

  window.PSI18N = {
    languages: LANGS,
    add(code, pack) { packs[code] = Object.assign(packs[code] || {}, pack); if (code === lang) { build(); if (document.body) doTree(document.body); } },
    get lang() { return lang; },
    setLanguage,
    t(s) { return tr(String(s)) ?? String(s); }, // for code that wants a translated string directly
  };

  // Start: hide the page for a blink so English never flashes before the translation
  lang = readSaved();
  if (lang !== 'en') document.documentElement.classList.add('ps-i18n-wait');
  document.addEventListener('DOMContentLoaded', () => {
    setLanguage(lang, { noSave: true });
    watch();
    document.documentElement.classList.remove('ps-i18n-wait');
  });
  // The app's own settings file is the source of truth (in case the browser storage was cleared)
  window.addEventListener('pywebviewready', async () => {
    const api = window.pywebview && window.pywebview.api;
    if (!api || !api.get_app_settings) return;
    try {
      const r = await api.get_app_settings();
      if (r && r.language && r.language !== lang) setLanguage(r.language, { noSave: true });
      else if (r && !r.language && lang !== 'en' && api.set_language) api.set_language(lang);
    } catch (e) { /* ignore */ }
  });
})();
