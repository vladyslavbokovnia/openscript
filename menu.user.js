// ==UserScript==
// @name         menu
// @namespace    https://github.com/vladyslavbokovnia/openscript
// @version      1.15.2
// @description  Озвучка страницы (тап по тексту, ссылке или кнопке — старт, тап во время озвучки — стоп, перемотка свайпами влево/вправо, подсветка, плавная прокрутка), управление геймпадом и медиа-кнопками, чтение поля ввода (геймпад / телефон вертикально) и круговое меню на долгое нажатие по ссылке или кнопке, открывающей страницу: открыть в этой же вкладке или в новой (в том числе в выбранном профиле); тёмная тема включается сама на светлых сайтах (в браузере универсального приложения); перевод страницы на русский, если она не на русском; видео не запускается само (автозапуск, видео-анимации, YouTube) и не грузится, пока вы не нажали на плеер
// @license      MIT
// @match        *://*/*
// @run-at       document-start
// @grant        GM_registerMenuCommand
// @grant        GM_unregisterMenuCommand
// @grant        GM_openInTab
// @grant        GM_xmlhttpRequest
// @grant        GM_info
// @grant        GM_setClipboard
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_addValueChangeListener
// @grant        GM_addStyle
// @grant        unsafeWindow
// @connect      raw.githubusercontent.com
// @connect      translate.googleapis.com
// @updateURL    https://raw.githubusercontent.com/vladyslavbokovnia/openscript/main/menu.user.js
// @downloadURL  https://raw.githubusercontent.com/vladyslavbokovnia/openscript/main/menu.user.js
// ==/UserScript==

