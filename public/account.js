(function () {
  'use strict';
  var root = document.getElementById('account-root');
  if (!root) return;
  var KEY = 'capital.session';
  var UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  function el(tag, cls, text) { var n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; }
  function clear(n) { while (n.firstChild) n.removeChild(n.firstChild); }

  // Сессия хранится в localStorage; страницы защищены строгой политикой безопасности (чужие скрипты запрещены).
  function getSession() { try { var s = JSON.parse(localStorage.getItem(KEY) || 'null'); return s && s.access_token ? s : null; } catch (e) { return null; } }
  function setSession(s) { try { localStorage.setItem(KEY, JSON.stringify(s)); } catch (e) {} }
  function dropSession() { try { localStorage.removeItem(KEY); } catch (e) {} }

  // Ссылка из письма возвращает на эту страницу с токенами во фрагменте адреса (#…): сохраняем и сразу убираем из адреса.
  var note = null;
  (function readHash() {
    var h = location.hash.replace(/^#/, '');
    if (!h) return;
    var p = new URLSearchParams(h);
    if (p.get('access_token') && p.get('refresh_token')) {
      setSession({ access_token: p.get('access_token'), refresh_token: p.get('refresh_token') });
      history.replaceState(null, '', location.pathname + location.search);
    } else if (p.get('error') || p.get('error_code')) {
      note = { kind: 'error', text: 'Ссылка для входа недействительна или устарела. Запросите новую.' };
      history.replaceState(null, '', location.pathname + location.search);
    }
  })();

  function api(path, opts, retried) {
    var s = getSession();
    opts = opts || {};
    opts.headers = Object.assign({ Accept: 'application/json' }, opts.headers || {}, s ? { Authorization: 'Bearer ' + s.access_token } : {});
    return fetch(path, opts).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (j) {
        if (r.status === 401 && s && !retried && s.refresh_token) {
          return fetch('/api/auth/refresh', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ refresh_token: s.refresh_token }) })
            .then(function (rr) { return rr.ok ? rr.json() : null; })
            .then(function (n) { if (n && n.access_token) { setSession({ access_token: n.access_token, refresh_token: n.refresh_token }); return api(path, opts, true); } dropSession(); return { status: 401, body: j }; });
        }
        return { status: r.status, body: j };
      });
    });
  }

  function notice(kind, text) { return el('p', 'notice' + (kind === 'error' ? ' notice--error' : kind === 'ok' ? ' notice--ok' : ''), text); }

  function orderPanel(orderId) {
    var box = el('div', 'panel');
    var h = el('h3', '', 'Заказ'); var msg = el('p', '', 'Проверяем статус платежа…');
    box.appendChild(h); box.appendChild(msg);
    var tries = 0, timer = null;
    function tick() {
      fetch('/api/order-status?id=' + encodeURIComponent(orderId), { headers: { Accept: 'application/json' } })
        .then(function (r) { return r.json().catch(function () { return {}; }).then(function (j) { return { ok: r.ok, j: j }; }); })
        .then(function (res) {
          var st = res.ok ? res.j.status : null;
          if (st === 'paid') { h.textContent = 'Оплата подтверждена'; msg.textContent = 'Мы отправили ссылку для входа на email, указанный при заказе. Откройте письмо и перейдите по ссылке: материал появится в списке ниже.'; return; }
          if (st === 'expired') { h.textContent = 'Срок счёта истёк'; msg.textContent = 'Оплата не поступила, деньги не списаны. Вы можете оформить заказ заново в библиотеке.'; return; }
          if (st === 'failed' || st === 'refunded') { h.textContent = 'Заказ не выполнен'; msg.textContent = 'Платёж не прошёл или был возвращён. Если деньги списаны, напишите нам, указав номер заказа: ' + orderId; return; }
          if (res.ok === false && res.j && res.j.error === 'NOT_FOUND') { h.textContent = 'Заказ не найден'; msg.textContent = 'Проверьте ссылку, по которой вы пришли.'; return; }
          h.textContent = 'Ожидаем подтверждение платежа';
          msg.textContent = 'Обычно это занимает несколько минут. Страницу можно закрыть: доступ придёт на email, указанный при заказе.';
          if (++tries < 150) timer = setTimeout(tick, 4000);
          else msg.textContent = 'Подтверждение задерживается. Если вы уже оплатили, доступ придёт на email, указанный при заказе. Номер заказа: ' + orderId;
        })
        .catch(function () { if (++tries < 150) timer = setTimeout(tick, 6000); });
    }
    tick();
    window.addEventListener('pagehide', function () { if (timer) clearTimeout(timer); });
    return box;
  }

  function loginPanel(initialNote) {
    var box = el('div', 'panel');
    box.appendChild(el('h3', '', 'Войти по ссылке из письма'));
    box.appendChild(el('p', '', 'Введите email, на который куплены материалы. Мы отправим ссылку для входа. Пароль не нужен.'));
    var form = el('form'); form.noValidate = true;
    var label = el('label', 'field'); label.appendChild(el('span', '', 'Email'));
    var input = el('input'); input.type = 'email'; input.autocomplete = 'email'; input.required = true; label.appendChild(input);
    var msg = el('p', 'notice'); msg.hidden = true; msg.setAttribute('role', 'status');
    var go = el('button', 'btn', 'Получить ссылку'); go.type = 'submit';
    form.appendChild(label); form.appendChild(go); box.appendChild(form); box.appendChild(msg);
    if (initialNote) { msg.hidden = false; msg.textContent = initialNote; }
    function show(kind, t) { msg.hidden = false; msg.className = 'notice' + (kind === 'error' ? ' notice--error' : kind === 'ok' ? ' notice--ok' : ''); msg.textContent = t; }
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      var email = input.value.trim();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { show('error', 'Введите корректный email.'); input.focus(); return; }
      go.disabled = true;
      fetch('/api/auth/request', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: email }) })
        .then(function (r) { return r.json().catch(function () { return {}; }).then(function (j) { return { s: r.status, j: j }; }); })
        .then(function (res) {
          if (res.s === 200) show('ok', 'Если на этот адрес куплены материалы, мы отправили ссылку для входа. Письмо приходит в течение нескольких минут; проверьте папку «Спам».');
          else if (res.s === 429) show('error', 'Слишком много запросов. Подождите несколько минут и повторите.');
          else show('error', 'Не удалось отправить письмо. Попробуйте позже.');
        })
        .catch(function () { show('error', 'Нет соединения. Проверьте интернет и повторите.'); })
        .then(function () { go.disabled = false; });
    });
    return box;
  }

  function materialsList(me) {
    var wrap = el('div');
    var head = el('div', 'me');
    var who = el('span', '', 'Вы вошли как '); who.appendChild(el('strong', '', me.email));
    var out = el('button', 'btn btn--plain btn--small', 'Выйти'); out.type = 'button';
    out.addEventListener('click', function () { dropSession(); render(); });
    head.appendChild(who); head.appendChild(out); wrap.appendChild(head);

    var ul = el('ul', 'accounts');
    me.materials.forEach(function (m) {
      var li = el('li', 'acct');
      li.appendChild(el('span', 'acct__no', String(m.direction || '')));
      var body = el('div');
      var line = el('p', 'acct__line'); line.appendChild(el('span', 'acct__name', m.title)); body.appendChild(line);
      var act = el('div', 'acct__action');
      if (m.owned && m.available) {
        var a = el('a', 'btn btn--small', 'Читать'); a.href = 'read.html?slug=' + encodeURIComponent(m.slug); act.appendChild(a);
      } else if (m.owned) act.appendChild(el('span', 'status-chip status-chip--owned', 'Куплено. Материал готовится, мы сообщим на email.'));
      else if (m.onSale) { var b = el('button', 'btn btn--small', 'Купить за $2'); b.type = 'button'; b.setAttribute('data-buy', m.slug); act.appendChild(b); }
      else act.appendChild(el('span', 'status-chip', 'Готовится'));
      body.appendChild(act); li.appendChild(body); ul.appendChild(li);
    });
    wrap.appendChild(ul);
    return wrap;
  }

  function render() {
    clear(root);
    if (note) { root.appendChild(notice(note.kind, note.text)); note = null; }
    var order = new URLSearchParams(location.search).get('order');
    if (order && UUID.test(order)) root.appendChild(orderPanel(order));

    if (!getSession()) { root.appendChild(loginPanel()); return; }
    var loading = el('p', '', 'Загружаем ваши материалы…'); root.appendChild(loading);
    api('/api/me').then(function (res) {
      loading.remove();
      if (res.status === 200 && res.body && Array.isArray(res.body.materials)) { root.appendChild(materialsList(res.body)); return; }
      if (res.status === 401) { dropSession(); root.appendChild(loginPanel('Сессия истекла. Получите новую ссылку для входа.')); return; }
      root.appendChild(notice('error', 'Не удалось загрузить материалы. Обновите страницу или попробуйте позже.'));
    }).catch(function () { loading.remove(); root.appendChild(notice('error', 'Нет соединения. Проверьте интернет и обновите страницу.')); });
  }
  render();
})();
