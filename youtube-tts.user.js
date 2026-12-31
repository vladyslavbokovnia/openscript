// ==UserScript==
// @name 📢 YouTube TTS
// @namespace http://tampermonkey.net/
// @version 12.11
// @description Листает ленту YouTube по роликам, озвучивает название и дату; переводит названия на русский; управление с геймпада и медиакнопок
// @author Vlad
// @match https://m.youtube.com/*
// @match https://www.youtube.com/*
// @grant GM_setValue
// @grant GM_getValue
// @grant GM_registerMenuCommand
// @grant GM_unregisterMenuCommand
// @grant GM_setClipboard
// @grant GM_openInTab
// @grant GM_xmlhttpRequest
// @connect translate.googleapis.com
// @updateURL https://raw.githubusercontent.com/vladyslavbokovnia/openscript/main/youtube-tts.user.js
// @downloadURL https://raw.githubusercontent.com/vladyslavbokovnia/openscript/main/youtube-tts.user.js
// @run-at document-idle
// ==/UserScript==

(function () {
  'use strict';

  // ── Настройки ──────────────────────────────────────────────────────────────
  const DEFAULTS = {
    lang: 'ru-RU',
    rate: 1.05,
    afterDelay: 700,
    tiltEnabled: false,
    tiltThreshold: 40,
    tiltCooldown: 1500,
    shareOnTap: true,
    shareMenu: true,   // false → только первое меню, без системного «Поделиться» и без таймера 1,5 с
    flipBottom: false,
    flipPose: 0,        // положение для прокрутки в конец: 0 вверх ногами, 1 боком (левый край вниз), 2 боком (правый край вниз), 3 экраном вниз
    flipHaptics: true,  // вибро-сигналы при прокрутке в конец (подгрузка, конец Wi-Fi, конец ленты)
    flipWifiStop: true, // не грузить ленту, когда Wi-Fi пропал (и не начинать без Wi-Fi)
    hideBar: true,
    translate: true,   // переводить нерусские названия на русский сразу после загрузки
    media: true,       // медиакоманды (гарнитура, экран блокировки, медиаклавиши)
    gamepad: true,     // управление озвучкой с геймпада
    watchBtn: true,    // кнопка меню (скачать / поделиться) на открытом ролике и в Shorts
  };

  function loadCFG() {
    // v10.7: жесты наклона по умолчанию выключены (разовый сброс старого значения)
    try { if (GM_getValue('cfgVer', 0) < 2) { GM_setValue('tiltEnabled', false); GM_setValue('cfgVer', 2); } } catch {}
    const cfg = {};
    for (const [k, v] of Object.entries(DEFAULTS)) {
      try { cfg[k] = GM_getValue(k, v); } catch { cfg[k] = v; }
    }
    return cfg;
  }
  function saveCFG(cfg) {
    for (const [k, v] of Object.entries(cfg)) { try { GM_setValue(k, v); } catch {} }
  }
  let CFG = loadCFG();

  const VERSION = '12.11';

  // ── TTS ───────────────────────────────────────────────────────────────────
  const synth = window.speechSynthesis;

  let wd1 = null, wd2 = null, dbg = '';
  function clearWD() { clearTimeout(wd1); clearTimeout(wd2); wd1 = wd2 = null; }

  let speakSerial = 0;
  function speak(text, onDone) {
    clearWD();
    const run = ++speakSerial;
    synth.cancel();
    let cur = null, fin = false, started = false;
    const live = () => run === speakSerial;
    const done = () => { if (!live() || fin) return; fin = true; clearWD(); onDone && onDone(); };
    const mk = () => {
      const u = new SpeechSynthesisUtterance(text);
      u.lang = CFG.lang; u.rate = CFG.rate; u.pitch = 1.0; u.volume = 1.0;
      u.onstart = () => { if (live() && cur === u) started = true; };
      u.onend = u.onerror = () => { if (live() && cur === u) done(); };
      return u;
    };
    // Android TTS может ещё произносить предыдущую фразу после cancel().
    // Даём движку завершить остановку и не ставим новую фразу в очередь сразу.
    wd1 = setTimeout(() => {
      if (!live() || fin) return;
      cur = mk(); synth.speak(cur);
      // Страховка от зависания старта: повторяем только если текущий запуск ещё жив.
      wd1 = setTimeout(() => {
        if (live() && !fin && !started) { synth.cancel(); cur = mk(); synth.speak(cur); }
      }, 2500);
    }, 300);
    wd2 = setTimeout(() => { if (live() && !fin) { dbg = 'таймаут озвучки'; synth.cancel(); done(); } }, 5300 + text.length * 120 / CFG.rate);
  }

  // ── Состояние ─────────────────────────────────────────────────────────────
  let enabled = false, paused = false, cardIndex = 0, autoTimer = null, speakGen = 0;
  let tiltCooling = false, tiltBaseline = null;
  // Отслеживаем последний озвученный элемент по DOM-ссылке, а не индексу
  let lastSpokenEl = null;
  let lastSpokenVideoId = null;

  // ── Карточки ──────────────────────────────────────────────────────────────
  const CARD_SELECTORS = [
    'ytm-video-with-context-renderer',
    'ytm-compact-video-renderer',
    'ytm-media-lockup-view-model',
    'ytm-shorts-lockup-view-model',
    'ytm-shorts-lockup-view-model-v2',
    'shorts-lockup-view-model',
    'ytm-rich-item-renderer',
    'ytm-reel-item-renderer',
    'ytd-reel-item-renderer',
    'ytd-rich-item-renderer',
    'ytd-video-renderer',
    'ytd-compact-video-renderer',
    'yt-lockup-view-model',
  ];
  const CARD_SEL = CARD_SELECTORS.join(',');

  // Все типы карточек одним списком в порядке на странице (раньше брался только первый
  // найденный тип, поэтому Shorts в смешанной ленте пропускались). Вложенные дубли убираем.
  function findCards() {
    const all = [...document.querySelectorAll(CARD_SEL)];
    if (!all.length) {
      return [...document.querySelectorAll('*')].filter(el => {
        const tag = el.tagName.toLowerCase();
        return (tag.startsWith('ytm-') || tag.startsWith('ytd-'))
          && el.querySelector('a[href*="/watch"], a[href*="/shorts/"]');
      });
    }
    const set = new Set(all);
    return all.filter(el => {
      for (let p = el.parentElement; p; p = p.parentElement) if (set.has(p)) return false;
      return true;
    });
  }

  // Устойчивая идентификация карточки: DOM-узлы и индексы YouTube могут меняться
  // при ленивой загрузке и перестройке ленты, ID видео остаётся тем же.
  function cardVideoId(card) {
    const info = card && getVideoInfo(card);
    return info && info.id ? info.id : null;
  }
  function findCardByVideoId(id) {
    if (!id) return null;
    return findCards().find(el => cardVideoId(el) === id) || null;
  }

  function waitForCards(cb) {
    if (findCards().length > 0) { cb(); return; }
    const obs = new MutationObserver(() => {
      if (findCards().length > 0) { obs.disconnect(); cb(); }
    });
    obs.observe(document.body, { childList: true, subtree: true });
    setTimeout(() => { obs.disconnect(); cb(); }, 8000);
  }

  // Ждём пока карточек станет больше чем currentCount (лента дозагрузилась).
  // Прокручиваем страницу вниз сами — это триггер ленивой загрузки YouTube.
  function waitForMoreCards(currentCount, myGen, cb) {
    const POLL_INTERVAL = 900;
    const MAX_WAIT = 25000;
    let elapsed = 0;

    // Скролл вниз — инициируем подгрузку
    window.scrollBy({ top: window.innerHeight * 0.7, behavior: 'smooth' });

    function check() {
      if (!enabled || speakGen !== myGen) return;
      const now = findCards().length;
      if (now > currentCount) { cb(); return; }
      elapsed += POLL_INTERVAL;
      if (elapsed >= MAX_WAIT) {
        showToast('⚠️ Лента не загрузилась. Прокрутите вниз вручную.');
        updatePlayBtn('pause');
        return;
      }
      // Каждые ~5 сек подталкиваем скролл ещё раз
      if (elapsed % 4500 < POLL_INTERVAL) {
        window.scrollBy({ top: window.innerHeight * 0.5, behavior: 'smooth' });
      }
      autoTimer = setTimeout(check, POLL_INTERVAL);
    }
    autoTimer = setTimeout(check, POLL_INTERVAL);
  }

  // ── Перевод названий на русский ───────────────────────────────────────────
  // Работает сразу после загрузки ленты, независимо от того, включена ли озвучка.
  // Переводятся карточки около экрана; результат кэшируется (в том числе между сессиями).
  const trCache = new Map();               // оригинал -> перевод (или оригинал, если уже русский)
  try { const o = JSON.parse(GM_getValue('trCache', '{}')); for (const k in o) trCache.set(k, o[k]); } catch {}
  const trPending = new Map();             // оригинал -> Promise
  const trFailed = new Map();              // оригинал -> время неудачи (повтор через 30 с)
  const trApplied = new WeakMap();         // элемент названия -> { orig, tr }
  let trSaveT = null, trActive = 0;
  const trQ = [];

  function trSave() {
    clearTimeout(trSaveT);
    trSaveT = setTimeout(() => {
      try { GM_setValue('trCache', JSON.stringify(Object.fromEntries([...trCache.entries()].slice(-600)))); } catch {}
    }, 2000);
  }
  function needsTr(s) {
    s = (s || '').trim();
    const letters = s.match(/\p{L}/gu) || [];
    if (letters.length < 2) return false;
    if (/[іїєґІЇЄҐ]/.test(s)) return true;                       // украинский — тоже переводим
    const cyr = (s.match(/[Ѐ-ӿ]/g) || []).length;
    return cyr / letters.length < 0.5;
  }
  function gmGet(url) {
    return new Promise((res, rej) => {
      if (typeof GM_xmlhttpRequest === 'function') {
        GM_xmlhttpRequest({ method: 'GET', url, timeout: 15000,
          onload: r => (r.status >= 200 && r.status < 300) ? res(r.responseText) : rej(new Error('HTTP ' + r.status)),
          onerror: () => rej(new Error('net')), ontimeout: () => rej(new Error('timeout')) });
      } else {
        fetch(url).then(r => r.ok ? r.text() : Promise.reject(new Error('HTTP ' + r.status))).then(res, rej);
      }
    });
  }
  async function gtTranslate(q) {
    const txt = await gmGet('https://translate.googleapis.com/translate_a/single?client=gtx&dt=t&sl=auto&tl=ru&q=' + encodeURIComponent(q));
    const d = JSON.parse(txt);
    return { out: d[0].map(x => x[0] || '').join(''), lang: d[2] || '' };
  }
  function trPump() {
    while (trActive < 3 && trQ.length) {
      const job = trQ.shift(); trActive++;
      job().finally(() => { trActive--; trPump(); });
    }
  }
  function trEnqueue(fn, urgent) {
    return new Promise(res => {
      const job = () => fn().then(res);
      if (urgent) trQ.unshift(job); else trQ.push(job);
      trPump();
    });
  }
  function translateTitle(orig, urgent) {
    if (trCache.has(orig)) return Promise.resolve(trCache.get(orig));
    if (trPending.has(orig)) return trPending.get(orig);
    const t = trFailed.get(orig);
    if (t && Date.now() - t < 30000) return Promise.resolve(orig);
    const p = trEnqueue(async () => {
      try {
        const { out, lang } = await gtTranslate(orig);
        const res = (lang === 'ru' || !out.trim()) ? orig : out.trim();
        trCache.set(orig, res); trSave();
        return res;
      } catch { trFailed.set(orig, Date.now()); return orig; }
    }, urgent).finally(() => trPending.delete(orig));
    trPending.set(orig, p);
    return p;
  }
  function titleEl(card) {
    for (const sel of TITLE_SELECTORS) {
      const el = card.querySelector(sel);
      if (el) { const t = el.textContent?.trim(); if (t && t.length > 1) return el; }
    }
    return null;
  }
  // Меняем только текст внутри существующего узла — разметку YouTube не ломаем
  function setElText(el, text) {
    const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    let first = null, n;
    while ((n = w.nextNode())) {
      if (!first) { if (!n.nodeValue.trim()) continue; first = n; n.nodeValue = text; }
      else n.nodeValue = '';
    }
    if (!first) el.textContent = text;
  }
  function trCard(card, urgent) {
    if (!CFG.translate) return Promise.resolve();
    const el = titleEl(card);
    if (!el) return Promise.resolve();
    const cur = el.textContent.trim();
    const ap = trApplied.get(el);
    if ((ap && ap.tr === cur) || !needsTr(cur)) return Promise.resolve();
    return translateTitle(cur, urgent).then(res => {
      if (res && res !== cur && el.textContent.trim() === cur) {
        setElText(el, res); trApplied.set(el, { orig: cur, tr: res });
      }
    });
  }
  let scanT = null;
  function scanTitles() {
    if (!CFG.translate) return;
    const H = window.innerHeight; let n = 0;
    for (const card of document.querySelectorAll(CARD_SEL)) {
      const r = card.getBoundingClientRect();
      if (r.bottom < -H * 1.5 || r.top > H * 2.5) continue;
      trCard(card, false);
      if (++n > 40) break;
    }
  }
  function scheduleScan() {
    if (scanT) return;
    scanT = setTimeout(() => { scanT = null; scanTitles(); }, 500);
  }

  // ── Заголовок / дата ──────────────────────────────────────────────────────
  const TITLE_SELECTORS = [
    '.shortsLockupViewModelHostMetadataTitle',
    '.shortsLockupViewModelHostOutsideMetadataTitle',
    '#video-title',
    '.compact-media-item-headline',
    'h3', 'h4',
    '[class*="video-title"]',
    '.media-item-headline',
    'yt-formatted-string',
    'span[class*="title"]',
    '.ytm-media-lockup-view-model-wiz__text-container span',
  ];
  const DATE_PAT = /назад|час|день|дней|дня|мес|год|лет|мин|сек|нед|week|month|year|hour|day|ago|вчера|сегодня|yesterday|today/i;

  function clean(s) {
    s = (s || '').replace(/[\u{1F000}-\u{1FFFF}\u{2600}-\u{27BF}\uFE0F\u200D]/gu, '').replace(/\s+/g, ' ').trim();
    return /[\p{L}\p{N}]/u.test(s) ? s.slice(0, 220) : '';
  }

  function extractInfo(card) {
    let title = '';
    for (const sel of TITLE_SELECTORS) {
      const el = card.querySelector(sel);
      if (el) { const t = el.textContent?.trim(); if (t && t.length > 1) { title = t; break; } }
    }
    if (!title) {
      for (const el of card.querySelectorAll('span,a,p')) {
        const t = el.textContent?.trim();
        if (t && t.length > 10 && t.length < 200 && !DATE_PAT.test(t)) { title = t; break; }
      }
    }
    if (!title) {
      const al = card.querySelector('a[aria-label]')?.getAttribute('aria-label') || '';
      title = al.replace(/,\s*[\d.,\s]+\S*\s*(views|просмотр\S*|тыс\S*|млн\S*).*$/i, '').trim();
    }
    let rawDate = '';
    for (const el of card.querySelectorAll('span,p,div')) {
      const t = el.textContent?.trim() || '';
      if (DATE_PAT.test(t) && t.length < 40) { rawDate = t; break; }
    }
    const date = rawDate.replace(/\s+назад\s*$/i, '').replace(/\s+ago\s*$/i, '').trim();
    return { title, date };
  }

  // Карточка — не видео? (баннер, полка, опрос, реклама...)
  function isSkippable(card) {
    if (!card.querySelector('a[href*="/watch"], a[href*="/shorts/"]')) { dbg = 'нет ссылки на видео'; return true; }
    if (!card.getClientRects().length) return true;
    if (card.querySelector('ytm-promoted-sparkles-web-renderer,ytm-promoted-video-renderer,ytm-ad-slot-renderer,ytd-ad-slot-renderer,ad-slot-renderer,[class*="ad-badge"],[class*="promoted"]')) { dbg = 'реклама'; return true; }
    const tag = card.tagName.toLowerCase();
    const skipTags = ['ytm-statement-banner-renderer','ytm-survey-renderer',
      'ytm-recognition-shelf-renderer','ytm-horizontal-card-list-renderer',
      'ytm-shelf-renderer','ytm-promoted-sparkles-web-renderer',
      'ytm-promoted-video-renderer','ytd-statement-banner-renderer',
      'ytd-survey-renderer','ytd-shelf-renderer','ytd-horizontal-card-list-renderer'];
    return skipTags.includes(tag);
  }

  function findCenterIndex() {
    const cards = findCards(), mid = window.innerHeight / 2;
    let best = 0, bestDist = Infinity;
    cards.forEach((card, i) => {
      const r = card.getBoundingClientRect();
      const d = Math.hypot(r.top + r.height / 2 - mid, r.left + r.width / 2 - window.innerWidth / 2);
      if (d < bestDist) { bestDist = d; best = i; }
    });
    return best;
  }

  // Вычисляем следующий индекс по актуальному положению текущего видео.
  // YouTube может вставлять/удалять карточки во время озвучки, поэтому старый cardIndex
  // после завершения фразы уже не обязательно указывает на то же видео.
  function nextIndexAfter(videoId, fallbackIndex) {
    if (videoId) {
      const cards = findCards();
      const current = cards.findIndex(el => cardVideoId(el) === videoId);
      if (current >= 0) return current + 1;
    }
    return Math.max(0, fallbackIndex + 1);
  }

  // ── Навигация ──────────────────────────────────────────────────────────────
  function goTo(index) {
    if (!enabled) return;
    paused = false;
    clearTimeout(autoTimer); autoTimer = null; clearWD();
    const myGen = ++speakGen;
    synth.cancel();

    const cards = findCards();

    // Дошли до конца — ждём молча новых карточек
    if (cards.length > 0 && index >= cards.length) {
      updatePlayBtn('pause');
      showToast('⏳ Ждём загрузки ленты…', 2500);
      waitForMoreCards(cards.length, myGen, () => {
        if (speakGen !== myGen || !enabled) return;
        goTo(index);
      });
      return;
    }

    // Карточки вообще не найдены
    if (!cards.length) {
      showToast('⚠️ Карточки ещё не загружены...');
      autoTimer = setTimeout(() => { autoTimer = null; goTo(index); }, 1500);
      return;
    }

    index = Math.max(0, Math.min(index, cards.length - 1));
    cardIndex = index;
    const card = cards[cardIndex];
    const videoId = cardVideoId(card);

    // Пропустить не-видео элемент
    if (isSkippable(card)) {
      autoTimer = setTimeout(() => { autoTimer = null; goTo(cardIndex + 1); }, 150);
      return;
    }

    // Защита от повтора: сравниваем по DOM-ссылке, а не индексу.
    // Это работает корректно даже при перестройке DOM YouTube-ом.
    if ((videoId && videoId === lastSpokenVideoId) || (!videoId && card === lastSpokenEl)) {
      // Элемент тот же — значит мы застряли. Переходим вперёд.
      autoTimer = setTimeout(() => { autoTimer = null; goTo(nextIndexAfter(videoId, cardIndex)); }, CFG.afterDelay);
      return;
    }
    lastSpokenEl = card;
    lastSpokenVideoId = videoId;

    card.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });

    const speakCard = () => {
      if (!enabled || speakGen !== myGen) return;
      // После ожидания перевода YouTube мог заменить DOM-карточку.
      // Повторно разрешаем её по ID; старую ссылку используем только как безопасный fallback.
      const currentCard = videoId ? findCardByVideoId(videoId) : (card.isConnected ? card : null);
      if (!currentCard) {
        autoTimer = setTimeout(() => { autoTimer = null; goTo(cardIndex); }, 250);
        return;
      }
      let { title, date } = extractInfo(currentCard);
      title = clean(title); date = clean(date);
      dbg = currentCard.tagName.toLowerCase() + ': ' + (title || 'без заголовка').slice(0, 40);
      if (!title) {
        // Заголовок не найден — пропускаем молча
        autoTimer = setTimeout(() => { autoTimer = null; goTo(nextIndexAfter(videoId, cardIndex)); }, 200);
        return;
      }

      updatePlayBtn('speaking');
      mediaMeta(title);
      const phrase = date ? `${title}. ${date}` : title;

      setTimeout(() => {
        if (!enabled || speakGen !== myGen) return;
        speak(phrase, () => {
          if (speakGen !== myGen || !enabled) return;
          updatePlayBtn('pause');
          autoTimer = setTimeout(() => { autoTimer = null; goTo(nextIndexAfter(videoId, cardIndex)); }, CFG.afterDelay);
        });
      }, 80);
    };

    // Название ещё не переведено — ждём перевод (не дольше 2,5 с), чтобы озвучить уже по-русски
    if (CFG.translate && needsTr(extractInfo(card).title)) {
      Promise.race([trCard(card, true), new Promise(r => setTimeout(r, 2500))]).then(speakCard);
    } else {
      speakCard();
    }
  }

  // ── Пауза / продолжить (без полного выключения озвучки) ────────────────────
  function pauseTTS() {
    if (!enabled || paused) return;
    paused = true; speakGen++;
    clearTimeout(autoTimer); autoTimer = null; clearWD(); synth.cancel();
    updatePlayBtn('paused'); mediaState('paused');
  }
  function resumeTTS() {
    if (!enabled || !paused) return;
    paused = false; lastSpokenEl = null; lastSpokenVideoId = null;
    mediaState('playing');
    goTo(findCenterIndex());
  }
  function playPause() {
    if (!enabled) toggle();
    else if (paused) resumeTTS();
    else pauseTTS();
  }
  function stepCard(d) { if (enabled) goTo(findCenterIndex() + d); }
  function repeatCard() { if (enabled) { lastSpokenEl = null; lastSpokenVideoId = null; goTo(findCenterIndex()); } }
  function changeRate(d) {
    CFG.rate = Math.max(0.5, Math.min(2.0, Math.round((CFG.rate + d) * 100) / 100));
    saveCFG(CFG); showToast(`🔊 Скорость: ${CFG.rate.toFixed(2)}×`, 1200);
  }

  // ── Медиакоманды (гарнитура, экран блокировки, медиаклавиши) ───────────────
  // Чтобы система слала кнопки странице, нужна «играющая» медиасессия: держим тихий
  // аудиоэлемент, пока озвучка включена. Обработчики снимаются при выключении,
  // чтобы не мешать обычному воспроизведению YouTube.
  let mediaAudio = null;
  function silentWavUrl(asData) {
    const n = 8000, buf = new Uint8Array(44 + n), dv = new DataView(buf.buffer);
    const w = (o, s) => { for (let i = 0; i < s.length; i++) buf[o + i] = s.charCodeAt(i); };
    w(0, 'RIFF'); dv.setUint32(4, 36 + n, true); w(8, 'WAVE'); w(12, 'fmt ');
    dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, 1, true);
    dv.setUint32(24, 8000, true); dv.setUint32(28, 8000, true); dv.setUint16(32, 1, true); dv.setUint16(34, 8, true);
    w(36, 'data'); dv.setUint32(40, n, true); buf.fill(128, 44);
    if (asData) { let s = ''; for (let i = 0; i < buf.length; i++) s += String.fromCharCode(buf[i]); return 'data:audio/wav;base64,' + btoa(s); }
    return URL.createObjectURL(new Blob([buf], { type: 'audio/wav' }));
  }
  function mediaStart() {
    if (!CFG.media || !('mediaSession' in navigator)) return;
    try {
      if (!mediaAudio) {
        mediaAudio = new Audio();
        mediaAudio.loop = true; mediaAudio.volume = 0.02;
        mediaAudio.addEventListener('error', () => { if (!mediaAudio._d) { mediaAudio._d = 1; mediaAudio.src = silentWavUrl(true); mediaAudio.play().catch(() => {}); } });
        mediaAudio.src = silentWavUrl(false);
      }
      mediaAudio.play().catch(() => {});
      const ms = navigator.mediaSession;
      ms.metadata = new MediaMetadata({ title: 'YouTube TTS', artist: 'Озвучка ленты' });
      ms.playbackState = 'playing';
      const set = (a, f) => { try { ms.setActionHandler(a, f); } catch {} };
      set('play', resumeTTS);
      set('pause', pauseTTS);
      set('stop', () => { if (enabled) toggle(); });
      set('nexttrack', () => stepCard(1));
      set('previoustrack', () => stepCard(-1));
      set('seekforward', () => stepCard(1));
      set('seekbackward', () => stepCard(-1));
    } catch {}
  }
  function mediaStop() {
    try {
      if (mediaAudio) mediaAudio.pause();
      if (!('mediaSession' in navigator)) return;
      const ms = navigator.mediaSession;
      ['play', 'pause', 'stop', 'nexttrack', 'previoustrack', 'seekforward', 'seekbackward']
        .forEach(a => { try { ms.setActionHandler(a, null); } catch {} });
      ms.playbackState = 'none'; ms.metadata = null;
    } catch {}
  }
  function mediaMeta(title) {
    if (!CFG.media || !('mediaSession' in navigator) || !enabled) return;
    try {
      navigator.mediaSession.metadata = new MediaMetadata({ title, artist: 'YouTube TTS' });
      navigator.mediaSession.playbackState = 'playing';
    } catch {}
  }
  function mediaState(st) {
    if (!CFG.media || !('mediaSession' in navigator)) return;
    try {
      navigator.mediaSession.playbackState = st;
      if (mediaAudio) { if (st === 'playing') mediaAudio.play().catch(() => {}); else mediaAudio.pause(); }
    } catch {}
  }
  // Медиаклавиши Bluetooth-клавиатур/пультов, когда страница в фокусе
  window.addEventListener('keydown', e => {
    if (!CFG.media) return;
    const k = e.key;
    if (k === 'MediaPlayPause') playPause();
    else if (k === 'MediaPlay') { if (!enabled) toggle(); else resumeTTS(); }
    else if (k === 'MediaPause') pauseTTS();
    else if (k === 'MediaTrackNext') stepCard(1);
    else if (k === 'MediaTrackPrevious') stepCard(-1);
    else if (k === 'MediaStop') { if (enabled) toggle(); }
    else return;
    e.preventDefault();
  }, true);

  // ── Геймпад ────────────────────────────────────────────────────────────────
  // A — пауза/продолжить (если выключено — включить) · B — стоп · X — повторить
  // LB/RB и ↑/↓ — предыдущее/следующее · ←/→ — скорость речи −/+
  // Работает независимо от наклонов; удержание LB/RB/↑/↓ повторяет шаг.
  const GP_REPEAT = new Set([4, 5, 12, 13]);
  let gpTimer = null; const gpState = {};
  function gpAct(i) {
    switch (i) {
      case 0: playPause(); break;
      case 1: if (enabled) toggle(); break;
      case 2: repeatCard(); break;
      case 4: case 12: stepCard(-1); break;
      case 5: case 13: stepCard(1); break;
      case 14: changeRate(-0.1); break;
      case 15: changeRate(0.1); break;
    }
  }
  function gpPoll() {
    if (!CFG.gamepad || !navigator.getGamepads) return;
    const now = Date.now();
    for (const gp of navigator.getGamepads()) {
      if (!gp || !gp.connected) continue;
      const st = gpState[gp.index] || (gpState[gp.index] = {});
      gp.buttons.forEach((b, i) => {
        const down = b.pressed || b.value > 0.6, s = st[i];
        if (down) {
          if (!s) { st[i] = { t: now, last: now }; gpAct(i); }
          else if (GP_REPEAT.has(i) && now - s.t > 450 && now - s.last > 220) { s.last = now; gpAct(i); }
        } else if (s) st[i] = null;
      });
    }
  }
  function gpAny() { return !!navigator.getGamepads && [...navigator.getGamepads()].some(g => g && g.connected); }
  function gpStart() { if (!gpTimer) gpTimer = setInterval(gpPoll, 70); }
  window.addEventListener('gamepadconnected', () => { gpStart(); if (CFG.gamepad) showToast('🎮 Геймпад подключён', 1500); });
  window.addEventListener('gamepaddisconnected', () => {
    if (!gpAny()) { clearInterval(gpTimer); gpTimer = null; for (const k in gpState) delete gpState[k]; }
  });
  if (gpAny()) gpStart();

  // ── Наклон ─────────────────────────────────────────────────────────────────
  function onDeviceOrientation(e) {
    if (!enabled || !CFG.tiltEnabled || tiltCooling) return;
    if (tiltBaseline === null) { tiltBaseline = e.gamma; return; }
    const delta = e.gamma - tiltBaseline;
    if (Math.abs(delta) < CFG.tiltThreshold) return;
    tiltCooling = true;
    setTimeout(() => { tiltCooling = false; }, CFG.tiltCooldown);
    goTo(findCenterIndex() + (delta > 0 ? 1 : -1));
  }
  function enableTilt() {
    tiltBaseline = null; tiltCooling = false;
    if (typeof DeviceOrientationEvent !== 'undefined' && typeof DeviceOrientationEvent.requestPermission === 'function') {
      DeviceOrientationEvent.requestPermission()
        .then(s => { if (s === 'granted') window.addEventListener('deviceorientation', onDeviceOrientation, { passive: true }); })
        .catch(() => {});
    } else {
      window.addEventListener('deviceorientation', onDeviceOrientation, { passive: true });
    }
  }
  function disableTilt() {
    window.removeEventListener('deviceorientation', onDeviceOrientation);
    tiltBaseline = null;
  }

  // ── UI ────────────────────────────────────────────────────────────────────
  let playBtn, prevBtn, nextBtn;

  function showToast(msg, duration = 3000) {
    const el = Object.assign(document.createElement('div'), { textContent: msg });
    Object.assign(el.style, {
      position: 'fixed', bottom: '90px', left: '50%', transform: 'translateX(-50%)',
      background: 'rgba(0,0,0,0.88)', color: '#fff', padding: '9px 16px',
      borderRadius: '20px', fontSize: '13px', zIndex: '99999',
      pointerEvents: 'none', maxWidth: '90vw', whiteSpace: 'pre-wrap',
    });
    document.body.appendChild(el);
    setTimeout(() => el.remove(), duration);
  }

  // ── Значки (SVG собирается через DOM: innerHTML на YouTube запрещён Trusted Types) ──
  const ICONS = {
    download: 'M12 3v12M7 10l5 5 5-5M4 20h16',
    translate: 'M3 5h10M8 3v2M11 5c-1 5-4 8-8 10M5 9c1.5 3 4 5 7 6M12 21l4.5-10L21 21M13.7 18h5.6',
    newtab: 'M14 4h6v6M20 4l-9 9M18 14v5H5V6h5',
    subs: 'M3 5h18v14H3zM6 11h5M13 11h5M6 15h8M16 15h2',
    headphones: 'M4 14v-2a8 8 0 0 1 16 0v2M4 14h3v6H4zM17 14h3v6h-3z',
    broom: 'M20 3l-7 8M10 9l6 5-4 7-8-6zM8 16l-2 2M11 18l-1 2',
    bubble: 'M4 4h16v12H10l-5 4v-4H4zM8 10h.01M12 10h.01M16 10h.01',
    wave: 'M3 10v4M7 6v12M11 3v18M15 8v8M19 5v14',
    chip: 'M7 7h10v10H7zM10 3v4M14 3v4M10 17v4M14 17v4M3 10h4M3 14h4M17 10h4M17 14h4',
    video: 'M3 6h12v12H3zM15 10l6-4v12l-6-4z',
    share: 'M12 15V3M8 7l4-4 4 4M5 11v10h14V11',
    play: 'M7 4l13 8-13 8z',
    pause: 'M8 5v14M16 5v14',
    screen: 'M3 5h18v12H3zM8 21h8M10 8l5 3-5 3z',
    archive: 'M3 4h18v4H3zM5 8v12h14V8M12 10v7M9 14l3 3 3-3',
    plane: 'M21 3L3 11l7 3 3 7zM10 14l11-11',
    app: 'M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z',
    folder: 'M3 5h6l2 3h10v11H3z',
    speaker: 'M4 9h4l5-4v14l-5-4H4zM16 9a4 4 0 0 1 0 6M19 6a8 8 0 0 1 0 12',
    megaphone: 'M3 10v4h4l10 5V5L7 10zM7 14l1 6h3l-1-5M20 9v6',
    gear: 'M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM12 2v3M12 19v3M2 12h3M19 12h3M5 5l2 2M17 17l2 2M19 5l-2 2M7 17l-2 2',
    back: 'M15 4l-8 8 8 8',
    phone: 'M7 2h10v20H7zM11 18h2',
    plus: 'M12 5v14M5 12h14',
    pencil: 'M4 20l1-5L16 4l4 4L9 19zM14 6l4 4',
    ban: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM6 6l12 12',
    reset: 'M4 12a8 8 0 1 0 3-6M4 4v5h5',
    check: 'M4 13l5 5L20 6',
    steps: 'M4 6h.01M9 6h11M4 12h.01M9 12h11M4 18h.01M9 18h11',
    more: 'M5 12h.01M12 12h.01M19 12h.01',
  };
  function setIcon(b, name, size) {
    const NS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(NS, 'svg'), path = document.createElementNS(NS, 'path');
    for (const [k, v] of Object.entries({ viewBox: '0 0 24 24', width: size, height: size, fill: 'none', stroke: 'currentColor',
      'stroke-width': '2', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' })) svg.setAttribute(k, v);
    path.setAttribute('d', ICONS[name] || ICONS.app);
    svg.style.pointerEvents = 'none';
    svg.append(path);
    b.textContent = '';
    b.append(svg);
  }

  // Двойное нажатие — всплывающее название и озвучка; одиночное выполняется через 0,3 с
  let nameTip = null, nameTimer = null;
  function showName(b, name) {
    clearTimeout(nameTimer); nameTip && nameTip.remove();
    const r = b.getBoundingClientRect();
    nameTip = Object.assign(document.createElement('div'), { textContent: name });
    Object.assign(nameTip.style, {
      position: 'fixed', left: Math.max(90, Math.min(innerWidth - 90, r.left + r.width / 2)) + 'px',
      bottom: (innerHeight - r.top + 8) + 'px', transform: 'translateX(-50%)', zIndex: '2147483647',
      background: '#000', color: '#fff', padding: '7px 12px', borderRadius: '12px', fontSize: '14px',
      width: 'max-content', maxWidth: '170px', textAlign: 'center', pointerEvents: 'none',
    });
    document.body.appendChild(nameTip);
    nameTimer = setTimeout(() => { nameTip.remove(); nameTip = null; }, 2500);
    sayHint(name);
  }
  function bindTaps(b, getName, onTap) {
    let t = null;
    b.addEventListener('click', () => {
      if (t) { clearTimeout(t); t = null; showName(b, getName()); return; }
      t = setTimeout(() => { t = null; if (b.isConnected) onTap(); }, 300);
    });
    b.setAttribute('aria-label', getName());
  }

  function updatePlayBtn(state) {
    if (!playBtn) return;
    setIcon(playBtn, state === 'off' ? 'megaphone' : state === 'speaking' ? 'speaker' : state === 'paused' ? 'pause' : 'play', 28);
  }

  function btnBase(styles) {
    const b = document.createElement('button');
    const bgDefault = styles.background || 'rgba(20,20,20,0.72)';
    Object.assign(b.style, {
      position: 'fixed', zIndex: '2147483647',
      border: '1.5px solid rgba(255,255,255,0.22)',
      background: bgDefault, color: '#fff', cursor: 'pointer',
      display: 'flex', alignItems: 'center', justifyContent: 'center',
      WebkitTapHighlightColor: 'transparent', userSelect: 'none',
      boxShadow: '0 2px 12px rgba(0,0,0,0.55)', pointerEvents: 'all',
      ...styles,
    });
    b.addEventListener('pointerdown',   () => b.style.background = 'rgba(60,60,60,0.9)');
    b.addEventListener('pointerup',     () => b.style.background = bgDefault);
    b.addEventListener('pointercancel', () => b.style.background = bgDefault);
    b.addEventListener('pointerleave',  () => b.style.background = bgDefault);
    return b;
  }

  function createUI() {
    playBtn = btnBase({ bottom: '14px', left: '50%', transform: 'translateX(-50%)', width: '60px', height: '60px', borderRadius: '50%', fontSize: '28px' });
    updatePlayBtn('off');
    bindTaps(playBtn, () => 'Озвучка ленты', toggle);
    document.body.appendChild(playBtn);

    function makeNavBtn(side, label) {
      const b = btnBase({
        top: '0', [side]: '0', width: '48px', height: '100dvh',
        borderRadius: side === 'left' ? '0 14px 14px 0' : '14px 0 0 14px',
        fontSize: '48px', fontWeight: 'bold', display: 'none', border: 'none',
        background: 'rgba(20,20,20,0.45)',
        borderLeft:  side === 'right' ? '1px solid rgba(255,255,255,0.12)' : 'none',
        borderRight: side === 'left'  ? '1px solid rgba(255,255,255,0.12)' : 'none',
      });
      b.textContent = label;
      return b;
    }
    prevBtn = makeNavBtn('left', '‹');
    nextBtn = makeNavBtn('right', '›');
    prevBtn.addEventListener('click', () => goTo(findCenterIndex() - 1));
    nextBtn.addEventListener('click', () => goTo(findCenterIndex() + 1));
    document.body.appendChild(prevBtn);
    document.body.appendChild(nextBtn);
  }

  function showNavBtns(show) {
    const d = show ? 'flex' : 'none';
    if (prevBtn) prevBtn.style.display = d;
    if (nextBtn) nextBtn.style.display = d;
  }

  // ── Вкл/Выкл ──────────────────────────────────────────────────────────────
  function toggle() {
    enabled = !enabled;
    if (enabled) {
      synth.speak(Object.assign(new SpeechSynthesisUtterance(' '), { volume: 0 }));
      paused = false;
      showNavBtns(true);
      if (CFG.tiltEnabled) enableTilt();
      mediaStart();
      waitForCards(() => goTo(findCenterIndex()));
    } else {
      speakGen++; clearTimeout(autoTimer); autoTimer = null; clearWD();
      synth.cancel(); showNavBtns(false); disableTilt();
      updatePlayBtn('off'); lastSpokenEl = null; lastSpokenVideoId = null; paused = false;
      mediaStop();
    }
  }

  // ── Диагностика ────────────────────────────────────────────────────────────
  function runDiagnostics() {
    const lines = ['=== YouTube TTS Диагностика v' + VERSION + ' ===', ''];

    lines.push('--- Карточки ---');
    let bestSel = null;
    for (const sel of CARD_SELECTORS) {
      const n = document.querySelectorAll(sel).length;
      lines.push(`${sel}: ${n}`);
      if (n > 0 && !bestSel) bestSel = sel;
    }
    lines.push('');

    lines.push('--- Все yt* теги на странице ---');
    const tagCounts = {};
    document.querySelectorAll('*').forEach(el => {
      const tag = el.tagName.toLowerCase();
      if (tag.startsWith('ytm-') || tag.startsWith('ytd-') || tag.startsWith('yt-'))
        tagCounts[tag] = (tagCounts[tag] || 0) + 1;
    });
    Object.entries(tagCounts).sort((a, b) => b[1] - a[1]).slice(0, 25)
      .forEach(([tag, n]) => lines.push(`  ${tag}: ${n}`));
    lines.push('');

    if (bestSel) {
      const cards = findCards();
      lines.push(`Всего карточек: ${cards.length}`);

      // Найти текущую карточку (по центру экрана)
      const ci = findCenterIndex();
      const card = cards[ci];
      lines.push(`Текущий индекс: ${ci}`);
      lines.push(`Skippable: ${isSkippable(card)}`);
      lines.push(`Совпадает с lastSpokenEl: ${card === lastSpokenEl}`);
      lines.push('');
      lines.push(`--- Содержимое карточки [${ci}] ---`);
      [...card.querySelectorAll('h3,h4,span,a,p')]
        .map(el => el.textContent?.trim()).filter(t => t && t.length > 5 && t.length < 120)
        .slice(0, 10).forEach(t => lines.push('  ' + t.slice(0, 80)));
      lines.push('');
      const { title, date } = extractInfo(card);
      lines.push(`Заголовок: "${title || 'НЕ НАЙДЕН'}"`);
      lines.push(`Дата: "${date || 'НЕ НАЙДЕНА'}"`);
    } else {
      lines.push('❌ Карточки не найдены.');
      lines.push('Прокрутите ленту и попробуйте снова.');
    }
    lines.push('');

    lines.push('--- Открытый ролик ---');
    const pv = pageVideo();
    lines.push(`Ролик: ${pv ? pv.id + (pv.short ? ' (Shorts)' : '') : 'нет (не страница ролика)'}`);
    if (pv) lines.push(`Название: "${pageTitle() || 'НЕ НАЙДЕНО'}"`);
    lines.push(`Кнопка меню: ${watchBtn ? (watchBtn.style.display === 'none' ? 'скрыта' : 'показана') : 'не создана'}`);
    lines.push('');

    lines.push('--- TTS ---');
    lines.push(`speechSynthesis: ${'speechSynthesis' in window ? 'есть' : 'НЕТ'}`);
    const voices = synth.getVoices();
    lines.push(`Голосов: ${voices.length}`);
    voices.filter(v => v.lang.startsWith('ru')).slice(0, 3)
      .forEach(v => lines.push(`  ${v.name} (${v.lang})`));
    lines.push('');
    lines.push(`URL: ${location.href.slice(0, 80)}`);
    lines.push('Последнее: ' + (dbg || '—'));
    lines.push('Скрипт: v' + VERSION);

    showDiagDialog(lines.join('\n'));
  }

  function showDiagDialog(report) {
    document.getElementById('yt-tts-diag')?.remove();
    const overlay = document.createElement('div');
    overlay.id = 'yt-tts-diag';
    Object.assign(overlay.style, {
      position: 'fixed', top: '0', left: '0', width: '100vw', height: '100vh',
      background: 'rgba(0,0,0,0.85)', zIndex: '2147483647',
      display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center',
      padding: '16px', boxSizing: 'border-box',
    });
    const box = document.createElement('div');
    Object.assign(box.style, {
      background: '#1a1a1a', border: '1px solid #444', borderRadius: '16px', padding: '16px',
      maxWidth: '500px', width: '100%', maxHeight: '80vh',
      display: 'flex', flexDirection: 'column', gap: '12px',
    });
    const hdr = Object.assign(document.createElement('div'), { textContent: '🔍 Диагностика DOM' });
    Object.assign(hdr.style, { color: '#fff', fontWeight: 'bold', fontSize: '16px' });
    const pre = Object.assign(document.createElement('pre'), { textContent: report });
    Object.assign(pre.style, {
      color: '#aef', fontSize: '11px', lineHeight: '1.5', overflowY: 'auto', flex: '1',
      margin: '0', whiteSpace: 'pre-wrap', wordBreak: 'break-all', fontFamily: 'monospace',
    });
    const row = document.createElement('div');
    Object.assign(row.style, { display: 'flex', gap: '8px' });

    function mkBtn(label, bg, fn) {
      const b = Object.assign(document.createElement('button'), { textContent: label });
      Object.assign(b.style, { flex: '1', padding: '10px', borderRadius: '10px', border: 'none', background: bg, color: '#fff', fontSize: '14px', cursor: 'pointer', fontWeight: 'bold' });
      b.addEventListener('click', fn); return b;
    }
    const copyBtn = mkBtn('📋 Скопировать', '#0066cc', () => {
      try {
        if (typeof GM_setClipboard !== 'undefined') GM_setClipboard(report);
        else navigator.clipboard.writeText(report);
        copyBtn.textContent = '✓ Скопировано!';
        setTimeout(() => { copyBtn.textContent = '📋 Скопировать'; }, 2000);
      } catch { copyBtn.textContent = '❌ Ошибка'; }
    });
    row.appendChild(copyBtn);
    row.appendChild(mkBtn('✕ Закрыть', '#444', () => overlay.remove()));
    box.append(hdr, pre, row);
    overlay.appendChild(box);
    overlay.addEventListener('click', e => { if (e.target === overlay) overlay.remove(); });
    document.body.appendChild(overlay);
  }

  // ── Меню ──────────────────────────────────────────────────────────────────
  function promptFloat(msg, cur, min, max) {
    const val = prompt(msg, cur); if (val === null) return null;
    const n = parseFloat(val);
    if (isNaN(n) || n < min || n > max) { alert(`Введите от ${min} до ${max}`); return null; }
    return n;
  }

  // Меню настроек в том же стиле, что у скрипта «меню»: ✅ / ⬜ перед названием, меню не закрывается
  // после нажатия, а пункты тут же перерисовываются.
  let menuIds = [];
  function registerMenuCommands() {
    menuIds.forEach(id => { try { GM_unregisterMenuCommand(id); } catch {} });
    menuIds = [];
    const add = (label, fn, keepOpen = true) => {
      try { menuIds.push(GM_registerMenuCommand(label, fn, keepOpen ? { autoClose: false } : undefined)); }
      catch { menuIds.push(GM_registerMenuCommand(label, fn)); }
    };
    const flag = (key, label, after) => add((CFG[key] ? '✅ ' : '⬜ ') + label, () => {
      CFG[key] = !CFG[key]; saveCFG(CFG);
      try { after && after(CFG[key]); } catch {}
      registerMenuCommands();
    });

    flag('shareOnTap', 'Поделиться по тапу');
    flag('shareMenu', 'Системное «Поделиться» через 1,5 с');
    flag('watchBtn', 'Кнопка меню на открытом ролике', () => updateWatchBtn());
    flag('translate', 'Перевод названий на русский', on => { if (on) scanTitles(); });
    flag('media', 'Медиакоманды (гарнитура, шторка)', on => { if (enabled) { if (on) mediaStart(); else mediaStop(); } });
    flag('gamepad', 'Геймпад: A пауза · B стоп · X повтор · LB/RB, ↑/↓ — пред./след. · ←/→ скорость');
    flag('hideBar', 'Скрывать нижнюю панель', on => { if (!on) document.documentElement.classList.remove('ytt-hide'); });
    flag('flipBottom', 'Положение телефона → конец ленты');
    add(`🧭 Положение: ${FLIP_POSES[CFG.flipPose] || FLIP_POSES[0]}`, () => {
      CFG.flipPose = ((CFG.flipPose | 0) + 1) % FLIP_POSES.length; saveCFG(CFG);
      flipStop(); flipBlocked = false;
      showToast('🧭 ' + FLIP_POSES[CFG.flipPose], 1800);
      registerMenuCommands();
    });
    flag('flipHaptics', 'Вибро: подгрузка ленты · конец Wi-Fi · конец ленты');
    flag('flipWifiStop', 'Только по Wi-Fi: без Wi-Fi не грузить ленту');
    flag('tiltEnabled', 'Жесты наклона', on => { if (!on && enabled) disableTilt(); else if (on && enabled) enableTilt(); });

    add(`📐 Чувствительность наклона: ${CFG.tiltThreshold}°`, () => {
      const val = promptFloat('Порог наклона (15–70)°:', CFG.tiltThreshold, 15, 70);
      if (val !== null) { CFG.tiltThreshold = val; saveCFG(CFG); }
      registerMenuCommands();
    }, false);
    add(`🔊 Скорость речи: ${CFG.rate.toFixed(2)}×`, () => {
      const val = promptFloat('Скорость речи (0.5–2.0):', CFG.rate, 0.5, 2.0);
      if (val !== null) { CFG.rate = val; saveCFG(CFG); }
      registerMenuCommands();
    }, false);

    add('🔍 Диагностика DOM', runDiagnostics, false);
    add('🔄 Проверить обновление', async () => {
      try {
        const url = 'https://raw.githubusercontent.com/vladyslavbokovnia/openscript/main/youtube-tts.user.js';
        const res = await fetch(url + '?t=' + Date.now());
        if (!res.ok) throw new Error('HTTP ' + res.status);
        const m = (await res.text()).match(/@version\s+([\d.]+)/);
        const remote = m ? m[1] : '?', local = VERSION;
        if (remote === local) alert(`✓ Актуальная версия ${local}`);
        else if (confirm(`Доступна v${remote} (текущая: ${local}). Открыть?`)) window.open(url, '_blank');
      } catch (err) { alert('⚠️ Ошибка: ' + err.message); }
    }, false);
    add('♻️ Сбросить настройки', () => {
      if (!confirm('Сбросить все настройки?')) return;
      CFG = { ...DEFAULTS }; saveCFG(CFG); alert('✓ Сброшено. Обновите страницу.');
      registerMenuCommands();
    }, false);
  }

  // ── Share-on-tap ───────────────────────────────────────────────────────────
  function getVideoInfo(el) {
    for (const a of [el, ...el.querySelectorAll('a[href]')]) {
      const href = a.href || '';
      let m = href.match(/[?&]v=([^&#]+)/); if (m) return { id: m[1], short: false };
      m = href.match(/\/shorts\/([^/?#]+)/); if (m) return { id: m[1], short: true };
      m = href.match(/youtu\.be\/([^?#]+)/); if (m) return { id: m[1], short: false };
    }
    return null;
  }

  // По тапу на карточку сразу появляется ряд полупрозрачных кружков-значков (без текста). Состав и порядок настраиваются:
  //   ⚙ — режим правки (тап по кружку скрывает/показывает его; перетащить кружок на другой — получится папка 📁,
  //       из папки кружок вытаскивают на пустое место ряда); 🔊 — вслух перечисляет, что делают кнопки; удержание кружка — подробнее вслух.
  //   ↗ — новая вкладка с переходом в неё; 📝 — в фоне откроется SUBVOICE (https://example.com/#sv=ссылка) с русскими субтитрами;
  //   🎧 — модуль «YouTube аудио» в Universal-application: скачать русскую дорожку (очистка «эээ» — как в настройках модуля);
  //   🧹 — то же, но «эээ» вырезаются обязательно (движком из настроек модуля); 🧹U, 🧹S, 🧹G — то же, но движком Uhm, Steady или GigaAM (чтобы сравнивать на одном ролике); 🎬 — видео с русским переводом Яндекса вместо оригинального звука (mp4 в отдельной папке «Видео»);
  //   три одинаковые кнопки приложений: тап — отправить ссылку в запомненное приложение, а если оно не выбрано — системное «Поделиться»;
  //   удержание — выбрать приложение: значки, 📱 полный список приложений телефона с поиском (даёт браузер универсального приложения,
  //   в других менеджерах скриптов этой кнопки нет) или имя пакета через ✎. Страница не видит выбор в системном списке,
  //   поэтому приложение привязывается по имени пакета.
  // Если за 1,5 с никто не коснулся меню — открывается системное «Поделиться».
  // Если выключена настройка shareMenu — остаётся только это меню: без таймера, закрывается выбором пункта или тапом мимо.
  // Страница не знает про группы вкладок: новая вкладка встаёт в группу вкладки-источника — это решает браузер.
  // На открытом ролике (и в Shorts) то же меню открывает кнопка ⬇ (см. «Открытый ролик» ниже): без таймера «Поделиться».
  let pop = null, popTimer = null, popOutside = null;
  function closePop() {
    clearTimeout(popTimer); popTimer = null;
    if (popOutside) { document.removeEventListener('pointerdown', popOutside, true); popOutside = null; }
    pop && pop.remove(); pop = null;
  }
  function openTab(url, active) {
    try { if (typeof GM_openInTab === 'function') { GM_openInTab(url, { active: !!active, insert: true, setParent: true }); showToast(active ? '↗ Открыто' : '↗ Открыто в фоне', 1500); return; } } catch {}
    window.open(url, '_blank');
  }
  // Прямая отправка в приложение через intent: (браузеры Android: Chrome/Kiwi и браузер универсального приложения)
  let intentAt = 0;
  function launchIntent(u) {
    intentAt = Date.now();
    const a = Object.assign(document.createElement('a'), { href: u });
    a.style.display = 'none'; document.body.appendChild(a);
    // Клик по такой ссылке перехватывает навигация самого YouTube (SPA): она пытается «открыть» intent:
    // как страницу и стирает основной контент, оставляя только панели. Гасим событие на window
    // раньше всех слушателей страницы; действие по умолчанию (запуск приложения) остаётся.
    const stop = e => { if (e.target === a) e.stopImmediatePropagation(); };
    window.addEventListener('click', stop, true);
    try { a.click(); } finally { window.removeEventListener('click', stop, true); a.remove(); }
  }
  // Страховка: вернулись из приложения, а карточек в ленте нет — перезагружаем страницу
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible' || !intentAt || Date.now() - intentAt > 10 * 60 * 1000) return;
    setTimeout(() => {
      if (/^\/(watch|shorts)\b/.test(location.pathname)) return;
      if (!document.querySelector(CARD_SELECTORS.join(','))) location.reload();
    }, 2000);
  });
  const sendIntent = (url, pkg) => 'intent:#Intent;action=android.intent.action.SEND;type=text/plain;' +
    (pkg ? 'package=' + pkg + ';' : '') + 'S.android.intent.extra.TEXT=' + encodeURIComponent(url) + ';end';
  // 🎧: ссылка и название уходят в Universal-application (модуль «YouTube аудио»): он скачает русскую дорожку и превью
  const audioIntent = (url, title) => 'intent:#Intent;action=android.intent.action.SEND;type=text/x-ytaudio;package=im.manus.universalhost;' +
    'S.android.intent.extra.TEXT=' + encodeURIComponent(url) + ';S.android.intent.extra.SUBJECT=' + encodeURIComponent(title || '') + ';end';
  // 🎬: ссылка и название уходят в модуль «YouTube аудио»: перевод Яндекса + видео YouTube склеиваются в mp4 (папка «Видео»);
  // модуль понимает режим видео по типу text/x-votaudio
  const votIntent = (url, title) => 'intent:#Intent;action=android.intent.action.SEND;type=text/x-votaudio;package=im.manus.universalhost;' +
    'S.android.intent.extra.TEXT=' + encodeURIComponent(url) + ';S.android.intent.extra.SUBJECT=' + encodeURIComponent(title || '') + ';end';
  // 🧹: то же, что 🎧, но с флагом clean: «эээ» вырезаются, даже если в настройках модуля очистка выключена
  const cleanIntent = (url, title) => 'intent:#Intent;action=android.intent.action.SEND;type=text/x-ytaudio;package=im.manus.universalhost;' +
    'S.android.intent.extra.TEXT=' + encodeURIComponent(url) + ';S.android.intent.extra.SUBJECT=' + encodeURIComponent(title || '') + ';B.clean=true;end';
  // 🧹U / 🧹S / 🧹G: то же, но с extra engine (0 Uhm, 1 Steady, 2 GigaAM): движок очистки только для этого ролика
  const engineIntent = (url, title, n) => 'intent:#Intent;action=android.intent.action.SEND;type=text/x-ytaudio;package=im.manus.universalhost;' +
    'S.android.intent.extra.TEXT=' + encodeURIComponent(url) + ';S.android.intent.extra.SUBJECT=' + encodeURIComponent(title || '') + ';i.engine=' + n + ';end';
  const viewIntent = (id, pkg) => 'intent://youtu.be/' + id + '#Intent;scheme=https;' + (pkg ? 'package=' + pkg + ';' : '') + 'action=android.intent.action.VIEW;end';
  async function doShare(url, title) {
    if (navigator.share) {
      try { await navigator.share({ title: title || 'YouTube', url }); }
      catch (e) { if (!e || e.name !== 'AbortError') { try { await navigator.clipboard.writeText(url); showToast('Скопировано: ' + url); } catch { showToast(url); } } }
      return;
    }
    // Нет navigator.share (WebView): системное меню «Поделиться» через intent, ссылка заодно копируется
    try { if (typeof GM_setClipboard === 'function') GM_setClipboard(url); } catch {}
    try { launchIntent(sendIntent(url)); return; } catch {}
    try { await navigator.clipboard.writeText(url); showToast('Скопировано: ' + url); } catch { showToast(url); }
  }
  // Значки приложений для слотов: имя (для озвучки), глиф и цвета кружка
  const APPS = [
    { pkg: 'com.snaptube.premium',       n: 'Snaptube', g: 'download', c: ['#29b6f6', '#1565c0'] },
    { pkg: 'org.schabi.newpipe',         n: 'NewPipe',  g: 'play', c: ['#ef5350', '#b71c1c'] },
    { pkg: 'com.google.android.youtube', n: 'YouTube',  g: 'screen', c: ['#ff5252', '#c62828'] },
    { pkg: 'com.deniscerri.ytdl',        n: 'YTDLnis',  g: 'archive', c: ['#66bb6a', '#2e7d32'] },
    { pkg: 'com.junkfood.seal',          n: 'Seal',     g: 'app', c: ['#4dd0e1', '#00838f'] },
    { pkg: 'org.telegram.messenger',     n: 'Телеграм', g: 'plane', c: ['#4fc3f7', '#0277bd'] },
  ];
  // Названия приложений, выбранных из полного списка телефона: пакет -> название (для озвучки и значка)
  const getLabels = () => { try { return JSON.parse(GM_getValue('appLabels', '{}')) || {}; } catch { return {}; } };
  const setLabel = (pkg, n) => { try { const m = getLabels(); m[pkg] = n; GM_setValue('appLabels', JSON.stringify(m)); } catch {} };
  const appInfo = pkg => APPS.find(a => a.pkg === pkg) || (() => {
    const n = getLabels()[pkg] || pkg.split('.').pop() || pkg;
    return { pkg, n, g: 'app', c: [`hsl(${[...pkg].reduce((h, ch) => (h * 31 + ch.charCodeAt(0)) % 360, 0)} 55% 50%)`, '#311b92'] };
  })();
  // Полный список приложений телефона, которым можно отправить текст, даёт браузер универсального приложения
  // (GM_openInTab.apps, нужен @grant GM_openInTab); в других менеджерах скриптов его нет, тогда кнопки 📱 не будет.
  const installedApps = () => {
    try {
      if (typeof GM_openInTab === 'function' && typeof GM_openInTab.apps === 'function') {
        const l = GM_openInTab.apps();
        if (Array.isArray(l) && l.length) return l;
      }
    } catch {}
    return null;
  };
  const getSlot = k => { try { return GM_getValue(k, '') || ''; } catch { return ''; } };
  const setSlot = (k, v) => { try { GM_setValue(k, v); } catch {} };

  // Круглая кнопка-значок; onHold — необязательное удержание (0,55 с)
  function mkCircle(icon, colors, name, onTap, onHold, dashed) {
    const b = document.createElement('button');
    setIcon(b, icon, 26);
    Object.assign(b.style, {
      width: '54px', height: '54px', borderRadius: '50%', padding: '0', fontSize: '24px', lineHeight: '1',
      display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#fff',
      border: dashed ? '2px dashed rgba(255,255,255,0.65)' : '1.5px solid rgba(255,255,255,0.45)',
      background: colors ? `linear-gradient(145deg, ${colors[0]}, ${colors[1]})` : 'rgba(0,0,0,0.3)',
      boxShadow: '0 4px 14px rgba(0,0,0,0.45), inset 0 1px 0 rgba(255,255,255,0.35)',
      backdropFilter: 'blur(4px)', webkitBackdropFilter: 'blur(4px)',
      textShadow: '0 1px 3px rgba(0,0,0,0.6)', touchAction: 'manipulation',
      WebkitTouchCallout: 'none', userSelect: 'none', WebkitTapHighlightColor: 'transparent',
    });
    let hold = null, held = false;
    const cancel = () => { clearTimeout(hold); hold = null; };
    if (onHold) {
      b.addEventListener('pointerdown', () => {
        held = false;
        hold = setTimeout(() => { hold = null; held = true; navigator.vibrate && navigator.vibrate(40); onHold(); }, 550);
      });
      ['pointerup', 'pointercancel', 'pointerleave'].forEach(ev => b.addEventListener(ev, cancel));
    }
    b.addEventListener('contextmenu', e => e.preventDefault());
    b.addEventListener('click', e => {
      e.stopPropagation();
      if (held || dragMoved) { held = false; e.stopImmediatePropagation(); }
    });
    bindTaps(b, () => name, onTap);
    return b;
  }

  // ── Раскладка меню: порядок, папки, скрытые кнопки ─────────────────────────
  // Хранится в menuLayout: { order: [id | { f: 'f123', items: [id…] }], hidden: [id кнопки или папки…] }.
  // Любая кнопка, которой нет в сохранённом виде (например, новая в обновлении), добавляется в конец.
  const BTN_IDS = ['seq', 'tab', 'sv', 'aud', 'clean', 'cu', 'cs', 'cg', 'vot', 'app1', 'app2', 'app3'];
  const GRAY = ['#90a4ae', '#455a64'];
  const DEFAULT_LAYOUT = { order: ['seq', 'tab', { f: 'ftr', items: ['sv', 'vot'] }, { f: 'fdl', items: ['aud', 'clean', 'cu', 'cs', 'cg'] }, 'app1', 'app2', 'app3'] };
  const folderInfo = f => f === 'fdl' ? { n: 'Способ загрузки', g: 'download', c: ['#26a69a', '#00695c'] }
    : f === 'ftr' ? { n: 'Перевод', g: 'translate', c: ['#ab47bc', '#4a148c'] }
    : { n: 'Папка', g: 'folder', c: ['#78909c', '#37474f'] };
  // Последовательность: перевод → загрузка → очистка «эээ». Голосовой перевод при загрузке выбирает сам модуль.
  const SEQ = [
    { k: 'tr', title: '1. Перевод', opts: [
      { v: '', n: 'Без субтитров', g: 'ban' }, { v: 'sv', n: 'Русские субтитры', g: 'subs' }] },
    { k: 'dl', title: '2. Загрузка', opts: [
      { v: '', n: 'Не скачивать', g: 'ban' }, { v: 'aud', n: 'Аудио на русском', g: 'headphones' }, { v: 'vot', n: 'Видео с переводом', g: 'video' }] },
    { k: 'ch', title: '3. Сервисы озвучки по порядку (аудио; пусто = авто)', multi: true, opts: [
      { v: 'o', n: 'Русская дорожка YouTube', g: 'headphones' }, { v: 'v', n: 'Перевод Яндекса', g: 'translate' }, { v: 'd', n: 'Дубляж YouTube', g: 'speaker' }] },
    { k: 'cl', title: '4. Очистка «эээ» (только дорожка YouTube)', opts: [
      { v: '', n: 'Как в настройках модуля', g: 'gear' }, { v: 'off', n: 'Без очистки', g: 'ban' }, { v: 'on', n: 'Вырезать обязательно', g: 'broom' },
      { v: '0', n: 'Движок Uhm', g: 'bubble' }, { v: '1', n: 'Движок Steady', g: 'wave' }, { v: '2', n: 'Движок GigaAM', g: 'chip' }] },
  ];
  // Список последовательностей. Пока его нет, единственная старая настройка ('seq') становится первой в списке
  const loadSeqs = () => {
    try { const a = JSON.parse(GM_getValue('seqs', '')); if (Array.isArray(a)) return a.filter(Boolean); } catch {}
    try { const q = JSON.parse(GM_getValue('seq', '')); if (q) return [q]; } catch {}
    return [];
  };
  const saveSeqs = a => { try { GM_setValue('seqs', JSON.stringify(a)); } catch {} };
  const seqOff = (k, q) => (k === 'ch' && q.dl !== 'aud') || (k === 'cl' && (q.dl !== 'aud' || (!!q.ch && !q.ch.includes('o'))));
  const seqText = q => SEQ.filter(r => !seqOff(r.k, q)).map(r => {
    const find = v => r.opts.find(o => o.v === v);
    if (r.multi) return [...(q[r.k] || '')].map(v => find(v).n).join(', если не вышло: ') || 'Сервис выбирает модуль';
    return (find(q[r.k]) || r.opts[0]).n;
  }).join('; ');

  function fixLayout(L) {
    const seen = new Set(), order = [];
    const take = id => { if (BTN_IDS.includes(id) && !seen.has(id)) { seen.add(id); return true; } return false; };
    for (const e of (L && Array.isArray(L.order) ? L.order : [])) {
      if (typeof e === 'string') { if (take(e)) order.push(e); }
      else if (e && e.f && Array.isArray(e.items)) {
        const items = e.items.filter(take);
        if (items.length > 1) order.push({ f: String(e.f), items });
        else if (items.length === 1) order.push(items[0]);   // в папке остался один — папка не нужна
      }
    }
    BTN_IDS.forEach(id => { if (!seen.has(id)) order.push(id); });
    const ids = new Set(order.map(e => typeof e === 'string' ? e : e.f));
    const hidden = (L && Array.isArray(L.hidden) ? L.hidden : []).filter(h => ids.has(h));
    return { order, hidden };
  }
  function loadLayout() {
    let L = null;
    try { L = JSON.parse(GM_getValue('menuLayout2', '')); } catch {}
    return fixLayout(L || DEFAULT_LAYOUT);
  }
  function saveLayout(L) { try { GM_setValue('menuLayout2', JSON.stringify(L)); } catch {} }

  // Короткая озвучка пояснений. Если идёт озвучка ленты, она ставится на паузу (иначе после обрыва пошла бы дальше).
  function sayHint(text) {
    try {
      if (enabled && !paused) pauseTTS();
      synth.cancel();
      const u = new SpeechSynthesisUtterance(text);
      u.lang = CFG.lang; u.rate = CFG.rate; u.volume = 1.0;
      synth.speak(u);
    } catch {}
  }

  let dragMoved = false;

  // opts.manual — меню открыто кнопкой ⬇ на открытом ролике: таймер системного «Поделиться» не нужен
  function openShare(info, title, opts) {
    closePop();
    const url = `https://youtu.be/${info.id}`;
    const tabUrl = `${location.origin}/${info.short ? 'shorts/' : 'watch?v='}${info.id}`;
    const svUrl = 'https://example.com/#sv=' + encodeURIComponent(url);
    let view = '';   // '' — главный ряд, 'edit' — правка, 'pick' — выбор приложения, иначе id открытой папки
    pop = document.createElement('div');
    Object.assign(pop.style, {
      position: 'fixed', bottom: '100px', left: '50%', transform: 'translateX(-50%)',
      display: 'flex', flexWrap: 'wrap', justifyContent: 'center', alignItems: 'center', gap: '12px', zIndex: '2147483647', width: '92vw',
    });
    // Закрытие тапом мимо (в режиме без таймера, при правке, в папке и при выборе приложения)
    const armOutside = () => {
      if (popOutside) return;
      popOutside = e => { if (pop && !pop.contains(e.target)) closePop(); };
      setTimeout(() => { if (pop && popOutside) document.addEventListener('pointerdown', popOutside, true); }, 0);
    };
    // Как только палец коснулся меню, таймер «системного Поделиться» не нужен
    const stopTimer = () => { clearTimeout(popTimer); popTimer = null; armOutside(); };
    pop.addEventListener('pointerdown', stopTimer, true);
    const run = fn => () => { closePop(); fn(); };
    const send = pkg => launchIntent(sendIntent(url, pkg));

    // n — короткое название (для общего обзора 🔊), info — полное пояснение (удержание кнопки)
    const def = id => {
      switch (id) {
        case 'seq': {
          const a = loadSeqs();
          return { n: a.length > 1 ? 'Последовательности: ' + a.length : a.length ? 'По порядку: ' + seqText(a[0]) : 'Настроить последовательность',
            info: 'Выполнить последовательность, а если их несколько, выбрать из списка. Удержание: список, изменить или добавить',
            g: 'steps', c: ['#ffd54f', '#ff8f00'],
            tap: () => { const l = loadSeqs(); if (!l.length) renderSeq(0); else if (l.length === 1) runSeq(l[0]); else renderSeqList(); },
            hold: () => { if (loadSeqs().length) renderSeqList(); else renderSeq(0); } };
        }
        case 'tab':
          return { n: 'Новая вкладка', info: 'Открыть видео в новой вкладке и перейти в неё', g: 'newtab', c: GRAY,
            tap: run(() => openTab(tabUrl, true)) };
        case 'sv':
          return { n: 'Русские субтитры', info: 'Открыть в фоне вкладку с русскими субтитрами этого видео', g: 'subs', c: ['#ba68c8', '#6a1b9a'],
            tap: run(() => openTab(svUrl, false)) };
        case 'aud':
          return { n: 'Скачать аудио', info: 'Скачать русскую аудиодорожку. Вырезать ли эээ, решает настройка модуля', g: 'headphones', c: ['#4db6ac', '#00695c'],
            tap: run(() => launchIntent(audioIntent(url, title))) };
        case 'clean':
          return { n: 'Скачать аудио без эээ', info: 'Скачать русскую аудиодорожку и обязательно вырезать эээ', g: 'broom', c: ['#aed581', '#558b2f'],
            tap: run(() => launchIntent(cleanIntent(url, title))) };
        case 'cu':
          return { n: 'Аудио без эээ, Uhm', info: 'Скачать аудио и вырезать эээ движком Uhm: модель на английском', g: 'bubble', c: ['#aed581', '#33691e'],
            tap: run(() => launchIntent(engineIntent(url, title, 0))) };
        case 'cs':
          return { n: 'Аудио без эээ, Steady', info: 'Скачать аудио и вырезать эээ движком Steady: ищет долгие ровные гласные, без модели', g: 'wave', c: ['#81c784', '#1b5e20'],
            tap: run(() => launchIntent(engineIntent(url, title, 1))) };
        case 'cg':
          return { n: 'Аудио без эээ, GigaAM', info: 'Скачать аудио и вырезать эээ движком GigaAM: русское распознавание речи, тяжёлая модель', g: 'chip', c: ['#4db6ac', '#004d40'],
            tap: run(() => launchIntent(engineIntent(url, title, 2))) };
        case 'vot':
          return { n: 'Видео с переводом', info: 'Скачать видео с русским переводом Яндекса вместо оригинального звука. Файл сохранится в отдельной папке Видео', g: 'video', c: ['#7986cb', '#283593'],
            tap: run(() => launchIntent(votIntent(url, title))) };
        default: {   // app1..app3: три одинаковые кнопки приложений
          const k = 'slotApp' + id.slice(3), pkg = getSlot(k);
          if (!pkg) return { n: 'Поделиться', info: 'Поделиться через системное меню. Удержание: выбрать приложение для этой кнопки',
            g: 'share', c: ['#ffb74d', '#e65100'], tap: run(() => send()), hold: () => renderPicker(k) };
          const a = appInfo(pkg);
          return { n: 'Отправить в ' + a.n, info: 'Отправить ссылку в ' + a.n + '. Удержание: выбрать другое приложение',
            g: a.g, c: a.c, tap: run(() => send(pkg)), hold: () => renderPicker(k) };
        }
      }
    };
    function runSeq(q) {
      closePop();
      if (q.tr === 'sv') openTab(svUrl, false);
      if (!q.dl) return;
      // «Без очистки» понимает только режим со своим порядком, поэтому пустой порядок заменяется обычным
      const chain = q.ch || (q.cl === 'off' ? 'ovd' : '');
      let u = q.dl === 'vot' ? votIntent(url, title) : q.cl === 'on' ? cleanIntent(url, title)
        : q.cl === 'off' ? engineIntent(url, title, -2) : q.cl ? engineIntent(url, title, +q.cl) : audioIntent(url, title);
      if (q.dl === 'aud' && chain) u = u.replace(/;end$/, ';S.chain=' + chain + ';end');
      setTimeout(() => launchIntent(u), q.tr ? 500 : 0);   // сначала вкладка субтитров, потом переход в приложение
    }
    // Список: тап по строке выполняет, карандаш открывает настройку, ➕ добавляет новую
    function renderSeqList() {
      stopTimer(); view = 'seq';
      pop.textContent = '';
      pop.style.bottom = '8px';
      const all = loadSeqs();
      const box = document.createElement('div');
      Object.assign(box.style, { width: '100%', display: 'flex', flexDirection: 'column', gap: '8px', alignItems: 'center',
        background: 'rgba(20,20,20,0.93)', borderRadius: '20px', padding: '12px', boxSizing: 'border-box', color: '#fff' });
      box.style.maxHeight = 'calc(100vh - 24px)';
      box.style.maxHeight = 'calc(100dvh - 24px)';
      const list = document.createElement('div');
      Object.assign(list.style, { width: '100%', minHeight: '0', overflowY: 'auto', overscrollBehavior: 'contain',
        display: 'flex', flexDirection: 'column', gap: '8px' });
      all.forEach((q, i) => {
        const line = document.createElement('div');
        Object.assign(line.style, { display: 'flex', gap: '8px', alignItems: 'center', flexShrink: '0' });
        const go = Object.assign(document.createElement('button'), { textContent: (i + 1) + '. ' + seqText(q) });
        Object.assign(go.style, { flex: '1', minWidth: '0', textAlign: 'left', padding: '10px 12px', borderRadius: '12px',
          border: '1.5px solid #888', background: 'rgba(255,255,255,0.12)', color: '#fff', fontSize: '14px' });
        go.addEventListener('click', e => { e.stopPropagation(); runSeq(q); });
        const ed = mkCircle('pencil', GRAY, 'Изменить последовательность ' + (i + 1), () => renderSeq(i));
        Object.assign(ed.style, { width: '46px', height: '46px', flexShrink: '0' });
        line.append(go, ed);
        list.append(line);
      });
      const foot = document.createElement('div');
      Object.assign(foot.style, { display: 'flex', gap: '24px', flexShrink: '0' });
      foot.append(
        mkCircle('back', GRAY, 'Назад', () => { view = ''; pop.style.bottom = '100px'; renderMain(); }),
        mkCircle('plus', ['#43a047', '#1b5e20'], 'Добавить последовательность', () => renderSeq(all.length)));
      box.append(list, foot);
      pop.append(box);
    }
    // idx — номер в списке; номер за концом списка означает новую (сохраняется после первого выбора или кнопки)
    function renderSeq(idx) {
      stopTimer(); view = 'seq';
      const top = pop.querySelector('[data-seq-scroll]')?.scrollTop || 0;   // выбор пункта не должен отматывать список в начало
      pop.textContent = '';
      pop.style.bottom = '8px';
      const q = Object.assign({ tr: '', dl: 'aud', ch: '', cl: '' }, loadSeqs()[idx]);
      const save = () => { const a = loadSeqs(); a[idx] = q; saveSeqs(a); };
      const box = document.createElement('div');
      Object.assign(box.style, { width: '100%', display: 'flex', flexDirection: 'column', gap: '8px', alignItems: 'center',
        background: 'rgba(20,20,20,0.93)', borderRadius: '20px', padding: '12px', boxSizing: 'border-box', color: '#fff' });
      box.style.maxHeight = 'calc(100vh - 24px)';
      box.style.maxHeight = 'calc(100dvh - 24px)';   // где dvh не понимают, остаётся строка выше
      // Прокручиваются шаги и итог, кнопки «Назад» и «Выполнить» всегда на виду
      const list = document.createElement('div');
      list.dataset.seqScroll = '1';
      Object.assign(list.style, { width: '100%', minHeight: '0', overflowY: 'auto', overscrollBehavior: 'contain',
        display: 'flex', flexDirection: 'column', gap: '8px', alignItems: 'center' });
      SEQ.forEach(r => {
        const off = seqOff(r.k, q);
        const head = Object.assign(document.createElement('div'), { textContent: r.title });
        const row = document.createElement('div');
        Object.assign(head.style, { fontSize: '13px', opacity: off ? '0.4' : '1' });
        Object.assign(row.style, { display: 'flex', gap: '10px', justifyContent: 'center', flexWrap: 'wrap', opacity: off ? '0.35' : '1' });
        r.opts.forEach(o => {
          const at = r.multi ? (q[r.k] || '').indexOf(o.v) : -1, on = r.multi ? at >= 0 : q[r.k] === o.v;
          const b = mkCircle(o.g, on ? ['#43a047', '#1b5e20'] : GRAY, o.n, () => {
            q[r.k] = !r.multi ? o.v : on ? q[r.k].replace(o.v, '') : (q[r.k] || '') + o.v;   // порядок нажатий = порядок сервисов
            save(); renderSeq(idx);
          });
          if (r.multi && on) {
            const num = Object.assign(document.createElement('span'), { textContent: String(at + 1) });
            Object.assign(num.style, { position: 'absolute', top: '-6px', right: '-6px', background: '#fff', color: '#000',
              borderRadius: '50%', width: '18px', height: '18px', fontSize: '12px', lineHeight: '18px' });
            b.style.position = 'relative'; b.append(num);
          }
          Object.assign(b.style, { width: '46px', height: '46px', border: on ? '3px solid #fff' : '1.5px solid #888' });
          b.setAttribute('aria-pressed', String(on));
          row.append(b);
        });
        list.append(head, row);
      });
      const sum = Object.assign(document.createElement('div'), { textContent: seqText(q) });
      Object.assign(sum.style, { fontSize: '13px', textAlign: 'center' });
      const foot = document.createElement('div');
      Object.assign(foot.style, { display: 'flex', gap: '24px', flexShrink: '0' });
      foot.append(
        mkCircle('back', GRAY, 'Назад', () => renderSeqList()),
        mkCircle('ban', ['#757575', '#212121'], 'Удалить последовательность', () => {
          const a = loadSeqs(); a.splice(idx, 1); saveSeqs(a); renderSeqList();
        }),
        mkCircle('play', ['#ffd54f', '#ff8f00'], 'Выполнить', () => { save(); runSeq(q); }));
      list.append(sum);
      box.append(list, foot);
      pop.append(box);
      list.scrollTop = top;
    }

    const circle = id => { const d = def(id); return mkCircle(d.g, d.c, d.n, d.tap, d.hold || (() => sayHint(d.info))); };
    const small = b => { Object.assign(b.style, { width: '42px', height: '42px', fontSize: '18px' }); return b; };

    // Общий обзор вслух: кнопки по порядку, только видимые
    const overview = L => {
      const vis = id => !L.hidden.includes(id), parts = [];
      for (const e of L.order) {
        if (typeof e === 'string') { if (vis(e)) parts.push(def(e).n); }
        else if (vis(e.f)) { const ch = e.items.filter(vis).map(i => def(i).n); if (ch.length) parts.push(folderInfo(e.f).n + ': ' + ch.join(', ')); }
      }
      return 'Кнопки по порядку. ' + parts.join('. ') + '. Удержание кнопки: подробнее.';
    };

    // Выбор приложения для слота: ряд значков; 📱 — полный список приложений телефона, ✎ — ввести имя пакета, 🚫 — очистить слот
    const chooseApp = (k, pkg, label) => {
      setSlot(k, pkg); if (label) setLabel(pkg, label);
      showToast('✓ Сохранено', 1200); view = ''; renderMain();
    };
    function renderPicker(k) {
      stopTimer(); view = 'pick';
      pop.textContent = '';
      const back = () => { view = ''; renderMain(); };
      const choose = pkg => chooseApp(k, pkg);
      pop.append(small(mkCircle('back', GRAY, 'Назад', back)));
      APPS.forEach(a => pop.append(mkCircle(a.g, a.c, a.n, () => choose(a.pkg))));
      if (installedApps()) pop.append(mkCircle('phone', ['#42a5f5', '#0d47a1'], 'Все приложения телефона', () => renderAllApps(k)));
      pop.append(mkCircle('pencil', ['#b0bec5', '#37474f'], 'Ввести имя пакета', () => {
        const v = (prompt('Имя пакета приложения, например com.snaptube.premium', getSlot(k)) || '').trim();
        if (/^[a-zA-Z]\w*(\.\w+)+$/.test(v)) choose(v); else if (v) showToast('Неверное имя пакета', 1800);
      }));
      if (getSlot(k)) pop.append(mkCircle('ban', ['#757575', '#212121'], 'Очистить кнопку', () => { setSlot(k, ''); back(); }));
    }

    // Полный список приложений телефона с поиском; тап по строке привязывает приложение к кнопке
    function renderAllApps(k) {
      stopTimer(); view = 'pick';
      pop.textContent = '';
      const list = installedApps() || [];
      pop.append(small(mkCircle('back', GRAY, 'Назад', () => renderPicker(k))));
      const box = document.createElement('div');
      Object.assign(box.style, { width: '100%', maxHeight: '55vh', display: 'flex', flexDirection: 'column', gap: '6px',
        background: 'rgba(20,20,20,0.9)', borderRadius: '16px', padding: '10px', boxSizing: 'border-box' });
      const filter = document.createElement('input');
      filter.type = 'text'; filter.placeholder = 'Поиск по названию';
      Object.assign(filter.style, { width: '100%', padding: '8px 10px', borderRadius: '10px', border: '1px solid #666',
        background: '#111', color: '#fff', fontSize: '15px', boxSizing: 'border-box' });
      const scroll = document.createElement('div');
      Object.assign(scroll.style, { overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: '4px' });
      const fill = () => {
        const q = filter.value.trim().toLowerCase();
        scroll.textContent = '';
        list.filter(a => !q || a.n.toLowerCase().includes(q) || a.p.toLowerCase().includes(q)).forEach(a => {
          const row = document.createElement('button');
          row.textContent = a.n;
          Object.assign(row.style, { textAlign: 'left', padding: '10px 12px', borderRadius: '10px', border: 'none',
            background: 'rgba(255,255,255,0.12)', color: '#fff', fontSize: '15px' });
          row.addEventListener('click', e => { e.stopPropagation(); chooseApp(k, a.p, a.n); });
          scroll.append(row);
        });
      };
      filter.addEventListener('input', fill);
      fill();
      box.append(filter, scroll);
      pop.append(box);
    }

    const toggleHidden = id => {
      const L = loadLayout(), i = L.hidden.indexOf(id);
      if (i >= 0) L.hidden.splice(i, 1); else L.hidden.push(id);
      saveLayout(L); renderMain();
    };

    // Бросили кнопку id в точку (x, y): на центр другой кнопки — папка; на край — перед/после неё;
    // на рамку папки — внутрь; на пустое место ряда — в конец (так кнопку достают из папки)
    function dropOn(id, x, y) {
      const el = document.elementFromPoint(x, y);
      if (!el || !pop || !pop.contains(el)) return;
      const L = loadLayout();
      const detach = () => {
        L.order = L.order.filter(e => e !== id);
        L.order.forEach(e => { if (typeof e !== 'string') e.items = e.items.filter(i => i !== id); });
      };
      const tb = el.closest('[data-id]'), tf = el.closest('[data-folder]');
      if (tb && tb.dataset.id === id) return;
      if (tb && BTN_IDS.includes(tb.dataset.id)) {
        const tid = tb.dataset.id, r = tb.getBoundingClientRect(), dx = x - (r.left + r.width / 2);
        detach();
        const top = L.order.indexOf(tid);
        if (top >= 0 && Math.abs(dx) < 14) L.order[top] = { f: 'f' + Date.now(), items: [tid, id] };
        else if (top >= 0) L.order.splice(top + (dx > 0 ? 1 : 0), 0, id);
        else {
          const f = L.order.find(e => typeof e !== 'string' && e.items.includes(tid));
          if (f) f.items.splice(f.items.indexOf(tid) + (dx > 0 ? 1 : 0), 0, id); else L.order.push(id);
        }
      } else if (tf) {
        const f = L.order.find(e => typeof e !== 'string' && e.f === tf.dataset.folder);
        detach();
        if (f) f.items.push(id); else L.order.push(id);
      } else { detach(); L.order.push(id); }
      saveLayout(fixLayout(L)); renderMain();
    }

    // Перетаскивание кружка в режиме правки (сдвиг больше 10 px — это уже не тап)
    function attachDrag(b, id) {
      b.style.touchAction = 'none';
      let sx = 0, sy = 0, drag = false, pid = null, ghost = null, hl = null;
      const mark = el => {
        if (hl) { hl.style.outline = ''; hl = null; }
        const t = el && (el.closest('[data-id]') || el.closest('[data-folder]'));
        if (t && t !== b) { hl = t; hl.style.outline = '3px solid #fff'; }
      };
      b.addEventListener('pointerdown', e => {
        sx = e.clientX; sy = e.clientY; drag = false; pid = e.pointerId;
        try { b.setPointerCapture(pid); } catch {}
      });
      b.addEventListener('pointermove', e => {
        if (pid === null) return;
        if (!drag) {
          if (Math.hypot(e.clientX - sx, e.clientY - sy) < 10) return;
          drag = true; dragMoved = true; navigator.vibrate && navigator.vibrate(30);
          b.style.opacity = '0.4';
          ghost = b.cloneNode(true);
          Object.assign(ghost.style, { position: 'fixed', pointerEvents: 'none', zIndex: '2147483647', margin: '0', opacity: '0.9', outline: '' });
          document.body.appendChild(ghost);
        }
        ghost.style.left = (e.clientX - 27) + 'px';
        ghost.style.top = (e.clientY - 27) + 'px';
        mark(document.elementFromPoint(e.clientX, e.clientY));
      });
      const end = e => {
        if (pid === null) return;
        const wasDrag = drag;
        try { b.releasePointerCapture(pid); } catch {}
        pid = null; drag = false;
        if (hl) { hl.style.outline = ''; hl = null; }
        if (ghost) { ghost.remove(); ghost = null; }
        b.style.opacity = '';
        if (wasDrag) {
          if (e.type === 'pointerup') dropOn(id, e.clientX, e.clientY);
          setTimeout(() => { dragMoved = false; }, 80);   // клик после отпускания не должен скрыть кнопку
        }
      };
      b.addEventListener('pointerup', end);
      b.addEventListener('pointercancel', end);
    }

    // Режим правки: видны все кнопки (скрытые бледные); тап скрывает/показывает; перетаскивание собирает папки
    function renderEdit(L) {
      const hint = document.createElement('div');
      hint.textContent = 'Правка: тап — скрыть или показать, перетащить на кнопку — папка';
      Object.assign(hint.style, { width: '100%', textAlign: 'center', color: '#fff', fontSize: '12px',
        background: 'rgba(0,0,0,0.6)', padding: '6px 10px', borderRadius: '12px', boxSizing: 'border-box' });
      pop.append(hint);
      const dim = (b, id) => { if (L.hidden.includes(id)) { b.style.opacity = '0.35'; b.style.filter = 'grayscale(1)'; } };
      const ec = id => {
        const d = def(id);
        const b = mkCircle(d.g, d.c, d.n, () => toggleHidden(id));
        b.dataset.id = id; dim(b, id); attachDrag(b, id);
        return b;
      };
      for (const e of L.order) {
        if (typeof e === 'string') { pop.append(ec(e)); continue; }
        const w = document.createElement('div');
        w.dataset.folder = e.f;
        Object.assign(w.style, { display: 'flex', alignItems: 'center', gap: '8px', padding: '6px 8px',
          border: '2px dashed rgba(255,255,255,0.7)', borderRadius: '40px', background: 'rgba(0,0,0,0.25)' });
        const mini = mkCircle(folderInfo(e.f).g, folderInfo(e.f).c, folderInfo(e.f).n, () => toggleHidden(e.f));
        Object.assign(mini.style, { width: '36px', height: '36px' });
        dim(mini, e.f);
        w.append(mini);
        e.items.forEach(i => w.append(ec(i)));
        pop.append(w);
      }
      pop.append(
        small(mkCircle('reset', ['#757575', '#212121'], 'Сбросить раскладку', () => { saveLayout(null); renderMain(); })),
        small(mkCircle('check', ['#66bb6a', '#2e7d32'], 'Готово', () => { view = ''; renderMain(); }))
      );
    }

    function renderMain() {
      pop.textContent = '';
      const L = loadLayout(), vis = id => !L.hidden.includes(id);
      if (view) stopTimer();
      if (view === 'edit') { renderEdit(L); return; }
      const folder = view && L.order.find(e => typeof e !== 'string' && e.f === view);
      if (view && !folder) view = '';
      if (folder) {   // открытая папка: «назад» и её кнопки
        pop.append(small(mkCircle('back', GRAY, 'Назад', () => { view = ''; renderMain(); })));
        folder.items.filter(vis).forEach(id => pop.append(circle(id)));
        return;
      }
      for (const e of L.order) {
        if (typeof e === 'string') { if (vis(e)) pop.append(circle(e)); continue; }
        const kids = e.items.filter(vis);
        if (!vis(e.f) || !kids.length) continue;
        const f = folderInfo(e.f);
        pop.append(mkCircle(f.g, f.c, f.n, () => { view = e.f; renderMain(); },
          () => sayHint(f.n + ': ' + kids.map(i => def(i).n).join(', '))));
      }
      pop.append(
        small(mkCircle('speaker', GRAY, 'Что делают кнопки', () => { stopTimer(); sayHint(overview(L)); })),
        small(mkCircle('gear', GRAY, 'Настроить кнопки', () => { view = 'edit'; renderMain(); }))
      );
    }

    renderMain();
    document.body.appendChild(pop);
    if (CFG.shareMenu && !(opts && opts.manual)) popTimer = setTimeout(() => { closePop(); doShare(url, title); }, 1500);
    else armOutside();   // режим «только первое меню» или кнопка ⬇: без таймера, закрывается тапом мимо
  }

  function patchCard(card) {
    if (card.dataset.ytSharePatched) return;
    card.dataset.ytSharePatched = '1';
    card.addEventListener('click', e => {
      if (!CFG.shareOnTap) return;
      const info = getVideoInfo(card); if (!info) return;
      e.preventDefault(); e.stopImmediatePropagation();
      openShare(info, extractInfo(card).title);
    }, true);
  }
  const cardObserver = new MutationObserver(() => {
    document.querySelectorAll(CARD_SELECTORS.join(',')).forEach(patchCard);
    scheduleScan();
  });

  // ── Открытый ролик: кнопка ⬇ открывает то же меню ──────────────────────────
  // По тапу на сам плеер меню не вешаем (он показывает/прячет управление), поэтому на страницах
  // /watch, /shorts/ и /live/ слева внизу появляется отдельный кружок. Ролик берётся из адреса,
  // название — из заголовка страницы (запасной вариант — document.title). Показ следит за сменой
  // страницы без перезагрузки (SPA) и за настройкой watchBtn.
  let watchBtn = null;
  const PAGE_TITLE_SELECTORS = [
    'ytd-reel-video-renderer[is-active] yt-shorts-video-title-view-model h2',
    'ytm-reel-player-header-renderer .reel-player-header-video-title',
    '.slim-video-information-title',
    'ytm-slim-video-metadata-section-renderer h2',
    'h1.ytd-watch-metadata',
    '#title h1',
    'h1',
  ];
  function pageVideo() {
    const p = location.pathname;
    let m = p.match(/^\/shorts\/([^/?#]+)/); if (m) return { id: m[1], short: true };
    m = p.match(/^\/live\/([^/?#]+)/); if (m) return { id: m[1], short: false };
    if (p === '/watch') {
      const v = new URLSearchParams(location.search).get('v');
      if (v) return { id: v, short: false };
    }
    return null;
  }
  function pageTitle() {
    for (const sel of PAGE_TITLE_SELECTORS) {
      const el = document.querySelector(sel);
      const t = el && el.textContent && el.textContent.trim();
      if (t && t.length > 1) return t;
    }
    return document.title.replace(/^\(\d+\)\s*/, '').replace(/\s*[-–—]\s*YouTube\s*$/i, '').trim();
  }
  function createWatchBtn() {
    // left: 56px — правее боковой кнопки «‹», когда включена озвучка ленты; по центру внизу кнопка 📢
    watchBtn = btnBase({ bottom: '14px', left: '56px', width: '48px', height: '48px', borderRadius: '50%', fontSize: '22px', display: 'none' });
    setIcon(watchBtn, 'more', 24);
        watchBtn.addEventListener('click', e => e.stopPropagation());
    bindTaps(watchBtn, () => 'Меню ролика: загрузка и перевод', () => {
      const info = pageVideo(); if (!info) return;
      openShare(info, pageTitle(), { manual: true });
    });
    document.body.appendChild(watchBtn);
  }
  function updateWatchBtn() {
    if (!watchBtn) return;
    const show = !!(CFG.watchBtn && pageVideo());
    watchBtn.style.display = show ? 'flex' : 'none';
    if (!show && pop && !CFG.watchBtn) closePop();
  }

  // ── Положение телефона → конец ленты ───────────────────────────────────────
  // Пока телефон в выбранном положении, прокрутка в конец повторяется (лента дозагружается и
  // уходит дальше). Работает независимо от озвучки; озвучка на это время ставится на паузу.
  // Вибро-сигналы, чтобы не глядя на экран понимать, что происходит:
  //   короткий тик          — подгрузилась новая порция ленты (лента идёт дальше)
  //   три долгих            — Wi-Fi пропал (загрузка остановлена, если включено «Только по Wi-Fi»)
  //   два средних           — лента закончилась (новые ролики не подгружаются)
  //   один короткий на старте — прокрутка началась
  const FLIP_POSES = ['Вверх ногами (портрет)', 'Боком, левый край вниз', 'Боком, правый край вниз', 'Экраном вниз (плашмя)'];
  // Различимые сигналы: короткий тик на каждый шаг прокрутки, длинный — потеря Wi-Fi.
  const VIB = { start: 45, tick: 28, wifiLost: 850, end: [130, 90, 130] };
  let flipT = null, flipLoop = null, flipBlocked = false;
  const CONT_SEL = 'ytm-continuation-item-renderer,ytd-continuation-item-renderer,[class*="continuation-item"]';
  let flipH = 0, flipSame = 0, flipEndSent = false, lastTick = 0, flipNet = null;

  function buzz(pattern) {
    if (!CFG.flipHaptics || !navigator.vibrate) return;
    try { navigator.vibrate(pattern); } catch {}
  }

  // true — Wi-Fi (или проводная сеть), false — сети нет или мобильная, null — тип сети браузер не сообщает
  const netConn = navigator.connection || navigator.mozConnection || navigator.webkitConnection;
  function wifiState() {
    if (!navigator.onLine) return false;
    if (netConn && netConn.type && netConn.type !== 'unknown') return netConn.type === 'wifi' || netConn.type === 'ethernet';
    return null;
  }
  function wifiLost() {
    buzz(VIB.wifiLost);
    showToast('📵 Wi-Fi пропал' + (CFG.flipWifiStop ? ' — загрузка ленты остановлена' : ''), 2500);
  }
  function checkNet() {
    if (!flipLoop) return;
    const now = wifiState();
    const was = flipNet;
    flipNet = now;
    if (was !== false && now === false) {
      wifiLost();
      if (CFG.flipWifiStop) { flipBlocked = true; flipHalt(); }
    }
  }
  if (netConn && netConn.addEventListener) netConn.addEventListener('change', checkNet);
  window.addEventListener('offline', checkNet);

  function flipStep() {
    const h = document.documentElement.scrollHeight;
    const grew = flipH > 0 && h > flipH + 50;
    if (h === flipH) flipSame++; else { flipSame = 0; flipH = h; }
    if (grew) flipEndSent = false;
    checkNet();
    if (!flipLoop) return;
    // Короткий отклик на каждый шаг попытки прокрутки, а не только после подгрузки.
    buzz(VIB.tick);
    if (!grew && flipSame >= 14 && !flipEndSent) {   // ~7 с без роста — лента закончилась
      flipEndSent = true;
      buzz(VIB.end);
      showToast('🏁 Лента закончилась', 1800);
    }
    // Лента не растёт — «встряхиваем»: чуть вверх, затем снова вниз, чтобы сработала подгрузка
    if (flipSame >= 3 && flipSame % 2 === 1) { window.scrollBy(0, -500); return; }
    const c = document.querySelector(CONT_SEL);
    if (c) c.scrollIntoView({ block: 'end', behavior: 'instant' });
    window.scrollTo(0, document.documentElement.scrollHeight);
  }
  function flipStart() {
    flipNet = wifiState();
    if (CFG.flipWifiStop && flipNet === false) {   // без Wi-Fi не начинаем и сообщаем виброй
      flipBlocked = true;
      wifiLost();
      return;
    }
    buzz(VIB.start);
    showToast('⤓ Конец ленты', 1200);
    if (enabled) { speakGen++; clearTimeout(autoTimer); autoTimer = null; clearWD(); synth.cancel(); }
    flipH = 0; flipSame = 0; flipEndSent = false; lastTick = 0;
    flipLoop = setInterval(flipStep, 500);
    flipStep();
  }
  function flipHalt() {
    if (!flipLoop) return;
    clearInterval(flipLoop); flipLoop = null;
    if (enabled && !paused) goTo(findCenterIndex());
  }
  function flipStop() {
    clearTimeout(flipT); flipT = null;
    flipHalt();
  }
  function inFlipPose(e) {
    const b = e.beta, g = e.gamma;
    if (b == null || g == null) return false;
    switch (CFG.flipPose | 0) {
      // Для боковых положений дополнительно требуем почти горизонтальную ориентацию
      // корпуса по beta: перевёрнутый портрет больше не подходит под боковой жест.
      case 1: return g < -70 && Math.abs(b) < 35;              // боком, левый край вниз
      case 2: return g > 70 && Math.abs(b) < 35;               // боком, правый край вниз
      case 3: return Math.abs(b) > 150 && Math.abs(g) < 30;    // экраном вниз, плашмя
      default: return b < -60 && b > -125 && Math.abs(g) < 50; // вверх ногами, портрет
    }
  }
  function onFlip(e) {
    if (!CFG.flipBottom || e.beta == null) { flipBlocked = false; flipStop(); return; }
    if (inFlipPose(e)) {
      if (!flipT && !flipLoop && !flipBlocked) flipT = setTimeout(() => { flipT = null; flipStart(); }, 350);
    } else {
      flipBlocked = false;   // вышли из положения — следующий заход снова проверит Wi-Fi
      flipStop();
    }
  }

  // ── Нижняя панель YouTube: прячем при прокрутке вниз ───────────────────────
  const BAR_SELS = ['ytm-pivot-bar-renderer', '.pivot-bar-renderer', '#pivot-bar', 'ytm-bottom-bar-renderer', 'ytm-mobile-bottom-bar-renderer', '.ytt-bar'];
  function findBar() {
    document.querySelectorAll('ytm-app *, body > *').forEach(el => {
      if (el.classList.contains('ytt-bar')) return;
      if (!/pivot|bottom|nav|tab/i.test(el.tagName + ' ' + (el.getAttribute('class') || '') + ' ' + el.id)) return;
      const r = el.getBoundingClientRect();
      if (r.height < 30 || r.height > 140 || r.width < innerWidth * 0.9 || r.bottom < innerHeight - 2) return;
      if (getComputedStyle(el).position === 'fixed') el.classList.add('ytt-bar');
    });
  }
  function initBar() {
    const st = document.createElement('style');
    st.textContent = BAR_SELS.join(',') + '{transition:transform .25s ease!important}' +
      BAR_SELS.map(s => 'html.ytt-hide ' + s).join(',') + '{transform:translateY(120%)!important}';
    document.head.appendChild(st);
    let lastY = window.scrollY;
    window.addEventListener('scroll', () => {
      if (!CFG.hideBar) return;
      const y = window.scrollY, d = y - lastY;
      if (Math.abs(d) < 6) return;
      document.documentElement.classList.toggle('ytt-hide', d > 0 && y > 60);
      lastY = y;
    }, { passive: true });
    [1500, 4000, 8000].forEach(t => setTimeout(findBar, t));
  }

  // ── Инициализация ──────────────────────────────────────────────────────────
  function init() {
    if (document.getElementById('yt-tts-play')) return;
    createUI();
    createWatchBtn();
    updateWatchBtn();
    registerMenuCommands();
    document.querySelectorAll(CARD_SELECTORS.join(',')).forEach(patchCard);
    cardObserver.observe(document.body, { childList: true, subtree: true });
    window.addEventListener('deviceorientation', onFlip, { passive: true });
    window.addEventListener('scroll', scheduleScan, { passive: true });
    // Смена страницы без перезагрузки: события YouTube (десктоп и мобильный) и «назад/вперёд»
    ['yt-navigate-finish', 'state-navigatefinish', 'popstate'].forEach(ev =>
      window.addEventListener(ev, () => { setTimeout(updateWatchBtn, 150); setTimeout(updateWatchBtn, 900); }, true));
    initBar();
    scheduleScan();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();

  // ── SPA навигация ──────────────────────────────────────────────────────────
  let lastUrl = location.href;
  new MutationObserver(() => {
    if (location.href !== lastUrl) {
      lastUrl = location.href; setTimeout(findBar, 1500);
      scheduleScan();
      updateWatchBtn();
      if (enabled) {
        speakGen++; clearTimeout(autoTimer); autoTimer = null; clearWD();
        synth.cancel(); lastSpokenEl = null;
        if (!paused) waitForCards(() => goTo(findCenterIndex()));
      }
    }
  }).observe(document.body, { childList: true, subtree: true });

})();