(() => {
  'use strict';

  const RADIUS = 62;          // радиус круга до центров кнопок
  const BTN = 52;             // размер кнопки
  const ICON = 40;            // размер значка внутри кнопки
  const MAX_CHARS = 400000;   // лимит текста страницы для озвучки
  const MAX_CHUNK = 220;      // максимальная длина одного фрагмента речи
  const CPS = 15;             // символов в секунду на скорости 1× (начальная оценка: дальше скрипт подстраивает её по факту)
  const SCROLL_MAX = 2400;    // максимальная скорость прокрутки, px/с
  const RAW = 'https://raw.githubusercontent.com/vladyslavbokovnia/openscript/main/menu.user.js';
  const IS_TOP = window.top === window;   // геймпад, наклон и медиа-кнопки работают только в самой странице, не во фреймах
  const SITE = location.hostname;         // для запоминания выбора тёмной темы по сайтам

  // Кнопки геймпада (стандартная раскладка Xbox: 0=A 1=B 2=X 3=Y 4=LB 5=RB, 12-15=крестовина).
  // Если у геймпада другая нумерация — в меню Tampermonkey включите «Определить кнопки геймпада»
  // (на экране покажется номер нажатой кнопки) и поправьте номера здесь.
  const PAD = {
    play: 0,        // A — пауза / продолжить / читать с экрана
    stop: 1,        // B — стоп
    field: 2,       // X — прочитать поле ввода (ещё раз — стоп)
    here: 3,        // Y — читать с места, которое сейчас на экране
    parPrev: 4,     // LB — предыдущий абзац
    parNext: 5,     // RB — следующий абзац
    rateUp: 12,     // ↑ — быстрее
    rateDown: 13,   // ↓ — медленнее
    prev: 14,       // ← — предыдущее предложение
    next: 15        // → — следующее предложение
  };
  const PAD_REPEAT = { 12: 220, 13: 220, 14: 400, 15: 400 };   // автоповтор при удержании, мс
  const PAD_REPEAT_DELAY = 450;                                  // через сколько мс удержания начинается автоповтор

  // Чтение поля ввода, когда телефон держат строго вертикально (экраном к себе, верхом вверх)
  const TILT = {
    center: 90,     // угол beta при вертикальном положении
    tol: 11,        // допуск, градусов (80…100)
    arm: 30,        // чтобы жест сработал, телефон сначала должен отклониться от вертикали хотя бы на столько
    hold: 800,      // сколько мс держать неподвижно
    cooldown: 3000, // пауза между срабатываниями
    typing: 1500    // не срабатывать, пока вы печатаете (мс после последнего ввода)
  };

  // Вибро при старте чтения поля ввода, мс (было 30). Веб-API не умеет менять силу мотора, только длительность;
  // можно и ритм: [вибро, пауза, вибро, ...].
  const FIELD_BUZZ = 75;

  const RATES = [0.5, 0.6, 0.7, 0.8, 0.9, 1, 1.1, 1.2, 1.3, 1.4, 1.5, 1.6, 1.75, 2, 2.25, 2.5, 2.75, 3];
  const fmt = r => (Math.round(r * 100) / 100) + '×';

  /* ---------- настройки (выключатели) ---------- */

  const DEF = { read: true, hlSentence: true, hlWord: true, scroll: true, tap: true, swipe: true, link: true, pad: true, media: true, tilt: true, darkAuto: true, trAuto: false, noVideo: true };
  const LABELS = {
    read: 'Озвучка',
    hlSentence: 'Подсветка предложения',
    hlWord: 'Подсветка слова',
    scroll: 'Плавная прокрутка',
    tap: 'Тап по тексту, ссылкам и кнопкам: старт / стоп озвучки',
    swipe: 'Перемотка свайпами влево/вправо',
    link: 'Меню на ссылке или кнопке (долгое нажатие)',
    pad: 'Геймпад',
    media: 'Медиа-команды (наушники, шторка)',
    tilt: 'Читать поле: телефон вертикально',
    darkAuto: 'Тёмная тема сама на светлых сайтах',
    trAuto: 'Переводить на русский сразу, если страница не на русском',
    noVideo: 'Видео не запускается само и не грузится (пока не нажмёте на плеер)'
  };
  // На YouTube озвучка страницы выключена совсем (тап, геймпад, медиа-кнопки, наклон); остальное — круговое меню, блокировка автозапуска видео — работает
  const NO_READ = /(^|\.)(youtube\.com|youtu\.be|youtube-nocookie\.com)$/i.test(location.hostname);
  const cfg = {};
  for (const k of Object.keys(DEF)) {
    let v = DEF[k];
    try { v = GM_getValue(k, DEF[k]); } catch (e) {}
    cfg[k] = !!v && !(NO_READ && k === 'read');
    try { GM_addValueChangeListener(k, (n, o, nv, remote) => { cfg[k] = !!nv && !(NO_READ && k === 'read'); if (remote) onCfgChange(k); }); } catch (e) {}
  }

  // Плавность прокрутки: чем больше значение, тем мягче текст догоняет озвучку
  const SMOOTH = [
    { v: 0.35, n: 'быстрая' },
    { v: 0.9, n: 'обычная' },
    { v: 1.6, n: 'мягкая' },
    { v: 2.5, n: 'очень мягкая' }
  ];
  let smoothIdx = 1;
  try { smoothIdx = Math.max(0, Math.min(SMOOTH.length - 1, GM_getValue('smoothIdx', 1) | 0)); } catch (e) {}
  try { GM_addValueChangeListener('smoothIdx', (n, o, nv) => { smoothIdx = Math.max(0, Math.min(SMOOTH.length - 1, nv | 0)); }); } catch (e) {}

  // Скорость речи (меняется кнопками геймпада ↑↓ или из меню)
  let rate = 1;
  try { rate = Math.max(0.5, Math.min(3, Number(GM_getValue('rate', 1)) || 1)); } catch (e) {}
  try { GM_addValueChangeListener('rate', (n, o, nv) => { rate = Math.max(0.5, Math.min(3, Number(nv) || 1)); }); } catch (e) {}
  let padDebug = false;   // режим «показывать номер нажатой кнопки»

  // Реальная скорость голоса, символов в секунду на 1×: по ней оценивается место чтения, когда движок не присылает
  // события слов (так на Android). Подстраивается по длительности уже прочитанных фраз и запоминается
  let calCps = CPS, calDirty = false;
  try { calCps = Math.max(6, Math.min(40, Number(GM_getValue('cps', CPS)) || CPS)); } catch (e) {}
  function calibrate(v) {
    if (!(v > 0)) return;
    calCps = Math.max(6, Math.min(40, calCps * 0.6 + v * 0.4));
    calDirty = true;
  }
  function saveCps() {
    if (!calDirty) return;
    calDirty = false;
    try { GM_setValue('cps', Math.round(calCps * 10) / 10); } catch (e) {}
  }

  let menuIds = [];
  function buildMenu() {
    if (window.top !== window || typeof GM_registerMenuCommand !== 'function') return;
    menuIds.forEach(id => { try { GM_unregisterMenuCommand(id); } catch (e) {} });
    menuIds = [];
    for (const k of Object.keys(LABELS)) {
      if (k === 'darkAuto' && darkState() < 0) continue;     // нет тёмной темы приложения — пункт не нужен
      if (k === 'read' && NO_READ) continue;                 // на YouTube озвучка выключена насовсем
      menuIds.push(GM_registerMenuCommand((cfg[k] ? '✅ ' : '⬜ ') + LABELS[k], () => {
        cfg[k] = !cfg[k];
        try { GM_setValue(k, cfg[k]); } catch (e) {}
        onCfgChange(k);
        buildMenu();
      }, { autoClose: false }));
    }
    menuIds.push(GM_registerMenuCommand('〰️ Плавность прокрутки: ' + SMOOTH[smoothIdx].n, () => {
      smoothIdx = (smoothIdx + 1) % SMOOTH.length;
      try { GM_setValue('smoothIdx', smoothIdx); } catch (e) {}
      buildMenu();
    }, { autoClose: false }));
    menuIds.push(GM_registerMenuCommand('⏩ Скорость озвучки: ' + fmt(rate), () => {
      setRate(RATES.find(v => v > rate + 0.001) || RATES[0], true);
      buildMenu();
    }, { autoClose: false }));
    menuIds.push(GM_registerMenuCommand(padDebug ? '🎮 Номера кнопок на экране: вкл' : '🎮 Определить кнопки геймпада', () => {
      padDebug = !padDebug;
      buildMenu();
    }, { autoClose: false }));
    const dark = darkState();
    if (dark >= 0) {
      menuIds.push(GM_registerMenuCommand(dark ? '🌙 Тёмная тема на этом сайте: вкл' : '☀️ Тёмная тема на этом сайте: выкл', () => {
        const on = !darkState();
        try { GM_setValue('dm:' + SITE, on ? 1 : 0); } catch (e) {}   // свой выбор важнее автоматики: на этом сайте она больше не вмешивается
        try { GM_openInTab.darkTheme(on); } catch (e) {}
        buildMenu();
      }, { autoClose: false }));
    }
    if (TR.on) menuIds.push(GM_registerMenuCommand('↩️ Показать оригинал', trRestore));
    else if (TR.need) menuIds.push(GM_registerMenuCommand('🌐 Перевести на русский', () => trStart(true)));
    menuIds.push(GM_registerMenuCommand('🔄 Обновить', checkUpdate));
  }

  // Тёмная тема сайта: затемнение WebView включает само приложение (GM_openInTab.darkTheme есть только в браузере
  // универсального приложения). -1 — нет такой возможности, 0 — выключена, 1 — включена для этого сайта.
  function darkState() {
    try {
      const f = typeof GM_openInTab === 'function' ? GM_openInTab.darkTheme : null;
      const v = typeof f === 'function' ? f() : -1;
      return typeof v === 'number' ? v : -1;
    } catch (e) { return -1; }
  }

  /* ---------- тёмная тема сама на светлых сайтах ---------- */

  // Яркость цвета из rgb()/rgba() от 0 (чёрный) до 1 (белый); null — прозрачный или незнакомый формат
  function lumOf(c) {
    const m = /rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,\s/]+([\d.]+%?))?/.exec(c || '');
    if (!m) return null;
    const a = m[4] == null ? 1 : (/%$/.test(m[4]) ? parseFloat(m[4]) / 100 : parseFloat(m[4]));
    if (a < 0.5) return null;
    const ch = v => { v = v / 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
    return 0.2126 * ch(+m[1]) + 0.7152 * ch(+m[2]) + 0.0722 * ch(+m[3]);
  }

  // Тёмная ли страница сейчас: смотрим фон в нескольких точках экрана (у многих сайтов фон не на body, а на внутренних блоках).
  // true — тёмная, false — светлая, null — страница ещё пуста и судить рано
  function pageIsDark() {
    try {
      if (!document.body || !document.body.children.length) return null;
      const cs = getComputedStyle(document.documentElement).colorScheme || '';
      const defL = /dark/.test(cs) && !/light/.test(cs) ? 0 : 1;   // фон не задан: белый, если сайт не объявил только тёмную схему
      let dark = 0, light = 0, seen = 0;
      for (const p of [[0.5, 0.3], [0.5, 0.6], [0.2, 0.5], [0.8, 0.5], [0.5, 0.85]]) {
        let el = document.elementFromPoint(innerWidth * p[0], innerHeight * p[1]);
        if (!el) continue;
        seen++;
        let L = null;
        for (; el && L == null; el = el.parentElement) L = lumOf(getComputedStyle(el).backgroundColor);
        if (L == null) L = defL;
        if (L < 0.18) dark++; else light++;
      }
      if (!seen) return null;
      return dark > light;
    } catch (e) { return null; }
  }

  // Включает тёмную тему приложения на светлом сайте. Выключать сама не будет: если вы отключили тему на сайте
  // из меню, этот выбор запоминается и автоматика на сайте больше не вмешивается. Результат: 'wait' — попробовать позже
  function autoDark() {
    if (!IS_TOP || !cfg.darkAuto) return;
    if (!/^https?:$/.test(location.protocol) || !/html/i.test(document.contentType || 'text/html')) return;
    if (darkState() !== 0) return;                                 // нет такой возможности или уже включена
    let manual = null;
    try { manual = GM_getValue('dm:' + SITE, null); } catch (e) {}
    if (manual != null) return;                                    // на этом сайте выбор сделан вручную
    const dark = pageIsDark();
    if (dark === null) return 'wait';
    if (dark) return;                                              // сайт и так тёмный
    try { GM_openInTab.darkTheme(true); toast('🌙 Тёмная тема', 1200); } catch (e) {}
  }

  /* ---------- видео само не запускается и не грузится ---------- */

  // Видео стартует только после вашего нажатия на плеер. Блокируются автозапуск, видео-анимации вместо GIF,
  // предпросмотры в лентах и автопереход на следующий ролик (YouTube). Заодно у видео отключается предзагрузка,
  // чтобы страница не тянула трафик на ролики, которые вы не включали. Работает и во фреймах (встроенный YouTube).
  const NV_WINDOW = 1500;   // сколько мс после вашего нажатия на плеер вызов play() считается вашим
  let nvGest = null;        // последнее ваше нажатие: { path, t }

  (() => {
    const W = typeof unsafeWindow !== 'undefined' ? unsafeWindow : window;
    let proto = null;
    try { proto = W.HTMLMediaElement.prototype; } catch (e) {}
    if (!proto || typeof proto.play !== 'function') return;

    const mark = e => {
      if (!e.isTrusted) return;
      try { nvGest = { path: (e.composedPath ? e.composedPath() : [e.target]).slice(0, 16), t: performance.now() }; } catch (x) {}
    };
    ['pointerdown', 'pointerup', 'touchend', 'click', 'keydown'].forEach(t => window.addEventListener(t, mark, { capture: true, passive: true }));

    // Нажатие было на самом плеере (на видео или на его кнопках поверх него), а не на ссылке рядом
    const fromUser = v => {
      const g = nvGest;
      if (!g || performance.now() - g.t > NV_WINDOW) return false;
      let area = 0;
      try { const r = v.getBoundingClientRect(); area = r.width * r.height; } catch (e) {}
      let e = v;
      for (let i = 0; e && i < 6; i++, e = e.parentElement) {
        if (!g.path.includes(e)) continue;
        if (e === v) return true;
        try { const r = e.getBoundingClientRect(); return r.width * r.height <= area * 2 + 1; } catch (x) { return false; }
      }
      return false;
    };
    const isVideo = v => { try { return v instanceof W.HTMLVideoElement; } catch (e) { return false; } };

    const orig = proto.play;
    proto.play = function play() {
      if (cfg.noVideo && isVideo(this) && !fromUser(this)) {
        return W.Promise.reject(new W.DOMException('Автозапуск видео отключён скриптом menu', 'NotAllowedError'));
      }
      return orig.apply(this, arguments);
    };

    // Запуск в обход play() (атрибут autoplay): ловим событие и сразу ставим на паузу
    window.addEventListener('play', e => {
      const v = e.target;
      if (cfg.noVideo && isVideo(v) && !fromUser(v)) { try { v.pause(); } catch (x) {} }
    }, true);

    // Без автозапуска и без предзагрузки: ролик не качается, пока его не включили
    const calm = v => {
      try {
        if (!cfg.noVideo) return;
        if (v.hasAttribute('autoplay')) v.removeAttribute('autoplay');
        if (v.paused && v.preload !== 'none') v.preload = 'none';
      } catch (e) {}
    };
    const scan = n => {
      if (!n || n.nodeType !== 1) return;
      if (n.tagName === 'VIDEO') calm(n);
      else if (n.querySelectorAll) n.querySelectorAll('video').forEach(calm);
    };
    try {
      new MutationObserver(ms => {
        for (const m of ms) {
          if (m.type === 'attributes') scan(m.target);
          else m.addedNodes.forEach(scan);
        }
      }).observe(document, { childList: true, subtree: true, attributes: true, attributeFilter: ['autoplay', 'preload'] });
    } catch (e) {}

    // Видео, созданное скриптом сайта (так делает YouTube), получает preload=none ещё до задания адреса
    try {
      const ce = W.Document.prototype.createElement;
      W.Document.prototype.createElement = function createElement() {
        const el = ce.apply(this, arguments);
        try { if (cfg.noVideo && el && el.tagName === 'VIDEO') el.preload = 'none'; } catch (x) {}
        return el;
      };
    } catch (e) {}
  })();

  /* ---------- состояние ---------- */

  let host = null, root = null, wrap = null;
  let isOpen = false, openedAt = 0;
  let cx = 0, cy = 0;
  let linkEl = null;      // ссылка или кнопка, на которой открыто круговое меню
  const keep = [];

  const S = {
    state: 'idle',        // idle | playing | paused
    doc: null, chunks: [], gen: 0,
    u: null,              // фраза, которую озвучивают сейчас: события любых других фраз игнорируются
    ci: 0, cs: 0, ce: 0, t0: 0,
    lastIdx: 0, boundaryAt: 0, resumeIdx: 0,
    pendIdx: -1,          // с какого места поставлена следующая фраза, пока она ещё не зазвучала (-1 — такой нет)
    raf: 0, lastTs: 0, noScrollUntil: 0, ownScrollAt: 0, sy: null, sp: null,
    tmp: null,
    lang: null            // язык речи для поля ввода (null — по языку страницы)
  };

  // viewBox обрезан до самого рисунка, поэтому значки крупные и без лишних полей
  const ICONS = {
    here: '<svg viewBox="2 2 20 20"><g fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><rect x="3.5" y="5" width="17" height="14" rx="2.5"/><path d="M8 12h8"/><path d="M13 8.5l3.5 3.5-3.5 3.5"/></g></svg>',
    newtab: '<svg viewBox="2 2 20 20"><g fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 4h6v6"/><path d="M20 4l-9 9"/><path d="M18 14v4a2 2 0 01-2 2H6a2 2 0 01-2-2V8a2 2 0 012-2h4"/></g></svg>',
    profile: '<svg viewBox="2 2 20 20"><circle cx="12" cy="8" r="4"/><path d="M4 20c0-4.2 3.6-7 8-7s8 2.8 8 7z"/></svg>'
  };

  /* ---------- подсветка (CSS Custom Highlight API) ---------- */

  let HL = null;
  try {
    if (typeof Highlight !== 'undefined' && CSS.highlights) {
      HL = { sent: new Highlight(), word: new Highlight() };
      HL.word.priority = 1;
      CSS.highlights.set('menu-sent', HL.sent);
      CSS.highlights.set('menu-word', HL.word);
    }
  } catch (e) { HL = null; }

  const HL_CSS = '::highlight(menu-sent){background-color:rgba(255,214,0,.32)}::highlight(menu-word){background-color:rgba(47,128,237,.5)}';
  try { GM_addStyle(HL_CSS); } catch (e) {
    const st = document.createElement('style'); st.textContent = HL_CSS;
    (document.head || document.documentElement).appendChild(st);
  }

  /* ---------- UI ---------- */

  function ensureHost() {
    if (host) return;
    host = document.createElement('div');
    host.style.cssText = 'position:fixed;left:0;top:0;right:auto;bottom:auto;width:0;height:0;margin:0;padding:0;border:0;overflow:visible;background:none;z-index:2147483647;';
    host.setAttribute('popover', 'manual');   // верхний слой браузера: выше любого окна сайта
    root = host.attachShadow({ mode: 'closed' });
    root.innerHTML = `
      <style>
        .wrap{position:fixed;width:0;height:0;pointer-events:none}
        .dot{position:absolute;left:0;top:0;width:10px;height:10px;border-radius:50%;background:rgba(255,255,255,.85);
          transform:translate(-50%,-50%);box-shadow:0 0 0 3px rgba(0,0,0,.25);opacity:0;transition:opacity .16s}
        .btn{position:absolute;left:0;top:0;width:${BTN}px;height:${BTN}px;border-radius:50%;border:0;padding:0;
          display:flex;align-items:center;justify-content:center;color:#fff;pointer-events:auto;
          box-shadow:0 4px 14px rgba(0,0,0,.4);opacity:0;touch-action:manipulation;
          -webkit-tap-highlight-color:transparent;user-select:none;-webkit-user-select:none;
          transform:translate(-50%,-50%) scale(.2);transition:transform .18s cubic-bezier(.2,1.4,.4,1),opacity .15s}
        .btn svg{width:${ICON}px;height:${ICON}px;fill:currentColor;pointer-events:none}
        .btn:active{filter:brightness(1.25)}
        .pn{font:700 22px/1 system-ui,sans-serif;text-shadow:0 1px 3px rgba(0,0,0,.7);pointer-events:none}
        .btn img.pi{width:100%;height:100%;border-radius:50%;object-fit:cover;pointer-events:none}
        .open .dot{opacity:1}
        .open .btn{opacity:1;transform:translate(calc(-50% + var(--x)),calc(-50% + var(--y))) scale(1)}
        .toast{position:fixed;left:50%;bottom:24px;transform:translateX(-50%);max-width:80vw;padding:8px 16px;border-radius:18px;
          background:rgba(30,30,32,.9);color:#fff;font:600 15px/1.25 system-ui,sans-serif;text-align:center;
          opacity:0;pointer-events:none;transition:opacity .15s}
        .toast.on{opacity:1}
      </style>
      <div class="wrap"><div class="dot"></div></div>
      <div class="toast"></div>`;
    wrap = root.querySelector('.wrap');
    (document.documentElement || document).appendChild(host);
  }

  // Ближайший модальный <dialog> или открытый popover, в котором лежит el (с учётом shadow DOM)
  function topLayerOf(el) {
    let n = el;
    while (n) {
      for (const sel of ['dialog:modal', '[popover]:popover-open']) {
        try { const c = n.closest && n.closest(sel); if (c) return c; } catch (e) {}
      }
      const r = n.getRootNode && n.getRootNode();
      n = r && r.host ? r.host : null;
    }
    return null;
  }

  // Поднимает меню над всем: в верхний слой, а при модальном диалоге кладёт внутрь него
  function raise(ref) {
    ensureHost();
    const box = topLayerOf(ref) || document.documentElement;
    try { if (host.matches(':popover-open')) host.hidePopover(); } catch (e) {}
    box.appendChild(host);
    try { if (typeof host.showPopover === 'function') host.showPopover(); } catch (e) {}
    // если у контейнера есть transform, fixed считается от него, а не от экрана — компенсируем
    host.style.left = host.style.top = '0px';
    const r = host.getBoundingClientRect();
    if (r.left || r.top) { host.style.left = -r.left + 'px'; host.style.top = -r.top + 'px'; }
  }

  // Меню показывается на ссылках и кнопках: вне них остаётся родное меню браузера
  function buildItems() {
    const items = [];
    if (cfg.link && linkEl) {
      items.push({ icon: ICONS.here, color: '#3b82f6', title: 'В этой вкладке', run: () => { close(); openTarget(linkEl, null, true); } });
      items.push({ icon: ICONS.newtab, color: '#2e9e5b', title: 'В новой вкладке', run: () => { close(); openTarget(linkEl); } });
      const pr = getProfiles();
      if (pr.length > 1) items.push({ icon: ICONS.profile, color: '#e08a1e', title: 'В новой вкладке, профиль на выбор', run: () => showProfiles(pr) });
    }
    return items;
  }

  // Профили браузера. Их отдаёт только браузер универсального приложения (GM_openInTab.profiles);
  // в Tampermonkey и других менеджерах функции нет — тогда кнопки выбора профиля просто не будет.
  function getProfiles() {
    try {
      const f = typeof GM_openInTab === 'function' ? GM_openInTab.profiles : null;
      if (typeof f !== 'function') return [];
      const a = f();
      return Array.isArray(a) ? a.filter(p => p && p.ok !== false) : [];
    } catch (e) { return []; }
  }

  // Значок профиля, как в браузере: своя картинка, иначе эмодзи, иначе номер
  const esc = t => String(t).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  function profileIcon(p) {
    const label = p.g || String(p.i + 1);
    if (p.img && /^data:image\//.test(p.img)) return '<img class="pi" alt="' + esc(label) + '" src="' + p.img + '">';
    return '<span class="pn">' + esc(label) + '</span>';
  }

  // Второй круг: по кнопке на каждый профиль (цвет и значок как на вкладках браузера), белое кольцо — профиль текущей вкладки
  function showProfiles(pr) {
    const items = pr.map(p => ({
      icon: profileIcon(p),
      color: p.c || '#48484a',
      title: p.n,
      ring: !!p.cur,
      run: () => { close(); openTarget(linkEl, p.i); }
    }));
    open(cx, cy, items);
  }

  function open(x, y, items) {
    raise(linkEl);

    const m = RADIUS + BTN / 2 + 10;
    cx = x; cy = y;
    wrap.style.left = Math.min(Math.max(x, m), innerWidth - m) + 'px';
    wrap.style.top = Math.min(Math.max(y, m), innerHeight - m) + 'px';

    wrap.classList.remove('open');
    wrap.querySelectorAll('.btn').forEach(b => b.remove());
    const n = items.length;
    const step = n <= 2 ? 90 : n === 3 ? 70 : n <= 6 ? 60 : 360 / n;
    items.forEach((it, i) => {
      const a = (-90 + (i - (n - 1) / 2) * step) * Math.PI / 180;
      const b = document.createElement('button');
      b.className = 'btn';
      b.style.background = it.color;
      if (it.title) { b.title = it.title; b.setAttribute('aria-label', it.title); }
      if (it.ring) b.style.boxShadow = '0 4px 14px rgba(0,0,0,.4),0 0 0 3px #fff';
      b.style.setProperty('--x', Math.cos(a) * RADIUS + 'px');
      b.style.setProperty('--y', Math.sin(a) * RADIUS + 'px');
      b.innerHTML = it.icon;
      // сайт с жёсткой CSP может не пустить data:-картинку: тогда показываем эмодзи или номер
      b.querySelectorAll('img.pi').forEach(im => im.addEventListener('error', () => {
        const sp = document.createElement('span');
        sp.className = 'pn';
        sp.textContent = im.alt;
        im.replaceWith(sp);
      }));
      b.addEventListener('pointerdown', e => { e.preventDefault(); e.stopPropagation(); });
      b.addEventListener('click', e => { e.preventDefault(); e.stopPropagation(); it.run(); });
      wrap.appendChild(b);
    });

    isOpen = true;
    openedAt = performance.now();
    requestAnimationFrame(() => requestAnimationFrame(() => { if (isOpen) wrap.classList.add('open'); }));
  }

  function close() {
    if (!isOpen) return;
    isOpen = false;
    wrap.classList.remove('open');
    setTimeout(() => { if (!isOpen) wrap.querySelectorAll('.btn').forEach(b => b.remove()); }, 200);
  }

  /* ---------- позиция в тексте ---------- */

  function caretAt(x, y) {
    if (document.caretPositionFromPoint) {
      const p = document.caretPositionFromPoint(x, y);
      if (p) return { node: p.offsetNode, offset: p.offset };
    }
    if (document.caretRangeFromPoint) {
      const r = document.caretRangeFromPoint(x, y);
      if (r) return { node: r.startContainer, offset: r.startOffset };
    }
    return null;
  }

  /* ---------- модель текста страницы ---------- */

  function buildDoc(roots, only) {
    const segs = [];
    const map = new Map();
    let text = '';
    const vis = new Map(), blk = new Map();

    const visible = el => {
      if (vis.has(el)) return vis.get(el);
      let v = true;
      try { v = el.checkVisibility ? el.checkVisibility({ checkVisibilityCSS: true }) : el.getClientRects().length > 0; } catch (e) {}
      vis.set(el, v);
      return v;
    };
    const blockOf = el => {
      if (blk.has(el)) return blk.get(el);
      let e = el, res = document.body;
      while (e && e !== document.body) {
        const d = getComputedStyle(e).display;
        if (!/^inline/.test(d) && d !== 'contents') { res = e; break; }
        e = e.parentElement;
      }
      blk.set(el, res);
      return res;
    };

    if (!document.body) return { segs, map, text };
    let lastBlock = null;
    for (const root of roots || [document.body]) {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode(n) {
        const p = n.parentElement;
        if (!p) return NodeFilter.FILTER_REJECT;
        if (/^(SCRIPT|STYLE|NOSCRIPT|TEXTAREA|SELECT|OPTION)$/i.test(p.tagName) || p.closest('svg')) return NodeFilter.FILTER_REJECT;
        if (!n.data.trim()) return NodeFilter.FILTER_REJECT;
        if (only && !only.has(n)) return NodeFilter.FILTER_REJECT;
        return visible(p) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT;
      }
    });

    let n;
    while ((n = walker.nextNode())) {
      const b = blockOf(n.parentElement);
      if (segs.length) text += (b !== lastBlock ? '\n' : ' ');
      lastBlock = b;
      segs.push({ node: n, g: text.length, len: n.data.length });
      map.set(n, segs.length - 1);
      text += n.data.replace(/\s/g, ' ');      // длина сохраняется, \n только наши разделители
      if (text.length > MAX_CHARS) break;
    }
    }
    return { segs, map, text };
  }

  // Сокращения, после которых точка не заканчивает предложение
  const ABBR = new Set(['гг', 'ул', 'пр', 'просп', 'пер', 'пл', 'им', 'др', 'см', 'рис', 'стр', 'табл', 'тыс', 'млн', 'млрд', 'руб', 'коп', 'напр', 'проф', 'акад', 'доц', 'обл',
    'янв', 'февр', 'апр', 'авг', 'сент', 'окт', 'нояб', 'дек',
    'mr', 'mrs', 'ms', 'dr', 'prof', 'sr', 'jr', 'vs', 'fig', 'st', 'inc', 'ltd', 'mt', 'approx',
    'jan', 'feb', 'mar', 'apr', 'jun', 'jul', 'aug', 'sep', 'sept', 'oct', 'nov', 'dec']);

  // true — одиночная точка в позиции i (end — позиция после неё) НЕ конец предложения: инициалы, «т. е.», «г. Москва», «Dr. Smith»
  function notEnd(text, i, end) {
    const w = /(\p{L}+)$/u.exec(text.slice(Math.max(0, i - 12), i));
    if (!w) return false;                                  // перед точкой цифра или знак — конец
    const word = w[1], low = word.toLowerCase();
    let j = end;
    while (j < text.length && text[j] === ' ') j++;
    const nx = text[j];
    if (word.length <= 3 && nx && /\p{Ll}/u.test(nx)) return true;     // короткое слово и дальше маленькая буква: «т. е. это», «etc. and»
    if (word.length === 1 && /\p{Lu}/u.test(word)) return true;        // инициалы «А. С. Пушкин»
    if (ABBR.has(low)) return true;
    if (low === 'г' && !/\d\s*$/.test(text.slice(Math.max(0, i - 6), i - 1))) return true;   // «г. Москва», но не «в 2020 г.»
    return false;
  }

  // Делит текст на фразы для озвучки. cont:true у второй и следующих частей слишком длинного предложения:
  // при перемотке и подсветке они считаются одним предложением с первой частью
  function makeChunks(text) {
    const out = [];
    const push = (s, e) => {
      while (s < e && text[s] === ' ') s++;
      while (e > s && text[e - 1] === ' ') e--;
      if (e <= s || !/[\p{L}\p{N}]/u.test(text.slice(s, e))) return;
      let cont = false;
      while (e - s > MAX_CHUNK) {
        let cut = text.lastIndexOf(' ', s + MAX_CHUNK);
        if (cut <= s + 40) cut = s + MAX_CHUNK;
        out.push({ s, e: cut, cont });
        cont = true;
        s = cut;
        while (s < e && text[s] === ' ') s++;
      }
      out.push({ s, e, cont });
    };
    const re = /[.!?…。]+["'»”)\]]*(?=\s|$)|\n/g;
    let start = 0, m;
    while ((m = re.exec(text))) {
      if (m[0] === '\n') { push(start, m.index); start = m.index + 1; continue; }
      const end = m.index + m[0].length;
      if (m[0] === '.' && notEnd(text, m.index, end)) continue;
      push(start, end);
      start = end;
    }
    push(start, text.length);
    return out;
  }

  function chunkAt(idx) {
    const cs = S.chunks;
    let lo = 0, hi = cs.length - 1, ans = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (cs[mid].e > idx) { ans = mid; hi = mid - 1; } else lo = mid + 1;
    }
    return ans;
  }

  // Начало предложения, в которое входит фраза i
  function sentStart(i) {
    while (i > 0 && S.chunks[i] && S.chunks[i].cont) i--;
    return i;
  }

  // Границы всего предложения, в которое входит фраза ci (для подсветки)
  function sentSpan(ci) {
    const c = S.chunks[ci];
    if (!c) return { s: S.cs, e: S.ce };
    let a = ci, b = ci;
    while (a > 0 && S.chunks[a].cont) a--;
    while (b + 1 < S.chunks.length && S.chunks[b + 1].cont) b++;
    return { s: S.chunks[a].s, e: S.chunks[b].e };
  }

  function toGlobal(node, offset) {
    const D = S.doc;
    if (!D || !node) return null;
    const i = D.map.get(node);
    if (i !== undefined) return D.segs[i].g + Math.min(offset, D.segs[i].len);
    let ref = node;
    if (node.nodeType === 1 && node.childNodes[offset]) ref = node.childNodes[offset];
    for (const sg of D.segs) {
      if (ref === sg.node || (ref.contains && ref.contains(sg.node)) ||
          (ref.compareDocumentPosition(sg.node) & Node.DOCUMENT_POSITION_FOLLOWING)) return sg.g;
    }
    return null;
  }

  function pos(idx) {
    const sg = S.doc.segs;
    let lo = 0, hi = sg.length - 1, ans = 0;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (sg[mid].g <= idx) { ans = mid; lo = mid + 1; } else hi = mid - 1;
    }
    const s = sg[ans];
    return { node: s.node, offset: Math.max(0, Math.min(idx - s.g, s.node.data.length)) };
  }

  function rangeOf(a, b, reuse) {
    const r = reuse || document.createRange();
    const p = pos(a), q = pos(Math.max(a, b - 1));
    r.setStart(p.node, p.offset);
    r.setEnd(q.node, Math.min(q.offset + 1, q.node.data.length));
    return r;
  }

  function wordLenAt(i) {
    const m = /^[\p{L}\p{N}_'’-]+/u.exec(S.doc.text.slice(i, i + 40));
    return m ? m[0].length : 1;
  }

  /* ---------- подсветка ---------- */

  function paintSentence(a, b) {
    if (!HL || (S.doc && S.doc.field)) return;
    HL.sent.clear(); HL.word.clear();
    if (!cfg.hlSentence) return;
    try { HL.sent.add(rangeOf(a, b)); } catch (e) {}
  }
  function paintWord(i, len) {
    if (!HL || (S.doc && S.doc.field)) return;
    HL.word.clear();
    if (!cfg.hlWord) return;
    try { HL.word.add(rangeOf(i, i + (len > 0 ? len : wordLenAt(i)))); } catch (e) {}
  }
  function repaint() {
    if (!HL) return;
    if (S.state === 'idle') { HL.sent.clear(); HL.word.clear(); return; }
    const sp = sentSpan(S.ci);
    paintSentence(sp.s, sp.e);
  }

  /* ---------- озвучка ---------- */

  // Пауза между cancel() и новой фразой: у движков (особенно на Android) остановка асинхронна,
  // и фраза, поставленная сразу после cancel(), может сама получить чужое «закончилось»
  const RESPEAK_MS = 350;

  // После перемотки движок начинает говорить не сразу (остановка прошлой фразы и запуск голоса). Пока речь не пошла,
  // место чтения стоит на начале фразы, иначе прокрутка убегает вперёд звука. Если движок не присылает onstart,
  // считаем, что речь пошла через столько мс
  const START_LAG = 400;

  function speakFrom(idx) {
    if (!('speechSynthesis' in window) || !S.doc) return;
    const ci = chunkAt(idx);
    if (ci < 0) return;
    S.gen++;
    const my = S.gen;
    S.u = null;
    S.pendIdx = idx;
    try { speechSynthesis.cancel(); } catch (e) {}
    S.state = 'playing';
    startLoop();
    mediaSync();
    setTimeout(() => playChunk(my, ci, idx), RESPEAK_MS);
  }

  function playChunk(my, ci, from, tries, natural) {
    if (my !== S.gen) return;
    if (ci >= S.chunks.length) { stopReading(); return; }
    const c = S.chunks[ci];
    const s = Math.max(c.s, from || 0);
    const text = S.doc.text;
    const r0 = rate, t1 = performance.now();
    let started = 0, painted = false, finished = false, adopted = false, lastBoundaryIdx = -1;

    // Текущей (по ней идут прокрутка, подсветка и перемотка свайпами) фраза становится, когда речь по ней реально пошла,
    // а не когда она поставлена в очередь: у сетевых голосов между фразами пауза в долю секунды и больше, и если считать
    // текущей сразу, прокрутка убегает на фразу вперёд звука, а «назад» попадает не туда. После перемотки или тапа
    // (natural = false) текущей становится сразу: страница должна откликнуться без задержки
    const adopt = at => {
      if (adopted || my !== S.gen) return;
      adopted = true;
      S.ci = ci; S.cs = s; S.ce = c.e; S.t0 = natural ? at : at + START_LAG;
      S.lastIdx = s; S.boundaryAt = 0; S.pendIdx = -1;
      mediaPosition();
      try { S.sp = scrollParentOf(pos(s).node.parentElement); } catch (e) { S.sp = null; }
    };
    if (natural) S.pendIdx = s; else adopt(t1);

    const u = new SpeechSynthesisUtterance(text.slice(s, c.e));
    S.u = u;
    u.lang = S.lang || (TR.on ? 'ru-RU' : '') || document.documentElement.lang || navigator.language || 'ru-RU';
    u.rate = rate;

    // событие принимаем, только если это текущая фраза текущего запуска: поздние и повторные события
    // прошлых фраз (после перемотки, cancel(), ошибки) иначе сдвигали бы чтение и подсветку вперёд
    const live = () => my === S.gen && S.u === u && !finished;

    // Подсветка предложения появляется, когда речь реально началась, а не когда фраза поставлена в очередь:
    // после перемотки движок ещё может договаривать прошлую фразу, и подсветка не должна убегать вперёд звука.
    // Если движок не присылает onstart, подсвечиваем (и считаем фразу текущей) через 0,8 с, а при переходе к следующей — через 1,5 с
    const paint = () => {
      if (painted || !live()) return;
      painted = true;
      adopt(performance.now());
      const sp = sentSpan(ci);
      paintSentence(sp.s, sp.e);
    };
    u.onstart = () => {
      if (!live()) return;
      started = performance.now();
      adopt(started);
      S.t0 = started;                               // от начала речи считаем место чтения
      paint();
    };
    u.onboundary = ev => {
      if (!live()) return;
      if (ev.name && ev.name !== 'word') return;
      // Android speech engines иногда присылают запоздалые или некорректные charIndex.
      // Не позволяем такому событию перескочить назад/за пределы текущего utterance.
      const rel = Number(ev.charIndex);
      if (!Number.isFinite(rel) || !Number.isInteger(rel) || rel < 0 || rel >= c.e - s) return;
      const idx = s + rel;
      if (idx < lastBoundaryIdx) return;
      lastBoundaryIdx = idx;
      adopt(performance.now());
      S.lastIdx = idx;
      S.boundaryAt = performance.now();
      const len = Number(ev.charLength);
      paintWord(idx, Number.isFinite(len) && len > 0 ? Math.min(len, c.e - idx) : 0);
    };
    u.onend = () => {
      if (!live() || finished) return;
      finished = true;
      // «закончилось», не начавшись, за долю секунды у длинной фразы — движок её отбросил (бывает после cancel()):
      // читаем эту же фразу ещё раз, а не перескакиваем к следующей
      if (!started && performance.now() - t1 < 250 && c.e - s > 40 && (tries || 0) < 2) {
        setTimeout(() => playChunk(my, ci, from, (tries || 0) + 1, natural), 150);
        return;
      }
      // движок не присылал события слов: по фактической длительности фразы уточняем скорость голоса
      if (started && !S.boundaryAt) {
        const dt = (performance.now() - started) / 1000, n = c.e - s;
        if (n >= 25 && dt > 1) calibrate(n / dt / r0);
      }
      playChunk(my, ci + 1, 0, 0, true);
    };
    u.onerror = ev => {
      if (!live() || finished) return;
      if (ev && (ev.error === 'canceled' || ev.error === 'interrupted')) return;
      finished = true;
      if (ev && ev.error === 'not-allowed') {      // браузер требует касания страницы — не перебираем все фрагменты
        stopReading();
        toast('Браузер не разрешил озвучку: коснитесь экрана');
        return;
      }
      playChunk(my, ci + 1, 0, 0, true);
    };
    keep.push(u);
    if (keep.length > 6) keep.shift();
    setTimeout(paint, natural ? 1500 : 800);
    speechSynthesis.speak(u);
  }

  // Где сейчас чтение: если следующая фраза уже поставлена, но ещё не зазвучала, то в её начале
  const curIdx = () => S.pendIdx >= 0 ? S.pendIdx : (S.boundaryAt ? S.lastIdx : S.cs);

  function pauseReading() {
    if (S.state !== 'playing') return;
    S.gen++;
    S.u = null;
    try { speechSynthesis.cancel(); } catch (e) {}
    S.resumeIdx = curIdx();
    S.state = 'paused';
    mediaSync();
  }

  function resumeReading() {
    if (S.state !== 'paused') return;
    speakFrom(S.resumeIdx);
  }

  function stopReading() {
    S.gen++;
    S.u = null;
    try { speechSynthesis.cancel(); } catch (e) {}
    S.state = 'idle';
    S.ext = null;
    S.doc = null; S.chunks = []; S.sp = null; S.sy = null; S.lang = null; S.pendIdx = -1;
    if (HL) { HL.sent.clear(); HL.word.clear(); }
    saveCps();
    mediaTeardown();
  }

  /* ---------- плавная непрерывная прокрутка ---------- */

  function scrollParentOf(el) {
    for (let e = el; e && e !== document.body && e !== document.documentElement; e = e.parentElement) {
      const o = getComputedStyle(e).overflowY;
      if (/(auto|scroll|overlay)/.test(o) && e.scrollHeight > e.clientHeight + 4) return e;
    }
    return null;
  }

  function focusIdx() {
    const now = performance.now();
    if (S.boundaryAt && now - S.boundaryAt < 2500) return S.lastIdx;
    const est = S.cs + Math.floor((now - S.t0) / 1000 * calCps * rate);
    return Math.min(S.ce - 1, Math.max(S.cs, est));
  }

  function startLoop() {
    if (!S.raf) { S.lastTs = 0; S.raf = requestAnimationFrame(loop); }
  }

  function loop(ts) {
    if (S.state === 'idle') { S.raf = 0; return; }
    S.raf = requestAnimationFrame(loop);

    const dt = S.lastTs ? Math.min(0.05, Math.max(0.001, (ts - S.lastTs) / 1000)) : 0.016;
    S.lastTs = ts;

    // пока открыто круговое меню, страницу не двигаем: иначе меню "уезжает" и закрывается
    if (isOpen || S.state !== 'playing' || !cfg.scroll || performance.now() < S.noScrollUntil || (S.doc && S.doc.field)) { S.sy = null; return; }

    try {
      const i = focusIdx();
      S.tmp = rangeOf(i, i + 1, S.tmp || document.createRange());
      let rc = S.tmp.getClientRects()[0];
      if (!rc || (!rc.width && !rc.height)) rc = S.tmp.getBoundingClientRect();
      if (!rc || (!rc.width && !rc.height)) return;

      const sp = S.sp;
      let top = 0, h = innerHeight;
      if (sp) { const r = sp.getBoundingClientRect(); top = r.top; h = sp.clientHeight; }

      // собственная дробная позиция прокрутки: без округления до целых px — иначе рывки
      const cur = sp ? sp.scrollTop : window.scrollY;
      if (S.sy == null || Math.abs(S.sy - cur) > 3) S.sy = cur;

      const dy = rc.top - (top + h * 0.33);
      const k = 1 - Math.exp(-dt / SMOOTH[smoothIdx].v);   // экспоненциальное сглаживание, не зависит от FPS
      const lim = SCROLL_MAX * dt;
      const step = Math.max(-lim, Math.min(lim, dy * k));
      if (Math.abs(step) < 0.01) return;

      S.sy += step;
      S.ownScrollAt = performance.now();
      // behavior:'instant' — чтобы CSS scroll-behavior:smooth на сайте не добавлял свою анимацию
      if (sp) sp.scrollTo({ top: S.sy, behavior: 'instant' });
      else window.scrollTo({ top: S.sy, left: window.scrollX, behavior: 'instant' });
    } catch (e) {}
  }

  const hold = () => { S.noScrollUntil = performance.now() + 3500; };
  window.addEventListener('wheel', hold, { passive: true, capture: true });
  window.addEventListener('pointercancel', hold, true);
  window.addEventListener('keydown', e => {
    if (['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' '].includes(e.key)) hold();
  }, true);

  /* ---------- переход по тексту тапом ---------- */

  let down = null;

  // true — озвучка запущена с места тапа
  function jumpAt(x, y) {
    const wasIdle = S.state === 'idle';
    if (wasIdle) {
      // озвучка ещё не идёт: тап по тексту запускает её с этого места
      const c0 = caretAt(x, y);
      if (!c0 || !c0.node || c0.node.nodeType !== 3 || !c0.node.data.trim()) return false;
      S.doc = buildDoc();
      S.chunks = makeChunks(S.doc.text);
      if (!S.chunks.length) { S.doc = null; S.chunks = []; return false; }
    }
    const fail = () => { if (wasIdle) { S.doc = null; S.chunks = []; } return false; };
    const c = caretAt(x, y);
    if (!c || !S.doc) return fail();
    let idx = toGlobal(c.node, c.offset);
    if (idx == null) return fail();
    const t = S.doc.text;
    while (idx > 0 && /[\p{L}\p{N}_]/u.test(t[idx - 1])) idx--;
    // тап должен попасть по тексту, а не рядом с ним
    try {
      const rc = rangeOf(idx, idx + 1).getBoundingClientRect();
      if (Math.abs(y - (rc.top + rc.bottom) / 2) > rc.height + 14) return fail();
    } catch (e) { return fail(); }
    S.noScrollUntil = 0;
    speakFrom(idx);
    return true;
  }

  // Тап по ссылке или кнопке, который озвучку не запустил (нет текста под пальцем): подсказываем, что делать
  function hintFor(a) {
    let t = '';
    try { t = (a.getAttribute('aria-label') || a.title || a.innerText || a.textContent || '').replace(/\s+/g, ' ').trim(); } catch (e) {}
    if (t.length > 40) t = t.slice(0, 40) + '…';
    toast((t ? '«' + t + '»: ' : '') + 'удерживайте, чтобы открыть', 1800);
  }

  /* ---------- поля ввода: к ним скрипт не прикасается ---------- */

  const EDITABLE_SEL = 'input,textarea,select,[contenteditable=""],[contenteditable="true"],[contenteditable="plaintext-only"],[role="textbox"],[role="searchbox"],[role="combobox"]';

  function inEditable(t) {
    try {
      if (t && t.nodeType !== 1) t = t.parentElement;
      if (!t) return false;
      return !!(t.isContentEditable || (t.closest && t.closest(EDITABLE_SEL)));
    } catch (e) { return false; }
  }

  function isTextEntry(el) {
    if (!el || el.nodeType !== 1) return false;
    if (el.isContentEditable || el.tagName === 'TEXTAREA') return true;
    if (el.tagName === 'INPUT') return !/^(button|submit|reset|checkbox|radio|range|color|file|image|hidden)$/i.test(el.type || 'text');
    return /^(textbox|searchbox|combobox)$/.test(el.getAttribute('role') || '');
  }

  // сейчас что-то печатают (поле в фокусе, открыта клавиатура)
  function typingNow() {
    try { return isTextEntry(deepActive()); } catch (e) { return false; }
  }

  /* ---------- перемотка свайпами влево/вправо ---------- */

  const SWIPE_RIGHT_NEXT = true;   // вправо — следующая фраза, влево — предыдущая (false — наоборот)
  const SWIPE_BACK = 1;            // на сколько предложений назад уводит свайп
  const SWIPE_MIN = 50;            // минимальная длина свайпа, px
  const SWIPE_SLOPE = 1.5;         // насколько горизонтальнее вертикали должен быть свайп (большой палец ведёт дугой, с 2 промахов было много)
  const SWIPE_MAX_MS = 900;        // быстрее этого времени
  const SWIPE_EDGE = 24;           // у краёв экрана свайп отдан системе (жест «назад»)
  let sw = null;

  function hScrollable(el) {
    try {
      if (el && el.nodeType !== 1) el = el.parentElement;
      for (let e = el; e && e !== document.body && e !== document.documentElement; e = e.parentElement) {
        const o = getComputedStyle(e).overflowX;
        if (/(auto|scroll)/.test(o) && e.scrollWidth > e.clientWidth + 4) return true;   // карусель, таблица, код — не мешаем
      }
    } catch (e) {}
    return false;
  }

  window.addEventListener('touchstart', e => {
    sw = null;
    if (!cfg.swipe || !cfg.read || S.state === 'idle' || isOpen || e.touches.length !== 1) return;
    const t = e.touches[0];
    if (t.clientX < SWIPE_EDGE || t.clientX > innerWidth - SWIPE_EDGE) return;
    const el = (e.composedPath && e.composedPath()[0]) || e.target;
    // пока читается поле ввода, оно в фокусе и клавиатура открыта: свайпы при этом работают, в том числе по самому полю
    const reading = !!(S.doc && S.doc.field);
    if (!reading && (inEditable(el) || typingNow())) return;
    if (!(reading && inEditable(el)) && hScrollable(el)) return;
    sw = { x: t.clientX, y: t.clientY, t: performance.now() };
  }, { passive: true, capture: true });

  window.addEventListener('touchend', e => {
    const s0 = sw; sw = null;
    if (!s0 || S.state === 'idle' || !e.changedTouches.length) return;
    const t = e.changedTouches[0];
    const dx = t.clientX - s0.x, dy = t.clientY - s0.y;
    if (performance.now() - s0.t > SWIPE_MAX_MS || Math.abs(dx) < SWIPE_MIN || Math.abs(dx) < Math.abs(dy) * SWIPE_SLOPE) return;
    skipSentence((dx > 0) === SWIPE_RIGHT_NEXT ? 1 : -SWIPE_BACK);
  }, { passive: true, capture: true });

  window.addEventListener('touchcancel', () => { sw = null; }, { passive: true, capture: true });

  /* ---------- подсказка на экране и вибрация ---------- */

  let toastEl = null, toastTimer = 0;
  function toast(msg, ms) {
    try {
      raise();
      toastEl = toastEl || root.querySelector('.toast');
      toastEl.textContent = msg;
      toastEl.classList.add('on');
      clearTimeout(toastTimer);
      toastTimer = setTimeout(() => toastEl.classList.remove('on'), ms || 1300);
    } catch (e) {}
  }
  const buzz = ms => { try { if (navigator.vibrate) navigator.vibrate(ms); } catch (e) {} };

  function onCfgChange(k) {
    if (k === 'read' && !cfg.read) stopReading();
    if (k === 'hlSentence' || k === 'hlWord') repaint();
    if (k === 'pad') { if (cfg.pad) { if (anyPad()) padStart(); } else padStop(); }
    if (k === 'media') { if (cfg.media) mediaSync(); else mediaTeardown(); }
    if (k === 'tilt') { if (cfg.tilt) { if (lastField) tiltStart(); } else tiltStop(); }
    if (k === 'darkAuto' && cfg.darkAuto) autoDark();
    if (k === 'trAuto' && cfg.trAuto && TR.need && !TR.on) trStart(false);
  }

  /* ---------- скорость речи ---------- */

  let rateTimer = 0;
  function setRate(r, quiet) {
    r = Math.max(0.5, Math.min(3, Math.round(r * 20) / 20));
    if (r === rate) return;
    rate = r;
    try { GM_setValue('rate', rate); } catch (e) {}
    if (!quiet) toast(fmt(rate));
    if (S.state === 'playing') {
      // новую скорость применяем с текущего слова; при быстром удержании кнопки — один раз в конце
      clearTimeout(rateTimer);
      rateTimer = setTimeout(() => { if (S.state === 'playing') speakFrom(curIdx()); }, 350);
    }
  }

  /* ---------- управление чтением: пауза, шаги по предложениям и абзацам ---------- */

  function togglePlay() {
    if (S.state === 'playing') pauseReading(); else mediaPlay();
  }

  function mediaPlay() {
    if (S.state === 'paused') resumeReading();
    else if (S.state === 'idle') startFromViewport();
  }

  // Читать с того места, которое сейчас на экране
  function startFromViewport() {
    if (!cfg.read || !('speechSynthesis' in window)) return;
    stopReading();
    S.doc = buildDoc();
    S.chunks = makeChunks(S.doc.text);
    if (!S.chunks.length) { S.doc = null; toast('На странице нет текста'); return; }
    speakFrom(viewportIdx());
  }

  function viewportIdx() {
    const t = S.doc.text;
    const wordStart = idx => { while (idx > 0 && /[\p{L}\p{N}_]/u.test(t[idx - 1])) idx--; return idx; };
    // 1) пробуем найти текст в нескольких точках экрана сверху вниз
    for (const fy of [0.1, 0.2, 0.3, 0.4, 0.5, 0.62, 0.74, 0.86]) {
      for (const fx of [0.5, 0.25, 0.75, 0.1, 0.9]) {
        const c = caretAt(innerWidth * fx, innerHeight * fy);
        if (!c || !c.node || c.node.nodeType !== 3 || !S.doc.map.has(c.node)) continue;
        const idx = toGlobal(c.node, c.offset);
        if (idx != null) return wordStart(idx);
      }
    }
    // 2) запасной путь: первый текстовый узел, который заканчивается ниже верхнего края экрана
    try {
      const sg = S.doc.segs, r = document.createRange();
      let lo = 0, hi = sg.length - 1, ans = -1;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        r.selectNodeContents(sg[mid].node);
        if (r.getBoundingClientRect().bottom > 0) { ans = mid; hi = mid - 1; } else lo = mid + 1;
      }
      if (ans >= 0) return sg[ans].g;
    } catch (e) {}
    return 0;
  }

  function jumpChunk(ci) {
    if (ci >= S.chunks.length) { stopReading(); return; }
    ci = Math.max(0, ci);
    const c = S.chunks[ci];
    // сразу переносим «текущее место» на новую фразу целиком (номер, границы, таймер), чтобы быстрые повторные нажатия
    // считались от нового места, а до начала речи прокрутка не считала по старой фразе
    S.ci = ci; S.cs = c.s; S.ce = c.e; S.lastIdx = c.s; S.boundaryAt = 0;
    S.t0 = performance.now() + START_LAG; S.noScrollUntil = 0;
    repaint(); // сразу переносим подсветку на тот же фрагмент, с которого будет запущена речь
    buzz(15);
    speakFrom(c.s);
  }

  // Шаг по предложениям. Длинное предложение, разбитое на части по 220 символов, для перемотки остаётся одним.
  // «Назад» отсчитывает -d предложений от начала текущего (d = -1 — в начало предыдущего)
  function skipSentence(d) {
    if (S.state === 'idle' || !S.chunks.length) return;
    if (d > 0) {
      let j = S.ci + 1;
      while (j < S.chunks.length && S.chunks[j].cont) j++;
      jumpChunk(j);
      return;
    }
    let i = sentStart(S.ci);
    for (let n = d; n < 0; n++) i = sentStart(Math.max(0, i - 1));
    jumpChunk(i);
  }

  function paraStart(i) {
    const c = S.chunks[i];
    if (!c) return false;
    const t = S.doc.text;
    let k = c.s - 1;
    while (k >= 0 && t[k] === ' ') k--;
    return k < 0 || t[k] === '\n';
  }

  // «Назад» по абзацам ведёт себя так же: из середины абзаца (или через 2,5 с после его начала) — в начало текущего
  function skipPara(d) {
    if (S.state === 'idle' || !S.chunks.length) return;
    let i = S.ci;
    if (d > 0) {
      i++;
      while (i < S.chunks.length && !paraStart(i)) i++;
    } else {
      let p = i;
      while (p > 0 && !paraStart(p)) p--;
      const restart = p < i || (S.state === 'playing' && performance.now() - S.t0 > 2500);
      if (restart) i = p;
      else {
        i = Math.max(0, p - 1);
        while (i > 0 && !paraStart(i)) i--;
      }
    }
    jumpChunk(i);
  }

  function seekToTime(sec) {
    if (S.state === 'idle' || !S.doc || !(sec >= 0)) return;
    const idx = Math.min(S.doc.text.length - 1, Math.round(sec * calCps * rate));
    let ci = chunkAt(idx);
    if (ci < 0) ci = S.chunks.length - 1;
    jumpChunk(ci);
  }

  /* ---------- поле ввода ---------- */

  let lastField = null;

  function deepActive() {
    let a = document.activeElement;
    while (a && a.shadowRoot && a.shadowRoot.activeElement) a = a.shadowRoot.activeElement;
    return a;
  }

  function editableKind(el) {
    if (!el || el.nodeType !== 1) return null;
    if (el.tagName === 'TEXTAREA') return 'value';
    if (el.tagName === 'INPUT') {
      const t = (el.type || 'text').toLowerCase();
      if (!/^(text|search|url|tel|email)$/.test(t)) return null;                       // пароли и прочее не читаем
      if (/password|cc-|one-time-code/i.test(el.getAttribute('autocomplete') || '')) return null;
      return 'value';
    }
    return el.isContentEditable ? 'rich' : null;
  }

  function fieldTarget() {
    const a = deepActive();
    if (editableKind(a)) return a;
    if (lastField && lastField.isConnected && editableKind(lastField)) return lastField;
    return null;
  }

  function fieldText(el) {
    if (editableKind(el) === 'value') {
      let a = null, b = null;
      try { a = el.selectionStart; b = el.selectionEnd; } catch (e) {}
      const v = el.value || '';
      return (a != null && b != null && b > a) ? v.slice(a, b) : v;      // выделено — читаем выделенное
    }
    const s = getSelection();
    if (s && !s.isCollapsed && el.contains(s.anchorNode)) return s.toString();
    return el.innerText || el.textContent || '';
  }

  // Прочитать поле ввода (в фокусе или то, где вы печатали последним)
  function readField(silent) {
    if (!cfg.read || !('speechSynthesis' in window)) return;
    const el = fieldTarget();
    if (!el) { if (!silent) toast('Нет поля ввода'); return; }
    const raw = fieldText(el).replace(/\r/g, '').replace(/[^\S\n]+/g, ' ').trim();
    if (!raw) { if (!silent) toast('Поле пустое'); return; }
    const chunks = makeChunks(raw);
    if (!chunks.length) { if (!silent) toast('Нечего читать'); return; }
    stopReading();
    S.doc = { text: raw, segs: [], map: new Map(), field: true };
    S.chunks = chunks;
    const cyr = (raw.match(/[Ѐ-ӿ]/g) || []).length;
    const lat = (raw.match(/[A-Za-z]/g) || []).length;
    S.lang = cyr > lat ? (/[іїєґІЇЄҐ]/.test(raw) ? 'uk-UA' : 'ru-RU') : null;
    buzz(FIELD_BUZZ);
    speakFrom(0);
  }

  window.addEventListener('focusin', e => {
    const t = (e.composedPath && e.composedPath()[0]) || e.target;
    if (editableKind(t)) { lastField = t; if (cfg.tilt) tiltStart(); }
  }, true);

  /* ---------- медиа-команды: кнопки наушников, шторка уведомлений, часы ---------- */

  // Chrome отдаёт media-кнопки только странице, где «играет» звук. Озвучка (speechSynthesis) таким звуком
  // не считается, поэтому на время чтения крутится беззвучная дорожка — она и делает страницу получателем кнопок.

  const MS = IS_TOP && navigator.mediaSession ? navigator.mediaSession : null;
  const MS_ACTIONS = {
    play: () => mediaPlay(),
    pause: () => pauseReading(),
    stop: () => stopReading(),
    previoustrack: () => skipSentence(-1),
    nexttrack: () => skipSentence(1),
    seekbackward: () => skipPara(-1),
    seekforward: () => skipPara(1),
    seekto: d => seekToTime(d && d.seekTime)
  };
  let silent = null, ownPause = false, msOn = false;

  function wavUrl(asData) {
    const hz = 8000, n = hz * 10;                     // 10 с тишины: совсем короткие ролики Chrome за медиа не считает
    const b = new Uint8Array(44 + n);
    const dv = new DataView(b.buffer);
    const str = (o, s) => { for (let i = 0; i < s.length; i++) b[o + i] = s.charCodeAt(i); };
    str(0, 'RIFF'); dv.setUint32(4, 36 + n, true); str(8, 'WAVE'); str(12, 'fmt ');
    dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, 1, true);
    dv.setUint32(24, hz, true); dv.setUint32(28, hz, true); dv.setUint16(32, 1, true); dv.setUint16(34, 8, true);
    str(36, 'data'); dv.setUint32(40, n, true); b.fill(128, 44);       // 8 бит без знака: 128 — тишина
    if (!asData) return URL.createObjectURL(new Blob([b], { type: 'audio/wav' }));
    let s = '';
    for (let i = 0; i < b.length; i += 8192) s += String.fromCharCode.apply(null, b.subarray(i, i + 8192));
    return 'data:audio/wav;base64,' + btoa(s);
  }

  function silentEl() {
    if (silent) return silent;
    silent = new Audio();
    silent.loop = true;
    silent.setAttribute('playsinline', '');
    try { silent.src = wavUrl(false); } catch (e) { try { silent.src = wavUrl(true); } catch (e2) {} }
    let triedData = false;
    silent.addEventListener('error', () => {            // сайт запретил blob: в media-src — пробуем data:
      if (triedData) return;
      triedData = true;
      try { silent.src = wavUrl(true); silent.load(); if (S.state === 'playing') silent.play().catch(() => {}); } catch (e) {}
    });
    silent.addEventListener('pause', () => {
      if (ownPause) { ownPause = false; return; }
      if (S.state === 'playing') pauseReading();       // звук перехватил звонок или другое приложение
    });
    return silent;
  }
  function silentPlay() {
    const a = silentEl();
    if (a.paused) { const p = a.play(); if (p && p.catch) p.catch(() => {}); }
  }
  function silentPause() {
    if (silent && !silent.paused) { ownPause = true; silent.pause(); }
  }

  function otherMediaPlaying() {
    try {
      return Array.from(document.querySelectorAll('video,audio')).some(m => m !== silent && !m.paused && !m.ended && m.readyState > 2);
    } catch (e) { return false; }
  }

  function mediaSync() {
    if (!MS || !cfg.media) return;
    if (S.state === 'idle') { mediaTeardown(); return; }
    if (!msOn) {
      if (otherMediaPlaying()) return;                 // на странице играет видео или музыка — их кнопки не трогаем
      msOn = true;
      for (const a of Object.keys(MS_ACTIONS)) { try { MS.setActionHandler(a, MS_ACTIONS[a]); } catch (e) {} }
    }
    try {
      MS.metadata = new MediaMetadata({
        title: (S.doc && S.doc.field) ? 'Поле ввода' : (document.title || location.hostname),
        artist: location.hostname,
        album: 'Озвучка'
      });
    } catch (e) {}
    if (S.state === 'playing') { silentPlay(); MS.playbackState = 'playing'; }
    else { silentPause(); MS.playbackState = 'paused'; }
    mediaPosition();
  }

  function mediaTeardown() {
    silentPause();
    if (!MS || !msOn) return;
    msOn = false;
    for (const a of Object.keys(MS_ACTIONS)) { try { MS.setActionHandler(a, null); } catch (e) {} }
    try { MS.playbackState = 'none'; MS.metadata = null; } catch (e) {}
  }

  // Полоса перемотки в шторке: длительность оценивается по числу символов и скорости речи, поправка — на каждой фразе
  function mediaPosition() {
    if (!MS || !msOn || !S.doc || !MS.setPositionState) return;
    try {
      const cps = calCps * rate, dur = Math.max(1, S.doc.text.length / cps);
      MS.setPositionState({ duration: dur, playbackRate: 1, position: Math.min(dur, S.cs / cps) });
    } catch (e) {}
  }

  /* ---------- геймпад ---------- */

  const padState = new Map();
  let padTimer = 0;

  function anyPad() {
    try { return Array.from(navigator.getGamepads ? navigator.getGamepads() : []).some(g => g && g.connected); } catch (e) { return false; }
  }
  function padStart() {
    if (!IS_TOP || !cfg.pad || padTimer) return;
    padTimer = setInterval(padPoll, 40);
  }
  function padStop() {
    clearInterval(padTimer);
    padTimer = 0;
    padState.clear();
  }

  function padPoll() {
    if (document.hidden) return;
    let list = [];
    try { list = navigator.getGamepads ? Array.from(navigator.getGamepads()) : []; } catch (e) {}
    const now = performance.now();
    let any = false;
    for (const gp of list) {
      if (!gp || !gp.connected) continue;
      any = true;
      let st = padState.get(gp.index);
      const fresh = !st;                                // кнопка, которой «разбудили» геймпад, действия не вызывает
      if (fresh) { st = {}; padState.set(gp.index, st); }
      gp.buttons.forEach((b, i) => {
        const on = b.pressed || b.value > 0.6;
        const d = st[i];
        if (on) {
          if (!d) { st[i] = { t: now, last: now }; if (!fresh) padPress(i); }
          else if (PAD_REPEAT[i] && now - d.t > PAD_REPEAT_DELAY && now - d.last > PAD_REPEAT[i]) { d.last = now; padPress(i); }
        } else if (d) delete st[i];
      });
    }
    if (!any) padStop();
  }

  function padPress(i) {
    if (padDebug) { toast('Кнопка ' + i, 900); return; }
    switch (i) {
      case PAD.play: if (cfg.read) togglePlay(); break;
      case PAD.stop: stopReading(); break;
      case PAD.field:
        if (S.state !== 'idle' && S.doc && S.doc.field) stopReading(); else readField();
        break;
      case PAD.here: startFromViewport(); break;
      case PAD.parPrev: skipPara(-1); break;
      case PAD.parNext: skipPara(1); break;
      case PAD.prev: skipSentence(-1); break;
      case PAD.next: skipSentence(1); break;
      case PAD.rateUp: setRate(rate + 0.1); break;
      case PAD.rateDown: setRate(rate - 0.1); break;
    }
  }

  /* ---------- чтение поля ввода: телефон вертикально ---------- */

  // beta ≈ 90° — телефон стоит вертикально верхом вверх. По beta, а не по gamma: в вертикали
  // углы alpha и gamma вырождаются и «прыгают», а beta остаётся устойчивой.
  let tiltOn = false, tiltIn = 0, tiltArmed = false, tiltLast = 0, lastInputAt = 0;

  function onTilt(e) {
    if (!cfg.tilt || e.beta == null) return;
    const ot = screen.orientation && screen.orientation.type;
    if (ot && !/^portrait/.test(ot)) { tiltIn = 0; return; }       // только портрет
    const dev = Math.abs(e.beta - TILT.center);
    if (dev > TILT.arm) { tiltArmed = true; tiltIn = 0; return; }  // отклонились — жест «взведён»
    if (dev > TILT.tol) { tiltIn = 0; return; }
    if (!tiltArmed) return;                                        // уже стоял вертикально — не срабатываем
    const now = performance.now();
    if (!tiltIn) { tiltIn = now; return; }
    if (now - tiltIn < TILT.hold || now - tiltLast < TILT.cooldown || now - lastInputAt < TILT.typing) return;
    tiltArmed = false; tiltIn = 0; tiltLast = now;
    if (!document.hidden) readField(true);
  }
  function tiltStart() {
    if (!IS_TOP || tiltOn || !cfg.tilt) return;
    tiltOn = true; tiltArmed = false; tiltIn = 0;
    window.addEventListener('deviceorientation', onTilt, true);
  }
  function tiltStop() {
    if (!tiltOn) return;
    tiltOn = false;
    window.removeEventListener('deviceorientation', onTilt, true);
  }
  window.addEventListener('input', () => { lastInputAt = performance.now(); }, true);

  /* ---------- запуск геймпада ---------- */

  if (IS_TOP) {
    window.addEventListener('gamepadconnected', () => padStart());
    window.addEventListener('gamepaddisconnected', () => { if (!anyPad()) padStop(); });
    if (cfg.pad && anyPad()) padStart();
  }

  /* ---------- открытие в новой вкладке ---------- */

  // profile (0-5) понимает только браузер универсального приложения; в остальных менеджерах опция игнорируется
  function openLink(href, profile) {
    const o = { active: true, insert: true, setParent: true };
    if (profile != null) o.profile = profile;
    try {
      if (typeof GM_openInTab === 'function') { GM_openInTab(href, o); return; }
    } catch (e) {}
    window.open(href, '_blank', 'noopener');
  }

  /* ---------- что нажали: ссылка или кнопка, открывающая страницу ---------- */

  // Нажимаемым считается <a href>, кнопка, [role=button/link], элемент с onclick/data-href; в крайнем случае — любой элемент с курсором-«рукой»
  const CLICKABLE = 'a[href],button,input[type=button],input[type=submit],input[type=image],[role=button],[role=link],[role=menuitem],[onclick],[data-href],[data-url],[data-link]';
  const PROBE_MS = 1500;   // сколько ждём, что кнопка попытается открыть страницу

  function targetFrom(e) {
    const path = e.composedPath ? e.composedPath() : [e.target];
    const chain = [];
    for (const n of path) {
      if (!n || n.nodeType !== 1) continue;
      if (n === host) return null;
      if (n === document.body || n === document.documentElement) break;
      chain.push(n);
      if (chain.length >= 8) break;
    }
    if (!chain.length || inEditable(chain[0])) return null;
    let el = chain.find(n => { try { return n.matches(CLICKABLE); } catch (x) { return false; } });
    if (!el) el = chain.find(n => { try { return getComputedStyle(n).cursor === 'pointer'; } catch (x) { return false; } });
    return el || null;
  }

  // Адрес, который виден без клика
  function staticUrl(el) {
    try {
      const a = el.closest('a[href]');
      if (a) {
        const h = (a.getAttribute('href') || '').trim();
        if (h && h !== '#' && !/^javascript:/i.test(h)) return a.href;
      }
      for (const k of ['data-href', 'data-url', 'data-link']) {
        const h = el.closest('[' + k + ']');
        const v = h && (h.getAttribute(k) || '').trim();
        if (v && /^(https?:\/\/|\/|\.\/|\.\.\/)/i.test(v)) return new URL(v, location.href).href;
      }
    } catch (e) {}
    return null;
  }

  // Нажимает кнопку и перехватывает переход, не давая странице уйти. Результат: {url}, {post:true} или null
  function probeUrl(el) {
    return new Promise(resolve => {
      const W = typeof unsafeWindow !== 'undefined' ? unsafeWindow : window;
      const undo = [];
      let done = false;
      const finish = r => {
        if (done) return;
        done = true;
        undo.forEach(f => { try { f(); } catch (e) {} });
        resolve(r);
      };
      try {   // location.href=…, location.assign, форма, роутер сайта
        const nav = W.navigation;
        if (nav && nav.addEventListener) {
          const onNav = ev => {
            if (ev.hashChange || ev.downloadRequest != null) return;
            const u = ev.destination && ev.destination.url;
            if (!u || u === location.href) return;
            if (ev.cancelable) ev.preventDefault();
            finish(ev.formData ? { post: true } : { url: u });
          };
          nav.addEventListener('navigate', onNav);
          undo.push(() => nav.removeEventListener('navigate', onNav));
        }
      } catch (e) {}
      try {   // window.open(url) на время клика
        const had = Object.prototype.hasOwnProperty.call(W, 'open'), orig = W.open;
        W.open = function (u) {
          try { if (u) finish({ url: new URL(String(u), location.href).href }); } catch (e) {}
          return null;
        };
        undo.push(() => { if (had) W.open = orig; else delete W.open; });
      } catch (e) {}
      setTimeout(() => finish(null), PROBE_MS);
      try { el.click(); } catch (e) { finish(null); }
    });
  }

  // «Здесь»: ссылка с адресом открывается в этой же вкладке, а кнопка нажимается по-настоящему, как пальцем
  function pressHere(el) {
    try {
      const path = [];
      for (let e = el; e && path.length < 16; e = e.parentElement) path.push(e);
      nvGest = { path, t: performance.now() };   // нажатие считается вашим: иначе блокировка автозапуска не даст включиться плееру
      el.click();
    } catch (e) {}
  }

  async function openTarget(el, profile, same) {
    let url = staticUrl(el);
    if (!url && same) { pressHere(el); return; }
    if (!url) {
      toast('Определяю адрес…', 1600);
      const r = await probeUrl(el);
      if (r && r.post) { toast('Это отправка формы (POST) — в новой вкладке не открыть', 2800); return; }
      url = r && r.url;
    }
    if (!url) { toast('Эта кнопка не открывает страницу', 2200); return; }
    if (same) { location.href = url; return; }
    openLink(url, profile);
  }

  /* ---------- перевод страницы на русский ---------- */

  // Перевод идёт через Google Переводчик (адрес translate.googleapis.com, без ключа): текст страницы уходит туда.
  // Меняются сами текстовые узлы, поэтому озвучка читает уже русский текст, а «Показать оригинал» возвращает всё как было.
  const TR_URL = 'https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=ru&dt=t&q=';
  const TR_BATCH = 1500;   // длина одного запроса в закодированном виде
  const TR_PASS = 40000;   // сколько символов переводим за один проход (остальное — по мере прокрутки)
  const TR_PAR = 3;        // запросов одновременно

  const TR = { on: false, busy: false, need: false, auto: false, lang: null, src: null, gen: 0, map: new Map(), obs: null, timer: 0, failUntil: 0 };

  // Язык страницы по её тексту (атрибуту lang на сайтах часто верить нельзя):
  // 'ru' — русский, 'uk' — украинский, 'other' — любой другой, null — текста пока мало
  function trLang() {
    try {
      if (!document.body) return null;
      let s = '', n;
      const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      while (s.length < 3000 && (n = w.nextNode())) {
        const p = n.parentElement;
        if (!p || /^(SCRIPT|STYLE|NOSCRIPT|TEXTAREA)$/i.test(p.tagName)) continue;
        s += n.data + ' ';
      }
      let all = 0, cyr = 0, uk = 0, ru = 0;
      for (const ch of s) {
        if (!/\p{L}/u.test(ch)) continue;
        all++;
        if (/[\u0400-\u04FF]/.test(ch)) {
          cyr++;
          if ('іїєґІЇЄҐ'.includes(ch)) uk++;
          else if ('ыэёЫЭЁ'.includes(ch)) ru++;
        }
      }
      if (all < 30) return null;
      if (cyr / all < 0.5) return 'other';
      if (uk / cyr >= 0.01) return 'uk';
      const hl = (document.documentElement.lang || '').toLowerCase();
      return (ru / cyr >= 0.004 || /^ru/.test(hl)) ? 'ru' : 'other';
    } catch (e) { return null; }
  }

  // Нужен ли перевод: страница не на русском и текста на ней достаточно
  function trCheck() {
    if (!IS_TOP || TR.on) return;
    if (!/html/i.test(document.contentType || 'text/html')) { TR.need = false; return; }
    TR.lang = trLang();
    TR.need = TR.lang != null && TR.lang !== 'ru';
  }

  // Текстовые узлы для перевода: сначала то, что на экране и ниже, потом то, что выше
  function trNodes() {
    const out = [];
    if (!document.body) return out;
    const info = new Map();     // родитель -> 0 нельзя, 1 можно, 2 можно, но переносы строк важны (white-space: pre*)
    const kind = p => {
      let v = info.get(p);
      if (v === undefined) {
        v = 0;
        try {
          if (!/^(SCRIPT|STYLE|NOSCRIPT|TEXTAREA|SELECT|OPTION|CODE|PRE|KBD|SAMP)$/i.test(p.tagName) &&
              !p.closest('svg,code,pre,[translate="no"],.notranslate') && !inEditable(p) &&
              (p.checkVisibility ? p.checkVisibility({ checkVisibilityCSS: true }) : p.getClientRects().length > 0)) {
            v = /^pre/.test(getComputedStyle(p).whiteSpace) ? 2 : 1;
          }
        } catch (e) {}
        info.set(p, v);
      }
      return v;
    };
    const list = [];
    const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    let n;
    while ((n = w.nextNode())) {
      const p = n.parentElement;
      if (!p || !/\p{L}/u.test(n.data)) continue;
      const e = TR.map.get(n);
      if (e && e.t === n.data) continue;                     // уже переведён
      const k = kind(p);
      if (!k || (k === 2 && n.data.includes('\n'))) continue;
      list.push(n);
    }
    const bottom = new Map(), after = [], before = [];
    for (const nd of list) {
      const p = nd.parentElement;
      let b = bottom.get(p);
      if (b === undefined) { b = p.getBoundingClientRect().bottom; bottom.set(p, b); }
      (b > -40 ? after : before).push(nd);
    }
    let total = 0;
    for (const nd of after.concat(before)) {
      if (total > TR_PASS) break;
      out.push(nd);
      total += nd.data.length;
    }
    return out;
  }

  // Слишком длинный кусок режем на части (по предложениям, потом по пробелам), чтобы адрес запроса не выходил за предел
  function trPieces(s) {
    const out = [];
    while (s) {
      let len = 0, i = 0, sent = 0, space = 0;
      for (const ch of s) {
        const l = encodeURIComponent(ch).length;
        if (len + l > TR_BATCH) break;
        len += l; i += ch.length;
        if ('.!?。！？'.includes(ch)) sent = i; else if (ch === ' ') space = i;
      }
      if (i >= s.length) { out.push(s); break; }
      const cut = sent > i / 3 ? sent : space > i / 3 ? space : i;
      out.push(s.slice(0, cut));
      s = s.slice(cut).replace(/^\s+/, '');
    }
    return out.map(x => x.trim()).filter(Boolean);
  }

  function trReq(q) {
    return new Promise((res, rej) => {
      GM_xmlhttpRequest({
        method: 'GET',
        url: TR_URL + encodeURIComponent(q),
        timeout: 20000,
        onload(r) {
          try {
            if (r.status !== 200) throw new Error('HTTP ' + r.status);
            const d = JSON.parse(r.responseText);
            res({ t: d[0].map(x => (x && x[0]) || '').join(''), lang: d[2] });
          } catch (e) { rej(e); }
        },
        onerror: rej,
        ontimeout: rej
      });
    });
  }

  // Кусочки идут одним запросом, по одному на строку. Если число строк в ответе не сошлось — делим пополам, пока не сойдётся
  async function trBatch(b) {
    const r = await trReq(b.map(u => u.text).join('\n'));
    if (!TR.src) TR.src = r.lang;
    const parts = r.t.split('\n');
    if (parts.length === b.length) return parts.map(x => x.trim());
    if (b.length === 1) return [r.t.replace(/\s+/g, ' ').trim()];
    const h = b.length >> 1;
    const a = await trBatch(b.slice(0, h));
    return a.concat(await trBatch(b.slice(h)));
  }

  function trApply(it) {
    const n = it.n;
    if (!n.isConnected || n.data !== it.raw) return;         // страница успела изменить этот текст: он переведётся при следующей проверке
    const tr = it.out.join(' ').replace(/\s+/g, ' ').trim();
    if (!tr || tr === it.core) { TR.map.set(n, { o: it.raw, t: it.raw }); return; }
    const t = it.lead + tr + it.trail;
    TR.map.set(n, { o: it.raw, t });
    n.data = t;
  }

  // Один проход: находит ещё не переведённый текст, переводит и подставляет по мере готовности
  async function trScan(first) {
    const gen = TR.gen;
    const stat = { done: 0, fail: 0, ru: false };
    const units = [];
    for (const n of trNodes()) {
      const raw = n.data;
      const m = /^(\s*)([\s\S]*?)(\s*)$/.exec(raw);
      let core = m[2].replace(/\s+/g, ' ');
      if (core.toWellFormed) core = core.toWellFormed();
      const it = { n, raw, core, lead: m[1], trail: m[3], out: [], left: 0 };
      const ps = trPieces(core);
      it.left = ps.length;
      ps.forEach((p, k) => units.push({ it, k, text: p }));
    }
    const batches = [];
    let cur = [], len = 0;
    for (const u of units) {
      const l = encodeURIComponent(u.text).length + 3;
      if (cur.length && len + l > TR_BATCH) { batches.push(cur); cur = []; len = 0; }
      cur.push(u); len += l;
    }
    if (cur.length) batches.push(cur);
    if (!batches.length) return stat;

    const run = async b => {
      try {
        const out = await trBatch(b);
        if (gen !== TR.gen) return;
        b.forEach((u, i) => {
          u.it.out[u.k] = out[i] || '';
          if (--u.it.left === 0) { trApply(u.it); stat.done++; }
        });
      } catch (e) { stat.fail++; }
    };
    await run(batches[0]);
    if (first && TR.src === 'ru') { stat.ru = true; trRevert(); return stat; }
    if (first && stat.fail && !stat.done) { TR.failUntil = performance.now() + 15000; return stat; }
    let bi = 1;
    const worker = async () => { while (bi < batches.length && stat.fail < 3 && gen === TR.gen) await run(batches[bi++]); };
    await Promise.all(Array.from({ length: TR_PAR }, worker));
    if (stat.fail) TR.failUntil = performance.now() + 15000;   // не долбим сервис, если он не отвечает
    return stat;
  }

  function trRevert() {
    for (const [n, e] of TR.map) { try { if (n.data === e.t) n.data = e.o; } catch (x) {} }
    TR.map.clear();
  }

  // Новый текст на странице (подгрузка, SPA) и прокрутка: доводим перевод до конца
  function trLater() {
    if (!TR.on || TR.timer) return;
    TR.timer = setTimeout(async () => {
      TR.timer = 0;
      if (!TR.on) return;
      if (TR.busy || S.state !== 'idle' || performance.now() < TR.failUntil) { trLater(); return; }   // во время озвучки текст не трогаем
      TR.busy = true;
      try { await trScan(false); } catch (e) {}
      TR.busy = false;
    }, 900);
  }

  function trWatch(on) {
    if (TR.obs) { TR.obs.disconnect(); TR.obs = null; }
    window.removeEventListener('scroll', trLater, true);
    if (!on || !document.body) return;
    TR.obs = new MutationObserver(ms => {
      for (const m of ms) {
        if (m.type === 'characterData') {
          const e = TR.map.get(m.target);
          if (e && m.target.data === e.t) continue;          // это наша же замена
          trLater(); return;
        }
        if (m.addedNodes.length) { trLater(); return; }
      }
    });
    TR.obs.observe(document.body, { childList: true, subtree: true, characterData: true });
    window.addEventListener('scroll', trLater, { passive: true, capture: true });
  }

  async function trStart(manual) {
    if (!IS_TOP || TR.on || TR.busy || !document.body) return;
    TR.busy = true;
    TR.src = null;
    stopReading();                                            // озвучка держит старый текст страницы
    if (manual) toast('🌐 Перевожу…', 1500);
    let st;
    try { st = await trScan(true); } catch (e) { st = { done: 0, fail: 1, ru: false }; }
    TR.busy = false;
    if (st.ru) {
      TR.need = false; TR.lang = 'ru';
      if (manual) toast('Страница уже на русском', 2000);
      buildMenu();
      return;
    }
    if (!st.done) {
      if (manual) toast(st.fail ? 'Не удалось перевести: нет ответа от Google Переводчика' : 'Нечего переводить', 2600);
      return;
    }
    TR.on = true;
    trWatch(true);
    buildMenu();
    toast('Переведено на русский', 1500);
  }

  function trRestore() {
    TR.gen++;
    stopReading();
    trWatch(false);
    clearTimeout(TR.timer); TR.timer = 0;
    trRevert();
    TR.on = false; TR.src = null;
    trCheck();
    buildMenu();
    toast('Показан оригинал', 1300);
  }

  /* ---------- обновление ---------- */

  function cmpVersions(a, b) {
    const x = String(a).split('.').map(n => parseInt(n, 10) || 0);
    const y = String(b).split('.').map(n => parseInt(n, 10) || 0);
    for (let i = 0; i < Math.max(x.length, y.length); i++) {
      const d = (x[i] || 0) - (y[i] || 0);
      if (d) return d > 0 ? 1 : -1;
    }
    return 0;
  }

  function checkUpdate() {
    const current = GM_info.script.version;
    GM_xmlhttpRequest({
      method: 'GET',
      url: RAW + '?t=' + Date.now(),
      nocache: true,
      onload(r) {
        const m = /@version\s+(\S+)/.exec(r.responseText || '');
        if (!m) { alert('Не удалось определить версию на GitHub'); return; }
        const latest = m[1];
        if (cmpVersions(latest, current) > 0) {
          if (confirm('Доступна версия ' + latest + ' (установлена ' + current + '). Обновить?')) {
            GM_openInTab(RAW + '?t=' + Date.now(), { active: true });
          }
        } else {
          alert('Установлена последняя версия (' + current + ')');
        }
      },
      onerror() { alert('Не удалось проверить обновление'); },
      ontimeout() { alert('Не удалось проверить обновление'); }
    });
  }

  buildMenu();
  // на document-start адрес вкладки в приложении мог ещё не обновиться: пункт про тёмную тему перестраиваем после загрузки
  if (IS_TOP) document.addEventListener('DOMContentLoaded', buildMenu);

  // Автоматическая тёмная тема: проверяем после загрузки, когда фон страницы уже нарисован; у страниц,
  // которые рисуются позже (сайты на JS), повторяем проверку несколько раз
  if (IS_TOP) {
    const run = () => {
      let n = 0;
      const tick = () => {
        if (autoDark() === 'wait' && ++n < 4) setTimeout(tick, 1000);
        else buildMenu();
      };
      setTimeout(tick, 700);
    };
    if (document.readyState === 'complete') run();
    else window.addEventListener('load', run, { once: true });
  }

  // Перевод на русский: язык страницы определяем после загрузки; у страниц, которые рисуются позже, проверяем ещё несколько раз
  if (IS_TOP) {
    let tries = 0;
    const tick = () => {
      if (TR.on || TR.busy) return;
      const was = TR.need;
      trCheck();
      if (TR.need !== was) buildMenu();
      if (TR.need && cfg.trAuto && !TR.auto) { TR.auto = true; trStart(false); }
      if (TR.lang == null && ++tries < 5) setTimeout(tick, 2000);
    };
    if (document.readyState === 'complete') setTimeout(tick, 900);
    else window.addEventListener('load', () => setTimeout(tick, 900), { once: true });
  }

  /* ---------- перехват событий ---------- */

  const LP_MS = 420;       // долгое нажатие на ссылке или кнопке, мс
  const LP_MOVE = 10;      // сдвиг пальца больше этого — это прокрутка, не долгое нажатие
  let lp = null;           // ожидающее долгое нажатие { x, y, a, timer }
  let clickGuard = false;  // после долгого нажатия съедаем «отпускание», чтобы ссылка не открылась

  function lpCancel() {
    if (lp) { clearTimeout(lp.timer); lp = null; }
  }

  function showLinkMenu(x, y, el) {
    linkEl = el;
    const items = buildItems();
    if (!items.length) return false;
    open(x, y, items);
    buzz(20);
    return true;
  }

  // Своё долгое нажатие по таймеру, а не по событию contextmenu: некоторые сайты (YouTube) гасят
  // touchstart, и тогда браузер contextmenu вообще не присылает
  function lpFire() {
    const s = lp; lp = null;
    if (!s || isOpen || !cfg.link) return;
    if (showLinkMenu(s.x, s.y, s.a)) clickGuard = true;
  }

  window.addEventListener('contextmenu', e => {
    const t = (e.composedPath && e.composedPath()[0]) || e.target;
    if (inEditable(t)) return;                      // поля ввода не трогаем
    if (host && e.composedPath && e.composedPath().includes(host)) { e.preventDefault(); return; }
    // меню уже открыто нашим таймером — родное не нужно
    if (isOpen && performance.now() - openedAt < 1500) { e.preventDefault(); e.stopPropagation(); return; }
    if (!cfg.link) return;
    const a = targetFrom(e);
    if (!a) return;                                 // не ссылка и не кнопка (обычный текст и т.п.): родное меню браузера
    lpCancel();
    if (showLinkMenu(e.clientX, e.clientY, a)) { e.preventDefault(); e.stopPropagation(); }
  }, true);

  // После долгого нажатия отпускание пальца даёт click/touchend: без этого ссылка откроется сама
  // (а на YouTube ещё и сработает тап-обработчик карточки)
  const swallow = e => {
    if (!clickGuard) return;
    if (host && e.composedPath && e.composedPath().includes(host)) return;   // кнопки самого меню не трогаем
    if (e.type === 'click') clickGuard = false;
    if (e.cancelable) e.preventDefault();
    e.stopImmediatePropagation();
  };
  ['click', 'touchend', 'mouseup'].forEach(t => window.addEventListener(t, swallow, { capture: true, passive: false }));

  window.addEventListener('dragstart', e => { if (isOpen) e.preventDefault(); }, true);

  window.addEventListener('pointerdown', e => {
    clickGuard = false;                             // новое касание — прошлое уже закончилось
    lpCancel();
    const inHost = host && e.composedPath().includes(host);
    if (isOpen && !inHost) { close(); down = null; return; }   // тап мимо меню только закрывает его: озвучку он не трогает
    down = { x: e.clientX, y: e.clientY, t: performance.now() };
    if (inHost || !cfg.link || !e.isPrimary || e.pointerType === 'mouse') return;
    const a = targetFrom(e);
    if (!a) return;
    lp = { x: e.clientX, y: e.clientY, a, timer: setTimeout(lpFire, LP_MS) };
  }, true);

  window.addEventListener('pointermove', e => {
    if (lp && Math.hypot(e.clientX - lp.x, e.clientY - lp.y) > LP_MOVE) lpCancel();
    if (down && Math.hypot(e.clientX - down.x, e.clientY - down.y) > 8) hold();
  }, { passive: true, capture: true });

  window.addEventListener('pointercancel', lpCancel, true);

  window.addEventListener('pointerup', e => {
    lpCancel();
    const d = down; down = null;
    if (!d || !cfg.tap || !cfg.read || isOpen) return;
    if (host && e.composedPath().includes(host)) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    if (performance.now() - d.t > 350 || Math.hypot(e.clientX - d.x, e.clientY - d.y) > 10) return;
    const t = (e.composedPath && e.composedPath()[0]) || e.target;
    if (document.documentElement.hasAttribute('data-vc-pick') || (t.closest && t.closest('[data-vc]'))) return; // кнопки голосового чата
    if (inEditable(t) || typingNow()) return;       // тап по полю или пока открыта клавиатура — озвучку не трогаем
    if (S.state === 'playing') { stopReading(); return; }   // тап во время озвучки — стоп
    if (S.doc && S.doc.field) return;
    if (!jumpAt(e.clientX, e.clientY) && cfg.link) {          // озвучка не началась: если это ссылка или кнопка, подсказываем про долгое нажатие
      const a = targetFrom(e);
      if (a) hintFor(a);
    }
  }, true);

  // закрываем меню только от прокрутки пальцем, а не от нашей автопрокрутки озвучки
  window.addEventListener('scroll', () => {
    const now = performance.now();
    if (now - S.ownScrollAt < 200 || now - openedAt < 500) return;
    close();
  }, { passive: true, capture: true });

  // voice-chat отдаёт сюда ответ чата: читаем только его, с перемоткой свайпами и кнопками пульта
  window.addEventListener('ua-read', e => {
    const els = e.detail && e.detail.els;
    if (!cfg.read || !els || !('speechSynthesis' in window)) return;
    const old = S.ext && S.state !== 'idle' ? S.ext : [];      // ответ ещё читается: дописываем в конец
    const all = old.concat(Array.from(els)).filter((el, i, a) =>
      el.isConnected && a.indexOf(el) === i && !a.some(o => o !== el && o.contains(el)));
    // читаем только те куски текста, что отобрал voice-chat, а не всё внутри блоков
    const only = e.detail.nodes ? new Set([...(old.length ? S.extOnly || [] : []), ...e.detail.nodes]) : null;
    const doc = buildDoc(all, only), chunks = makeChunks(doc.text);
    if (!chunks.length) return;
    e.preventDefault();                                         // приняли: voice-chat сам не озвучивает
    S.doc = doc; S.chunks = chunks; S.ext = all; S.extOnly = only;
    if (!old.length) { S.noScrollUntil = 0; speakFrom(0); }
  });
  window.addEventListener('ua-read-stop', () => { if (S.state !== 'idle') stopReading(); });

  window.addEventListener('pagehide', () => stopReading());
})();

