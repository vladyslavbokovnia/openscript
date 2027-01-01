import re
def read(f): return open(f, encoding='utf-8').read()
def sub(s, a, b):
    assert s.count(a) == 1, (a, s.count(a))
    return s.replace(a, b)
m, v = read('menu.user.js'), read('voice-chat.user.js')
body = v.split('// ==/UserScript==\n', 1)[1].strip()
body = sub(body, "(function () {\n  'use strict';\n  if (window.top !== window) return;", "const run = function () {\n  if (window.top !== window) return;")
assert body.endswith('})();')
body = body[:-len('})();')] + '};'
# свои кнопки и режим выбора помечаем, чтобы тап по ним не запускал озвучку страницы
body = sub(body, "badgeEl = document.createElement('div');", "badgeEl = document.createElement('div');\n      badgeEl.setAttribute('data-vc', '');")
body = sub(body, "panel = document.createElement('div');", "panel = document.createElement('div');\n      panel.setAttribute('data-vc', '');")
body = sub(body, "mode = 'from';", "mode = 'from'; pick(true);")
body = sub(body, "mode = 'skip';", "mode = 'skip'; pick(true);")
body = sub(body, "    mode = '';\n    mark(null);", "    mode = '';\n    pick(false);\n    mark(null);")
body = sub(body, "    mode = '';\n    if (m === 'from')", "    mode = '';\n    pick(false);\n    if (m === 'from')")
body = sub(body, "  function mark(el) {", "  function pick(on) { document.documentElement.toggleAttribute('data-vc-pick', on); }\n\n  function mark(el) {")
m = sub(m, "// @version      1.14.1", "// @version      1.15.0")
m = sub(m, "// @grant        GM_info\n", "// @grant        GM_info\n// @grant        GM_setClipboard\n")
m = sub(m, "    if (inEditable(t) || typingNow()) return;       // тап по полю", "    if (document.documentElement.hasAttribute('data-vc-pick') || (t.closest && t.closest('[data-vc]'))) return; // кнопки голосового чата\n    if (inEditable(t) || typingNow()) return;       // тап по полю")
m = m.rstrip('\n') + "\n\n/* ---------- голосовой чат по кнопке пульта (бывший voice-chat) ---------- */\n(() => {\n'use strict';\n" + body + "\nif (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', run);\nelse run();\n})();\n"
head = v.split('// ==/UserScript==\n', 1)[0]
head = re.sub(r'(@version\s+)\S+', r'\g<1>2.0.0', head)
head = re.sub(r'(@description\s+).*', r'\g<1>Перенесён в скрипт menu: этот можно удалить', head)
head = re.sub(r'// @grant.*\n', '', head)
open('menu.user.js', 'w', encoding='utf-8').write(m)
open('voice-chat.user.js', 'w', encoding='utf-8').write(head + '// ==/UserScript==\n')
