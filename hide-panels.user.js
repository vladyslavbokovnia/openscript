// ==UserScript==
// @name         Прятать панели при прокрутке
// @namespace    http://tampermonkey.net/
// @version      1.1
// @description  На любых сайтах прячет закреплённые панели (шапки, нижние меню) при прокрутке вниз и возвращает при прокрутке вверх. Панели, которые не спрятались, можно выбрать вручную
// @author       Vlad
// @match        *://*/*
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_registerMenuCommand
// @updateURL    https://raw.githubusercontent.com/vladyslavbokovnia/openscript/main/hide-panels.user.js
// @downloadURL  https://raw.githubusercontent.com/vladyslavbokovnia/openscript/main/hide-panels.user.js
// @run-at       document-idle
// ==/UserScript==

(function () {
  'use strict';
  if (window.top !== window.self) return;

  // ── Настройки ──────────────────────────────────────────────────────────────
  const host = location.hostname;
  const get = (k, d) => { try { const v = GM_getValue(k, d); return v === undefined ? d : v; } catch { return d; } };
  const put = (k, v) => { try { GM_setValue(k, v); } catch {} };
  let enabled = get('enabled', true);       // всё выключено/включено
  let sides = get('sides', false);          // прятать и боковые панели
  let thr = get('thr', 10);                 // сколько пикселей прокрутки в одну сторону нужно для реакции
  let off = get('offSites', []);            // сайты, где скрипт отключён
  if (!Array.isArray(off)) off = [];
  let custom = get('custom', {});           // выбранные вручную панели: { сайт: [{ sel, side }] }
  if (!custom || typeof custom !== 'object' || Array.isArray(custom)) custom = {};
  const siteOff = () => off.includes(host);
  const active = () => enabled && !siteOff();

  const SIDES = ['__hp-t', '__hp-b', '__hp-l', '__hp-r'];
  const SIDE_NAME = { '__hp-t': '↑ вверх', '__hp-b': '↓ вниз', '__hp-l': '← влево', '__hp-r': '→ вправо' };

  // ── Стиль ──────────────────────────────────────────────────────────────────
  // Прячем свойством translate (не transform), чтобы не ломать собственные transform сайта.
  const HIDE = 'html.__hp-hide ';
  const st = document.createElement('style');
  st.textContent =
    '.__hp{transition:translate .22s ease,opacity .22s ease!important}' +
    HIDE + '.__hp-t{translate:0 -120%!important;opacity:0!important;pointer-events:none!important}' +
    HIDE + '.__hp-b{translate:0 120%!important;opacity:0!important;pointer-events:none!important}' +
    HIDE + '.__hp-l{translate:-120% 0!important;opacity:0!important;pointer-events:none!important}' +
    HIDE + '.__hp-r{translate:120% 0!important;opacity:0!important;pointer-events:none!important}';
  (document.head || document.documentElement).appendChild(st);

  // ── Поиск панелей ──────────────────────────────────────────────────────────
  const panels = new Map();                 // элемент -> класс стороны (__hp-t/b/l/r)
  let seen = new WeakSet();
  const SKIP_TAGS = new Set(['HTML', 'BODY', 'HEAD', 'SCRIPT', 'STYLE', 'LINK', 'META', 'TH', 'TD', 'TR', 'THEAD', 'TBODY']);

  function sideOf(el) {
    const cs = getComputedStyle(el);
    const pos = cs.position;
    if (pos !== 'fixed' && pos !== 'sticky') return null;
    if (cs.display === 'none' || cs.visibility === 'hidden') return null;
    if (el.closest('[role="dialog"],[aria-modal="true"],dialog')) return null;     // модальные окна не трогаем
    const r = el.getBoundingClientRect();
    const vw = window.innerWidth, vh = window.innerHeight;
    if (r.width <= 0 || r.height <= 0) return null;
    if (r.width * r.height > vw * vh * 0.5) return null;                           // оверлеи на пол-экрана
    const wide = r.width >= vw * 0.5;
    if (pos === 'sticky') {
      if (!wide || r.height > vh * 0.25) return null;
      const top = parseFloat(cs.top), bottom = parseFloat(cs.bottom);
      if (!isNaN(top) && top <= vh * 0.15) return '__hp-t';
      if (!isNaN(bottom) && bottom <= vh * 0.15) return '__hp-b';
      return null;
    }
    if (wide && r.height <= vh * 0.35) {
      if (r.top <= 8) return '__hp-t';
      if (r.bottom >= vh - 8) return '__hp-b';
    }
    if (sides && r.height >= vh * 0.5 && r.width <= vw * 0.4) {
      if (r.left <= 8) return '__hp-l';
      if (r.right >= vw - 8) return '__hp-r';
    }
    return null;
  }

  function classify(el) {
    if (!(el instanceof Element) || seen.has(el)) return;
    seen.add(el);
    if (SKIP_TAGS.has(el.tagName) || el.classList.contains('__hp') || el.hasAttribute('data-hp-ui')) return;
    for (let p = el.parentElement; p; p = p.parentElement) if (p.classList.contains('__hp')) return;   // родитель уже панель
    let side = null;
    try { side = sideOf(el); } catch {}
    if (side) { panels.set(el, side); el.classList.add('__hp', side); }
  }

  // Панели, выбранные вручную: применяем по сохранённым селекторам
  function applyCustom() {
    for (const it of (custom[host] || [])) {
      let list;
      try { list = document.querySelectorAll(it.sel); } catch { continue; }
      for (const el of list) {
        if (SKIP_TAGS.has(el.tagName) || el.hasAttribute('data-hp-ui')) continue;
        if (panels.get(el) === it.side && el.classList.contains(it.side)) continue;
        el.classList.remove(...SIDES);
        panels.set(el, it.side);
        el.classList.add('__hp', it.side);
      }
    }
  }

  function scanAll() {
    if (!document.body) return;
    const all = document.body.getElementsByTagName('*');
    let i = 0;
    (function chunk() {
      const end = Math.min(i + 400, all.length);
      for (; i < end; i++) classify(all[i]);
      if (i < all.length) setTimeout(chunk, 0);
      else applyCustom();
    })();
  }
  function rescan() { seen = new WeakSet(); scanAll(); }

  // Новые узлы (ленивая подгрузка, SPA)
  let added = new Set(), addT = null;
  new MutationObserver(muts => {
    for (const m of muts) for (const n of m.addedNodes) if (n.nodeType === 1) added.add(n);
    if (addT) return;
    addT = setTimeout(() => {
      addT = null;
      const nodes = [...added]; added = new Set();
      for (const n of nodes) {
        if (!n.isConnected) continue;
        classify(n);
        const kids = n.getElementsByTagName('*');
        if (kids.length <= 1500) for (let i = 0; i < kids.length; i++) classify(kids[i]);
      }
      if ((custom[host] || []).length) applyCustom();
    }, 300);
  }).observe(document.documentElement, { childList: true, subtree: true });

  // ── Показ / скрытие ────────────────────────────────────────────────────────
  const root = document.documentElement;
  let hidden = false;
  let picking = false;
  function typing() {
    const a = document.activeElement;
    return !!a && (a.tagName === 'INPUT' || a.tagName === 'TEXTAREA' || a.tagName === 'SELECT' || a.isContentEditable);
  }
  function show() {
    if (!hidden) return;
    hidden = false; root.classList.remove('__hp-hide');
  }
  function hide() {
    if (hidden || picking || !active() || typing()) return;
    // фреймворки при перерисовке стирают чужие классы — возвращаем их
    for (const [el, side] of panels) {
      if (!el.isConnected) { panels.delete(el); continue; }
      if (!el.classList.contains('__hp')) el.classList.add('__hp', side);
    }
    if (!panels.size) return;
    hidden = true; root.classList.add('__hp-hide');
  }

  // ── Прокрутка: окно или любой крупный прокручиваемый блок ──────────────────
  const lastY = new WeakMap();
  let accum = 0;
  function onScroll(e) {
    if (!active()) { show(); return; }
    const t = e.target;
    let y;
    if (t === document || t === document.documentElement || t === document.body) {
      y = window.scrollY;
    } else if (t instanceof Element) {
      if (t.clientHeight < window.innerHeight * 0.5 || t.scrollHeight <= t.clientHeight) return;
      y = t.scrollTop;
    } else return;
    const prev = lastY.get(t);
    lastY.set(t, y);
    if (prev === undefined || y < 0) return;
    const d = y - prev;
    if (!d) return;
    if (y <= 20) { accum = 0; show(); return; }
    accum = (accum > 0) === (d > 0) ? accum + d : d;
    if (accum > thr) hide();
    else if (accum < -thr) show();
  }
  document.addEventListener('scroll', onScroll, { capture: true, passive: true });
  document.addEventListener('focusin', () => { if (typing()) show(); }, true);

  // SPA: смена адреса — показать панели и пересканировать
  let lastUrl = location.href;
  setInterval(() => {
    if (location.href !== lastUrl) {
      lastUrl = location.href; accum = 0; show();
      setTimeout(rescan, 800);
    }
  }, 700);

  // ── Выбор панели вручную ───────────────────────────────────────────────────
  // CSS-селектор для элемента: по id, иначе по тегу/классам вверх по цепочке, пока не станет уникальным
  function pathOf(el) {
    const uniq = s => { try { const l = document.querySelectorAll(s); return l.length === 1 && l[0] === el; } catch { return false; } };
    const goodCls = c => c.length <= 32 && !c.startsWith('__hp') && !/\d{3,}/.test(c) && !/^(css|sc|jsx|emotion|styled)-/.test(c);
    const parts = [];
    for (let cur = el; cur && cur.nodeType === 1 && cur !== document.documentElement; cur = cur.parentElement) {
      let seg = cur.tagName.toLowerCase();
      const id = cur.id && !/\d{4,}/.test(cur.id) ? cur.id : '';
      if (id) {
        seg = '#' + CSS.escape(id);
      } else {
        const cls = [...cur.classList].filter(goodCls).slice(0, 2);
        if (cls.length) seg += cls.map(c => '.' + CSS.escape(c)).join('');
        const par = cur.parentElement;
        if (par && [...par.children].filter(n => n.matches(seg)).length > 1) {
          const idx = [...par.children].filter(n => n.tagName === cur.tagName).indexOf(cur) + 1;
          seg += ':nth-of-type(' + idx + ')';
        }
      }
      parts.unshift(seg);
      const s = parts.join(' > ');
      if (uniq(s)) return s;
    }
    return parts.join(' > ');
  }

  function describe(el) {
    const r = el.getBoundingClientRect();
    return el.tagName.toLowerCase() + (el.id ? '#' + el.id : '') +
      (el.classList.length ? '.' + [...el.classList].filter(c => !c.startsWith('__hp'))[0] : '') +
      ` (${Math.round(r.width)}×${Math.round(r.height)})`;
  }

  // К какому краю панель ближе — туда и будет уезжать
  function guessSide(el) {
    const r = el.getBoundingClientRect();
    const vw = window.innerWidth, vh = window.innerHeight;
    const d = { '__hp-t': r.top, '__hp-b': vh - r.bottom, '__hp-l': r.left, '__hp-r': vw - r.right };
    const keys = r.width >= vw * 0.5 ? ['__hp-t', '__hp-b'] : SIDES;
    return keys.reduce((a, b) => (d[b] < d[a] ? b : a));
  }

  const BLOCK = ['pointerdown', 'pointerup', 'mousedown', 'mouseup', 'touchstart', 'touchend', 'click', 'dblclick', 'contextmenu'];
  let picked = null, pickedSide = '__hp-t', trail = [];
  let boxEl = null, barEl = null, infoEl = null, sideBtn = null;

  const mk = (tag, css, txt) => {
    const n = document.createElement(tag);
    n.setAttribute('data-hp-ui', '');
    n.style.cssText = css;
    if (txt) n.textContent = txt;
    return n;
  };

  function blocker(e) {
    const t = e.target;
    if (t instanceof Element && t.hasAttribute('data-hp-ui')) return;   // наш интерфейс работает как обычно
    e.stopImmediatePropagation();                                       // сайт ничего не узнает о тапе
    if (e.type === 'click') { e.preventDefault(); pick(t); }
  }

  function pick(t) {
    if (!(t instanceof Element) || t === document.documentElement || t === document.body) return;
    let el = t;
    for (let p = t; p && p !== document.body; p = p.parentElement) {     // ближайший fixed/sticky предок — это и есть панель
      const pos = getComputedStyle(p).position;
      if (pos === 'fixed' || pos === 'sticky') { el = p; break; }
    }
    trail = [];
    setPicked(el);
  }

  function setPicked(el) {
    picked = el;
    pickedSide = guessSide(el);
    render();
  }

  function placeBox() {
    if (!picked || !boxEl) return;
    const r = picked.getBoundingClientRect();
    boxEl.style.left = r.left + 'px';
    boxEl.style.top = r.top + 'px';
    boxEl.style.width = r.width + 'px';
    boxEl.style.height = r.height + 'px';
    boxEl.style.display = 'block';
  }

  function render() {
    if (!barEl) return;
    placeBox();
    infoEl.textContent = picked ? describe(picked) : 'Тапните по панели, которая не прячется';
    sideBtn.textContent = 'Уедет: ' + SIDE_NAME[pickedSide];
    // панель внизу — меню наверх, и наоборот
    let top = false;
    if (picked) { const r = picked.getBoundingClientRect(); top = (r.top + r.bottom) / 2 > window.innerHeight / 2; }
    barEl.style.top = top ? '8px' : 'auto';
    barEl.style.bottom = top ? 'auto' : '8px';
  }

  function startPicker() {
    if (picking) return;
    picking = true; show();
    boxEl = mk('div', 'position:fixed;display:none;z-index:2147483646;pointer-events:none;box-sizing:border-box;' +
      'outline:4px solid #e0007a;background:rgba(224,0,122,.18)');
    barEl = mk('div', 'position:fixed;left:8px;right:8px;bottom:8px;z-index:2147483647;box-sizing:border-box;' +
      'background:#fff;color:#000;border:3px solid #000;border-radius:10px;padding:8px;' +
      'font:15px/1.3 sans-serif;text-align:center');
    infoEl = mk('div', 'margin-bottom:8px;word-break:break-all');
    const row = mk('div', 'display:flex;flex-wrap:wrap;gap:6px;justify-content:center');
    const btn = (label, fn) => {
      const b = mk('button', 'min-height:44px;padding:4px 12px;font:15px sans-serif;color:#000;background:#fff;' +
        'border:2px solid #000;border-radius:8px', label);
      b.addEventListener('click', e => { e.preventDefault(); e.stopPropagation(); fn(); });
      row.appendChild(b);
      return b;
    };
    btn('▲ Выше', () => {
      const p = picked && picked.parentElement;
      if (p && p !== document.body && p !== document.documentElement) { trail.push(picked); picked = p; pickedSide = guessSide(p); render(); }
    });
    btn('▼ Ниже', () => { if (trail.length) { picked = trail.pop(); pickedSide = guessSide(picked); render(); } });
    sideBtn = btn('', () => { pickedSide = SIDES[(SIDES.indexOf(pickedSide) + 1) % SIDES.length]; render(); });
    btn('✓ Добавить', savePicked);
    btn('✕ Отмена', stopPicker);
    barEl.append(infoEl, row);
    root.append(boxEl, barEl);
    BLOCK.forEach(t => window.addEventListener(t, blocker, { capture: true, passive: false }));
    window.addEventListener('scroll', placeBox, true);
    window.addEventListener('resize', render);
    render();
  }

  function stopPicker() {
    picking = false; picked = null; trail = [];
    BLOCK.forEach(t => window.removeEventListener(t, blocker, true));
    window.removeEventListener('scroll', placeBox, true);
    window.removeEventListener('resize', render);
    if (boxEl) boxEl.remove();
    if (barEl) barEl.remove();
    boxEl = barEl = infoEl = sideBtn = null;
  }

  function savePicked() {
    if (!picked) return;
    const sel = pathOf(picked);
    const list = custom[host] || (custom[host] = []);
    const ex = list.find(x => x.sel === sel);
    if (ex) ex.side = pickedSide; else list.push({ sel, side: pickedSide });
    put('custom', custom);
    stopPicker();
    applyCustom();
  }

  // Список выбранных вручную панелей этого сайта: можно удалить одну или все
  function manage() {
    const list = custom[host] || [];
    if (!list.length) { alert('Для этого сайта своих панелей нет'); return; }
    const txt = list.map((it, i) => `${i + 1}. ${SIDE_NAME[it.side]} — ${it.sel}`).join('\n');
    const v = (prompt(txt + '\n\nНомер для удаления (или «все»):', '') || '').trim().toLowerCase();
    if (!v) return;
    let rm;
    if (v === 'все' || v === 'all') rm = list.slice();
    else { const n = parseInt(v, 10); if (!(n >= 1 && n <= list.length)) return; rm = [list[n - 1]]; }
    for (const it of rm) {
      try {
        document.querySelectorAll(it.sel).forEach(el => { el.classList.remove('__hp', ...SIDES); panels.delete(el); });
      } catch {}
    }
    custom[host] = list.filter(x => !rm.includes(x));
    if (!custom[host].length) delete custom[host];
    put('custom', custom);
    show(); rescan();
  }

  // ── Меню ──────────────────────────────────────────────────────────────────
  function menu() {
    if (typeof GM_registerMenuCommand !== 'function') return;
    GM_registerMenuCommand(`🫥 Прятать панели при прокрутке: ${enabled ? 'ВКЛ ✓' : 'ВЫКЛ'}`, () => {
      enabled = !enabled; put('enabled', enabled); if (!enabled) show();
      alert(`Прятать панели: ${enabled ? 'включено' : 'выключено'}`);
    });
    GM_registerMenuCommand(`🌐 Этот сайт (${host}): ${siteOff() ? 'ВЫКЛ' : 'ВКЛ ✓'}`, () => {
      off = siteOff() ? off.filter(h => h !== host) : [...off, host]; put('offSites', off);
      if (siteOff()) show();
      alert(`${host}: ${siteOff() ? 'панели не прячутся' : 'панели прячутся'}`);
    });
    GM_registerMenuCommand('🎯 Выбрать панель, которая не прячется', startPicker);
    GM_registerMenuCommand(`🗑 Выбранные панели сайта: ${(custom[host] || []).length}`, manage);
    GM_registerMenuCommand(`↔️ Боковые панели: ${sides ? 'ВКЛ ✓' : 'ВЫКЛ'}`, () => {
      sides = !sides; put('sides', sides); show(); rescan();
      alert(`Боковые панели: ${sides ? 'прячутся' : 'не прячутся'} (перезагрузите страницу, чтобы сбросить найденное)`);
    });
    GM_registerMenuCommand(`📐 Чувствительность: ${thr} px`, () => {
      const v = parseFloat(prompt('Сколько пикселей прокрутки до реакции (3–80):', thr));
      if (isNaN(v) || v < 3 || v > 80) return;
      thr = v; put('thr', thr); alert(`✓ ${thr} px`);
    });
    GM_registerMenuCommand('🔎 Показать найденные панели', () => {
      alert(panels.size ? [...panels].map(([el, s]) => s.slice(5) + ': ' + el.tagName.toLowerCase() + (el.id ? '#' + el.id : '')).join('\n') : 'Панелей не найдено');
    });
  }

  menu();
  scanAll();
  [1500, 4000, 9000].forEach(t => setTimeout(rescan, t));
})();
