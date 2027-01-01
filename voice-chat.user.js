// ==UserScript==
// @name         voice-chat
// @namespace    https://github.com/vladyslavbokovnia/openscript
// @version      1.7.0
// @description  Разговор с чатом одной кнопкой пульта: диктовка, прочтение текста, отправка, озвучка ответов
// @match        *://*/*
// @run-at       document-idle
// @noframes
// @grant        GM_openInTab
// @grant        GM_setClipboard
// @grant        GM_getValue
// @grant        GM_setValue
// @updateURL    https://raw.githubusercontent.com/vladyslavbokovnia/openscript/main/voice-chat.user.js
// @downloadURL  https://raw.githubusercontent.com/vladyslavbokovnia/openscript/main/voice-chat.user.js
// ==/UserScript==
(function () {
  'use strict';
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

  function blocks() {
    var roots = Array.prototype.slice.call(document.querySelectorAll(ANSWERS));
    // на известных чатах читаем только ответы; всю страницу берём, лишь если разметка сайта не найдена долго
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
    if (!root) return list;
    while (root.parentElement && root.parentElement.closest(ANSWERS)) root = root.parentElement.closest(ANSWERS);
    return list.filter(function (b) { return root.contains(b.el); });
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

  function mark(el) {
    if (picked) picked.style.outline = '';
    picked = el;
    if (el) el.style.outline = '3px solid #f60';
  }

  function buttons(list) {
    if (!panel || !panel.isConnected) {
      panel = document.createElement('div');
      panel.setAttribute('aria-hidden', 'true'); // не озвучивается как ответ
      panel.style.cssText = 'position:fixed;right:8px;bottom:120px;z-index:2147483647;display:flex;flex-direction:column;gap:6px;align-items:flex-end';
      document.body.appendChild(panel);
    }
    panel.textContent = '';
    list.forEach(function (d) {
      var b = document.createElement('button');
      b.type = 'button';
      b.textContent = d[0];
      b.style.cssText = 'background:#000;color:#fff;border:1px solid #fff;border-radius:18px;padding:8px 14px;font:15px sans-serif';
      b.onclick = d[1];
      panel.appendChild(b);
    });
  }
  function showPanel() {
    mode = '';
    mark(null);
    var list = [['▶ Отсюда', function () { mode = 'from'; badge('Коснитесь места, с которого читать'); cancel(); }],
      ['🚫 Исключить', function () { mode = 'skip'; badge('Коснитесь лишнего блока'); cancel(); }]];
    if (skipRules.length) list.push(['↺ Вернуть блок', function () {
      saveRules(skipRules.slice(0, -1));
      badge('Последнее исключение отменено', 3000);
      showPanel();
    }]);
    list.push(['✕', function () { panel.remove(); }]);
    buttons(list);
  }
  function cancel() { buttons([['Отмена', function () { badge('Отменено', 1500); showPanel(); }]]); }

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
    var list = [['🚫 Да', function () {
      var sel = selectorOf(picked);
      mark(null);
      // такое правило не должно съедать сам ответ
      var main = document.querySelector(MAIN);
      if (main && main.closest(sel)) { badge('Это сам ответ, не исключаю', 3000); showPanel(); return; }
      hush();
      saveRules(skipRules.concat(sel));
      badge('Исключено, запомнил для этого сайта', 3000);
      showPanel();
    }]];
    var up = el.parentElement;
    if (up && up !== document.body && !up.matches(ANSWERS)) list.push(['⬆ Шире', function () { confirmSkip(up); }]);
    list.push(['Отмена', function () { badge('Отменено', 1500); showPanel(); }]);
    buttons(list);
  }

  window.addEventListener('click', function (e) {
    if (!mode || (panel && panel.contains(e.target))) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    var m = mode;
    mode = '';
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
    baseline = new Set(blocks().map(function (b) { return b.text; }));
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
})();