/* ---------- голосовой чат по кнопке пульта (бывший voice-chat) ---------- */
(() => {
'use strict';
const run = function () {
  if (window.top !== window) return;
  var V = typeof GM_openInTab === 'function' && GM_openInTab.voice;
  if (!V) return; // не универсальный браузер или старая версия модуля

  var state = 'idle'; // dictating | stopping | ready | watching
  var timer = 0, sent = '', baseline, spoken, lastKey = '', changedAt = 0, activeAt = 0, box = null, base = null, sentAt = 0;

  function norm(s) { return String(s || '').replace(/\s+/g, ' ').trim(); }
  function visible(el) { return el.getClientRects().length > 0; }

  // ---------- озвучка ----------
  function say(text, done) {
    var parts = norm(text).match(/[^.!?…]+[.!?…]*\s*/g) || [];
    var chunks = [], cur = '';
    parts.forEach(function (p) {
      while (p.length > 600) { chunks.push(p.slice(0, 600)); p = p.slice(600); }
      if (cur && cur.length + p.length > 600) { chunks.push(cur); cur = ''; }
      cur += p;
    });
    if (cur) chunks.push(cur);
    if (!chunks.length) { if (done) done(); return; }
    chunks.forEach(function (c, i) {
      var u = new SpeechSynthesisUtterance(c);
      u.lang = /[а-яёіїєґ]/i.test(c) ? (/[іїєґ]/i.test(c) ? 'uk-UA' : 'ru-RU') : 'en-US';
      if (done && i === chunks.length - 1) u.onend = done;
      speechSynthesis.speak(u);
    });
  }
  function hush() {
    window.dispatchEvent(new Event('ua-read-stop')); // читалка скрипта menu
    try { speechSynthesis.cancel(); } catch (e) {}
  }

  // ---------- поле ввода ----------
  var KNOWN = '#prompt-textarea, div.ProseMirror[contenteditable="true"], rich-textarea .ql-editor, #ask-input';
  function usable(el) { return visible(el) && !el.disabled && !el.readOnly; }
  function findBox() {
    var k = Array.prototype.filter.call(document.querySelectorAll(KNOWN), usable);
    if (k.length) return k[k.length - 1];
    var all = Array.prototype.filter.call(document.querySelectorAll(
      'textarea, [contenteditable="true"], [contenteditable=""], input[type="text"], input[type="search"], input:not([type])'), usable);
    var big = all.filter(function (e) { return e.tagName !== 'INPUT'; });
    var list = big.length ? big : all;
    return list[list.length - 1] || null;
  }
  function read(el) { return norm('value' in el ? el.value : el.innerText); }
  // заменяет всё содержимое поля: так черновик диктовки обновляется по ходу речи
  function write(el, full) {
    var old = el.getAttribute('inputmode');
    el.setAttribute('inputmode', 'none'); // чтобы не выезжала клавиатура
    el.focus();
    if ('value' in el) {
      var proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, full);
      el.dispatchEvent(new Event('input', { bubbles: true }));
    } else {
      window.getSelection().selectAllChildren(el);
      if (!document.execCommand || !document.execCommand('insertText', false, full)) {
        el.textContent = full;
        el.dispatchEvent(new Event('input', { bubbles: true }));
      }
    }
    el.blur();
    if (old === null) el.removeAttribute('inputmode'); else el.setAttribute('inputmode', old);
  }
  function fill(text) {
    box = box && box.isConnected ? box : findBox();
    if (!box) return false;
    if (base === null) base = read(box); // что было в поле до диктовки
    write(box, base ? base + ' ' + text : text);
    return true;
  }

  // ---------- плашка состояния ----------
  var badgeEl = null, badgeTimer = 0;
  function badge(text, hideAfter) {
    if (!badgeEl || !badgeEl.isConnected) {
      badgeEl = document.createElement('div');
      badgeEl.setAttribute('data-vc', '');
      badgeEl.setAttribute('aria-hidden', 'true'); // чтобы не озвучивалась как ответ
      badgeEl.style.cssText = 'position:fixed;top:8px;left:50%;transform:translateX(-50%);z-index:2147483647;' +
        'background:#000;color:#fff;font:15px sans-serif;padding:6px 12px;border-radius:16px;pointer-events:none;white-space:nowrap';
      (document.body || document.documentElement).appendChild(badgeEl);
    }
    badgeEl.textContent = text;
    badgeEl.onclick = null;
    badgeEl.style.pointerEvents = 'none';
    badgeEl.style.display = '';
    clearTimeout(badgeTimer);
    if (hideAfter) badgeTimer = setTimeout(function () { badgeEl.style.display = 'none'; }, hideAfter);
  }

  // ---------- отправка ----------
  function sendButton(el) {
    var p = el;
    for (var i = 0; i < 7 && p; i++, p = p.parentElement) {
      var list = p.querySelectorAll('button, [role="button"]');
      for (var j = list.length - 1; j >= 0; j--) {
        var b = list[j];
        var label = [b.getAttribute('aria-label'), b.getAttribute('data-testid'), b.title, b.getAttribute('type')].join(' ');
        if (visible(b) && !b.disabled && /send|submit|отправ|надісла/i.test(label)) return b;
      }
    }
    return null;
  }
  function submit(el) {
    var text = read(el);
    ['keydown', 'keypress', 'keyup'].forEach(function (type) {
      el.dispatchEvent(new KeyboardEvent(type, { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true }));
    });
    // на телефоне многие сайты по Enter делают перенос строки: тогда жмём кнопку отправки
    setTimeout(function () {
      if (state !== 'watching' || !el.isConnected || read(el).indexOf(text.slice(0, 40)) < 0) return;
      var b = sendButton(el);
      if (b) b.click(); else say('Не получилось отправить');
    }, 900);
  }

  // ---------- ответы ----------
  var ANSWERS = '[data-message-author-role="assistant"], .font-claude-response, .font-claude-message, ' +
    'model-response message-content, .ds-markdown, [data-content="ai-message"]';
  var SKIP = 'pre, svg, nav, header, footer, aside, button, form, textarea, select, script, style, noscript, ' +
    '[contenteditable="true"], [aria-hidden="true"], [role="button"], [role="navigation"], [role="dialog"]';
  var KNOWN_CHATS = /(^|\.)(claude\.ai|chatgpt\.com|gemini\.google\.com|deepseek\.com|copilot\.microsoft\.com)$/;
  var NOT_ANSWER = '[data-testid="user-message"], [data-message-author-role="user"], [class*="thinking" i], [data-testid*="thinking" i], details';
  var MAIN = '.font-claude-response-body';
  var INLINE = /^(A|SPAN|B|I|EM|STRONG|CODE|SUP|SUB|MARK|U|S|SMALL|BR|FONT)$/;

  function blocks(all) {
    var roots = Array.prototype.slice.call(document.querySelectorAll(ANSWERS));
    // на известных чатах читаем только ответы; всю страницу берём, лишь если разметка сайта не найдена долго
    if (all) roots = [document.body];
    if (!roots.length && (!KNOWN_CHATS.test(location.hostname) || Date.now() - sentAt > 45000)) roots = [document.body];
    var out = [], found = new Map(), done = new Set();
    roots.forEach(function (root) {
      var w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT), n;
      while ((n = w.nextNode())) {
        var own = n.parentElement, el = own;
        if (!own || done.has(n)) continue;
        done.add(n);
        while (el && el !== root && INLINE.test(el.tagName)) el = el.parentElement;
        // проверяем сам кусок текста: кнопка или ссылка-источник бывают внутри абзаца
        if (!el || own.closest(SKIP) || own.closest(NOT_ANSWER) || excluded(own) || !visible(own) || el.getBoundingClientRect().width === 1) continue;
        // у Claude основной текст ответа помечен отдельным классом, остальное служебное
        if (root.querySelector(MAIN) && !el.closest(MAIN + ', li, h1, h2, h3, h4, h5, h6, td, th, blockquote')) continue;
        var b = found.get(el);
        if (!b) { b = { el: el, text: '', nodes: [] }; found.set(el, b); out.push(b); }
        b.text += n.nodeValue;
        b.nodes.push(n);
      }
    });
    out.forEach(function (b) { b.text = norm(b.text); });
    return out.filter(function (b) { return b.text; });
  }

  // только последний ответ: всё, что выше или вне него, не читаем
  function lastAnswer(list) {
    var roots = document.querySelectorAll(ANSWERS), root = roots[roots.length - 1];
    if (!root) return afterQuestion(list);
    while (root.parentElement && root.parentElement.closest(ANSWERS)) root = root.parentElement.closest(ANSWERS);
    return list.filter(function (b) { return root.contains(b.el); });
  }

  // разметка ответов не узнана: читаем только то, что идёт после отправленного вопроса, а не весь чат
  function afterQuestion(list) {
    var head = sent.slice(0, 40), last = null, n;
    if (!head) return list;
    var w = document.createTreeWalker(document.body, NodeFilter.SHOW_ELEMENT);
    while ((n = w.nextNode())) {
      if (n !== box && !(box && box.contains(n)) && !n.closest('[data-vc]') && norm(n.textContent).indexOf(head) >= 0) last = n;
    }
    if (!last) return list;
    return list.filter(function (b) { var p = last.compareDocumentPosition(b.el); return (p & 4) && !(p & 16); });
  }

  function fresh() {
    var res = [];
    lastAnswer(blocks()).forEach(function (b) {
      var t = b.text;
      if (baseline.has(t) || spoken.texts.has(t)) return;
      if ((t.length > 11 && sent.indexOf(t) >= 0) || t === sent ||
          (t.indexOf(sent) >= 0 && t.length < sent.length + 30)) return; // наш же вопрос
      if (/^(thinking|searching|думаю|поиск|размышляю)\s*[.…]*$/i.test(t)) return;
      var was = spoken.els.get(b.el);
      var part = was && t.indexOf(was) === 0 ? t.slice(was.length) : t; // блок дописали: читаем только хвост
      if (norm(part)) res.push({ el: b.el, text: t, part: part, nodes: b.nodes });
    });
    return res;
  }

  function generating() {
    return Array.prototype.some.call(document.querySelectorAll('button[aria-label], button[data-testid]'), function (b) {
      var l = b.getAttribute('aria-label') + ' ' + b.getAttribute('data-testid');
      return /stop.?(generat|respon|stream)|stop-button|остановить (генер|ответ)/i.test(l) && visible(b);
    });
  }

  // нажатие на плашку копирует, откуда взят прочитанный текст: чтобы убрать лишнее
  function offerDebug(list) {
    var lines = list.map(function (b) {
      var path = [], e = b.el;
      for (var i = 0; i < 4 && e && e !== document.body; i++, e = e.parentElement) {
        var id = e.getAttribute('data-testid');
        path.push(e.tagName.toLowerCase() + (id ? '#' + id : '') + '.' + String(e.getAttribute('class') || '').slice(0, 60));
      }
      return '«' + b.part.slice(0, 40) + '» ' + path.join(' < ');
    });
    badge('📋 Читаю. Лишнее? Коснитесь', 12000);
    badgeEl.style.pointerEvents = 'auto';
    badgeEl.onclick = function () {
      GM_setClipboard('Отладка озвучки ' + location.hostname + '\n' + lines.join('\n'));
      badge('Скопировано', 2000);
    };
  }

  function watch() {
    clearInterval(timer);
    lastKey = ''; changedAt = activeAt = Date.now();
    timer = setInterval(function () {
      var list = fresh(), now = Date.now();
      var key = list.map(function (b) { return b.text; }).join('\n');
      if (key !== lastKey) { lastKey = key; changedAt = activeAt = now; return; }
      if (key && now - changedAt > 2500 && (!generating() || now - changedAt > 20000)) {
        list.forEach(function (b) { spoken.texts.add(b.text); spoken.els.set(b.el, b.text); });
        lastKey = ''; activeAt = now;
        offerDebug(list);
        // если установлен menu, читает он (свайпы и перемотка); иначе озвучиваем сами
        readList(list);
        showPanel();
      }
      if (now - activeAt > 600000) clearInterval(timer); // 10 минут тишины
    }, 700);
  }

  function readList(list) {
    var ev = new CustomEvent('ua-read', { cancelable: true, detail: {
      els: list.map(function (b) { return b.el; }),
      nodes: [].concat.apply([], list.map(function (b) { return b.nodes; }))
    } });
    if (window.dispatchEvent(ev)) say(list.map(function (b) { var t = b.part || b.text; return /[.!?…:;]$/.test(t) ? t : t + '.'; }).join(' '));
  }

  // ---------- выбор места и исключения ----------
  var KEY = 'skip:' + location.hostname, panel = null, mode = '', picked = null;
  function rules() { try { return JSON.parse(GM_getValue(KEY, '[]')) || []; } catch (e) { return []; } }
  var skipRules = rules();
  function saveRules(r) { skipRules = r; try { GM_setValue(KEY, JSON.stringify(r)); } catch (e) {} }
  function excluded(el) {
    return skipRules.some(function (sel) { try { return !!el.closest(sel); } catch (e) { return false; } });
  }
  function selectorOf(el) {
    var tag = el.tagName.toLowerCase(), id = el.getAttribute('data-testid');
    if (id) return tag + '[data-testid="' + CSS.escape(id) + '"]';
    var cls = Array.prototype.slice.call(el.classList, 0, 8).map(function (c) { return '.' + CSS.escape(c); }).join('');
    if (cls) return tag + cls;
    return el.parentElement && el.parentElement !== document.body ? selectorOf(el.parentElement) + ' > ' + tag : tag;
  }

  function pick(on) { document.documentElement.toggleAttribute('data-vc-pick', on); }

  function mark(el) {
    if (picked) picked.style.outline = '';
    picked = el;
    if (el) el.style.outline = '3px solid #f60';
  }

  function buttons(list) {
    if (!panel || !panel.isConnected) {
      panel = document.createElement('div');
      panel.setAttribute('data-vc', '');
      panel.setAttribute('aria-hidden', 'true'); // не озвучивается как ответ
      panel.style.cssText = 'position:fixed;right:0;bottom:120px;z-index:2147483647;display:flex;flex-direction:row-reverse;gap:1vmin';
      document.body.appendChild(panel);
    }
    panel.textContent = '';
    list.forEach(function (d) {
      var b = document.createElement('button');
      b.type = 'button';
      b.textContent = d[0];
      b.setAttribute('aria-label', d[2] || d[0]);
      b.style.cssText = 'width:9vmin;height:9vmin;min-width:0;padding:0;background:#000;color:#fff;opacity:.6;border:1px solid #fff;border-radius:50%;font:4.5vmin/1 sans-serif';
      b.onclick = d[1];
      panel.appendChild(b);
    });
  }
  // свёрнута в один маленький кружок у края; по нажатию раскрывается в ряд значков
  function showPanel(open) {
    mode = '';
    pick(false);
    mark(null);
    if (open !== true) { buttons([['☰', function () { showPanel(true); }, 'Кнопки чтения']]); return; }
    var list = [['✕', function () { showPanel(); }, 'Свернуть'],
      ['▶', function () { mode = 'from'; pick(true); badge('Коснитесь места, с которого читать'); cancel(); }, 'Читать отсюда'],
      ['🚫', function () { mode = 'skip'; pick(true); badge('Коснитесь лишнего блока'); cancel(); }, 'Исключить блок']];
    if (skipRules.length) list.push(['↺', function () {
      saveRules(skipRules.slice(0, -1));
      badge('Последнее исключение отменено', 3000);
      showPanel();
    }, 'Вернуть блок']);
    buttons(list);
  }
  function cancel() { buttons([['✕', function () { badge('Отменено', 1500); showPanel(); }, 'Отмена']]); }

  function readFrom(target) {
    var list = lastAnswer(blocks());
    var i = 0;
    while (i < list.length && !(list[i].el.contains(target) || target.contains(list[i].el))) i++;
    if (i === list.length) { badge('Здесь нет текста последнего ответа', 3000); return; }
    hush();
    showPanel();
    badge('▶ Читаю отсюда', 2000);
    readList(list.slice(i));
  }

  function confirmSkip(el) {
    mark(el);
    badge('Исключить выделенное?');
    var list = [['✓', function () {
      var sel = selectorOf(picked);
      mark(null);
      // такое правило не должно съедать сам ответ
      var main = document.querySelector(MAIN);
      if (main && main.closest(sel)) { badge('Это сам ответ, не исключаю', 3000); showPanel(); return; }
      hush();
      saveRules(skipRules.concat(sel));
      badge('Исключено, запомнил для этого сайта', 3000);
      showPanel();
    }, 'Да, исключить']];
    var up = el.parentElement;
    if (up && up !== document.body && !up.matches(ANSWERS)) list.push(['⬆', function () { confirmSkip(up); }, 'Шире']);
    list.push(['✕', function () { badge('Отменено', 1500); showPanel(); }, 'Отмена']);
    buttons(list);
  }

  window.addEventListener('click', function (e) {
    if (!mode || (panel && panel.contains(e.target))) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    var m = mode;
    mode = '';
    pick(false);
    if (m === 'from') readFrom(e.target); else confirmSkip(e.target);
  }, true);

  // ---------- кнопка ----------
  function dictate() {
    hush();
    clearInterval(timer);
    state = 'dictating';
    base = null;
    badge('🎙 Включаю микрофон…');
    V.start();
  }

  function onText(text) {
    if (state !== 'dictating' && state !== 'stopping') return;
    var stopped = state === 'stopping';
    box = box && box.isConnected ? box : findBox();
    if (!norm(text) && !(box && read(box))) {
      state = 'idle';
      V.stage(3);
      badge('Ничего не расслышал', 4000);
      say('Ничего не расслышал. Нажмите ещё раз');
      return;
    }
    if (!box) { state = 'idle'; V.stage(3); say('Поле ввода не найдено'); return; }
    if (norm(text)) fill(norm(text));
    badge('Нажмите ещё раз, чтобы отправить', 5000);
    state = 'ready';
    V.stage(3);
  }

  function press() {
    if (state === 'dictating') { state = 'stopping'; badge('Распознаю…'); V.stop(); return; }
    if (state === 'idle' || state === 'watching') {
      var a = document.activeElement; // набрано с клавиатуры: отправляем, а не диктуем
      box = a && (a.isContentEditable || a.tagName === 'TEXTAREA') && usable(a) && read(a) ? a : findBox();
      if (!box || !read(box)) { box = null; dictate(); return; }
      hush(); // сначала читаем набранное, отправит следующее нажатие
      clearInterval(timer);
      state = 'ready';
      V.stage(3);
      badge('Нажмите ещё раз, чтобы отправить', 5000);
      var ev = new CustomEvent('ua-read', { cancelable: true, detail: { els: [box] } });
      if (window.dispatchEvent(ev)) say(read(box)); // menu не взял (или это textarea): читаем сами
      return;
    }
    if (state !== 'ready') return;
    hush();
    box = box && box.isConnected ? box : findBox();
    if (!box || !read(box)) { state = 'idle'; V.stage(3); say('Поле ввода пустое'); return; }
    sent = read(box);
    sentAt = Date.now();
    // помним весь текст страницы: если разметка ответов не узнана, старая переписка не считается новой
    baseline = new Set(blocks(true).concat(blocks()).map(function (b) { return b.text; }));
    spoken = { texts: new Set(), els: new WeakMap() };
    state = 'watching';
    V.stage(3);
    badge('Отправлено, жду ответ', 4000);
    submit(box);
    watch();
  }

  window.addEventListener('ua-voice', function (e) {
    var d = e.detail || {};
    if (d.type === 'press') press();
    else if (d.type === 'text') onText(d.text);
    else if (d.type === 'ready') { if (state === 'dictating') badge('🎙 Говорите'); }
    else if (d.type === 'partial') { if (state === 'dictating' || state === 'stopping') fill(norm(d.text)); }
    else if (d.type === 'error') { state = 'idle'; V.stage(3); badge('Диктовка не работает: ' + d.text); say('Диктовка не работает'); }
    else if (d.type === 'abort') { state = 'idle'; clearInterval(timer); hush(); }
  });

  // страница открыта кнопкой: ждём поле ввода и начинаем диктовку
  if (V.armed()) {
    var tries = 0;
    badge('voice-chat: ищу поле ввода…');
    var wait = setInterval(function () {
      if (!V.armed()) { clearInterval(wait); return; }
      box = findBox();
      if (box && (document.readyState === 'complete' || tries > 10)) { clearInterval(wait); dictate(); }
      else if (++tries > 60) { clearInterval(wait); V.stage(0); badge('Поле ввода не найдено', 8000); say('Поле ввода не найдено'); }
    }, 500);
  }
};
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', run);
else run();
})();
