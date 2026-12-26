(function () {
  'use strict';
  var root = document.getElementById('reader-root');
  if (!root) return;
  var KEY = 'capital.session';
  var slug = new URLSearchParams(location.search).get('slug') || '';

  function el(tag, cls, text) { var n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; }
  function getSession() { try { var s = JSON.parse(localStorage.getItem(KEY) || 'null'); return s && s.access_token ? s : null; } catch (e) { return null; } }
  function setSession(s) { try { localStorage.setItem(KEY, JSON.stringify(s)); } catch (e) {} }
  function dropSession() { try { localStorage.removeItem(KEY); } catch (e) {} }
  function message(kind, text, linkHref, linkText) {
    root.textContent = '';
    var box = el('div', 'panel');
    box.appendChild(el('p', 'notice' + (kind === 'error' ? ' notice--error' : ''), text));
    if (linkHref) { var a = el('a', 'btn btn--small', linkText); a.href = linkHref; box.appendChild(a); }
    root.appendChild(box);
  }

  // Текст материала приходит с сервера уже безопасным, но всё равно пропускаем его через белый список тегов и атрибутов.
  var TAGS = { H2: 1, H3: 1, H4: 1, P: 1, UL: 1, OL: 1, LI: 1, HR: 1, EM: 1, STRONG: 1, BR: 1, SPAN: 1, DIV: 1, TABLE: 1, THEAD: 1, TBODY: 1, TR: 1, TH: 1, TD: 1 };
  function clean(node, out) {
    node.childNodes.forEach(function (c) {
      if (c.nodeType === 3) { out.appendChild(document.createTextNode(c.nodeValue)); return; }
      if (c.nodeType !== 1) return;
      if (c.tagName === 'SCRIPT' || c.tagName === 'STYLE') return;
      if (!TAGS[c.tagName]) { clean(c, out); return; }
      var n = document.createElement(c.tagName.toLowerCase());
      var cls = c.getAttribute('class'); if (cls && /^[a-z0-9 -]{1,40}$/.test(cls)) n.className = cls;
      var id = c.getAttribute('id'); if (id && /^s\d{1,4}$/.test(id)) n.id = id;
      clean(c, n); out.appendChild(n);
    });
  }

  function show(m) {
    root.textContent = '';
    var art = el('article', 'mat');
    var head = el('header', 'mat-head');
    head.appendChild(el('p', 'mat-kicker', 'THE CAPITAL'));
    head.appendChild(el('h1', '', m.title));
    art.appendChild(head);
    var parsed = new DOMParser().parseFromString('<body>' + m.html + '</body>', 'text/html');
    var holder = document.createElement('div'); clean(parsed.body, holder);

    var heads = holder.querySelectorAll('h2[id], h3[id]');
    if (heads.length > 3) {
      var det = el('details', 'toc'); det.appendChild(el('summary', '', 'Содержание'));
      var ol = el('ol');
      heads.forEach(function (h) { var li = el('li', h.tagName === 'H3' ? 'toc-3' : ''); var a = el('a', '', h.textContent); a.href = '#' + h.id; li.appendChild(a); ol.appendChild(li); });
      det.appendChild(ol); art.appendChild(det);
    }
    while (holder.firstChild) art.appendChild(holder.firstChild);
    root.appendChild(art);
    document.title = m.title + '. THE CAPITAL';
    if (location.hash) { var t = document.getElementById(location.hash.slice(1)); if (t) t.scrollIntoView(); }
  }

  function load(retried) {
    if (!/^[a-z0-9-]{2,40}$/.test(slug)) { message('error', 'Материал не найден.', 'account.html', 'К моим материалам'); return; }
    var s = getSession();
    if (!s) { message('error', 'Чтобы читать материал, войдите по ссылке из письма.', 'account.html', 'Войти'); return; }
    fetch('/api/material?slug=' + encodeURIComponent(slug), { headers: { Accept: 'application/json', Authorization: 'Bearer ' + s.access_token } })
      .then(function (r) { return r.json().catch(function () { return {}; }).then(function (j) { return { s: r.status, j: j }; }); })
      .then(function (res) {
        if (res.s === 200 && res.j && typeof res.j.html === 'string') { show(res.j); return; }
        if (res.s === 401) {
          if (!retried && s.refresh_token) {
            return fetch('/api/auth/refresh', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ refresh_token: s.refresh_token }) })
              .then(function (rr) { return rr.ok ? rr.json() : null; })
              .then(function (n) { if (n && n.access_token) { setSession({ access_token: n.access_token, refresh_token: n.refresh_token }); load(true); } else { dropSession(); message('error', 'Сессия истекла. Войдите по ссылке из письма.', 'account.html', 'Войти'); } });
          }
          dropSession(); message('error', 'Сессия истекла. Войдите по ссылке из письма.', 'account.html', 'Войти'); return;
        }
        if (res.s === 403) { message('error', 'Этот материал не куплен для вашего email.', 'library.html', 'Перейти в библиотеку'); return; }
        if (res.j && res.j.error === 'NOT_AVAILABLE_YET') { message('error', 'Материал готовится к публикации. Мы сообщим на email, когда он появится.', 'account.html', 'К моим материалам'); return; }
        message('error', 'Не удалось загрузить материал. Попробуйте позже.', 'account.html', 'К моим материалам');
      })
      .catch(function () { message('error', 'Нет соединения. Проверьте интернет и обновите страницу.'); });
  }
  load(false);
})();
