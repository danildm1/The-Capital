(function () {
  'use strict';
  var root = document.documentElement;
  root.classList.add('js');
  var cfg = window.CAPITAL_CONFIG || {};

  // ---------- Мобильное меню ----------
  var btn = document.querySelector('.menu-btn');
  var nav = document.getElementById('site-nav');
  if (btn && nav) {
    var setOpen = function (open) {
      nav.setAttribute('data-open', open ? 'true' : 'false');
      btn.setAttribute('aria-expanded', open ? 'true' : 'false');
      btn.textContent = open ? 'Закрыть' : 'Меню';
    };
    setOpen(false);
    btn.addEventListener('click', function () { setOpen(nav.getAttribute('data-open') !== 'true'); });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && nav.getAttribute('data-open') === 'true') { setOpen(false); btn.focus(); }
    });
    nav.addEventListener('click', function (e) { if (e.target.closest('a')) setOpen(false); });
  }

  function el(tag, cls, text) { var n = document.createElement(tag); if (cls) n.className = cls; if (text) n.textContent = text; return n; }

  // ---------- Каталог: кнопки «Купить» включаются только для того, что реально продаётся ----------
  var catalog = null;
  var NAMES = { foundations: 'THE FOUNDATIONS', business: 'THE BUSINESS', capital: 'THE CAPITAL', casefiles: 'THE CASE FILES', playbook: 'THE PLAYBOOK', all: 'Все пять направлений' };
  var PRICE = { foundations: 2, business: 2, capital: 2, casefiles: 2, playbook: 2, all: 8 };

  function applyCatalog(items) {
    catalog = {};
    items.forEach(function (i) { catalog[i.slug] = i; });
    document.querySelectorAll('[data-buy]').forEach(function (b) {
      var item = catalog[b.getAttribute('data-buy')];
      var available = !!(item && item.available);
      b.disabled = !available;
      b.classList.toggle('is-soon', !available);
      if (!b.hasAttribute('data-label')) b.setAttribute('data-label', b.textContent);
      if (available) b.textContent = b.getAttribute('data-label');
      else b.textContent = b.getAttribute('data-buy') === 'all' ? 'Комплект станет доступен позже' : 'Готовится';
    });
  }

  if (document.querySelector('[data-buy]') && cfg.catalogEndpoint) {
    fetch(cfg.catalogEndpoint, { headers: { Accept: 'application/json' } })
      .then(function (r) { return r.ok ? r.json() : Promise.reject(new Error('catalog')); })
      .then(function (j) { if (j && Array.isArray(j.items)) applyCatalog(j.items); })
      .catch(function () { /* без каталога кнопки остаются как есть: сервер всё равно не продаст недоступное */ });
  }

  // ---------- Окно покупки ----------
  var dialog = null, lastFocus = null;
  var ERRORS = {
    INVALID_EMAIL: 'Введите корректный email.',
    CONSENT_REQUIRED: 'Отметьте согласие с условиями, чтобы продолжить.',
    PRODUCT_NOT_FOUND: 'Этот материал сейчас недоступен.',
    NOT_AVAILABLE_YET: 'Этот материал ещё не опубликован. Купить его пока нельзя, деньги не списаны.',
    ALREADY_OWNED: 'Этот материал уже куплен для этого email. Откройте «Мои материалы».',
    ALREADY_PAID: 'Заказ уже оплачен. Откройте «Мои материалы».',
    TOO_MANY_REQUESTS: 'Слишком много попыток. Подождите немного и повторите.',
    PROVIDER_ERROR: 'Платёжный сервис временно недоступен. Деньги не списаны, попробуйте позже.',
    NOT_CONFIGURED: 'Оплата временно недоступна. Деньги не списаны, попробуйте позже.',
    BAD_ORIGIN: 'Не удалось выполнить запрос с этой страницы. Обновите страницу и повторите.'
  };

  function build() {
    if (dialog) return dialog;
    dialog = document.createElement('dialog');
    dialog.className = 'buy';
    dialog.setAttribute('aria-labelledby', 'buy-title');
    dialog.innerHTML = '<form class="buy__body" novalidate><h2 id="buy-title"></h2><div class="buy__content"></div><p class="buy__error" role="alert"></p><div class="buy__actions"></div></form>';
    document.body.appendChild(dialog);
    dialog.addEventListener('close', function () { if (lastFocus && lastFocus.focus) lastFocus.focus(); });
    dialog.addEventListener('click', function (e) { if (e.target === dialog) dialog.close(); });
    dialog.querySelector('form').addEventListener('submit', function (e) { e.preventDefault(); });
    return dialog;
  }

  function open(slug, trigger) {
    if (!NAMES[slug]) return;
    lastFocus = trigger;
    var d = build();
    var title = d.querySelector('#buy-title'), content = d.querySelector('.buy__content');
    var err = d.querySelector('.buy__error'), actions = d.querySelector('.buy__actions');
    content.textContent = ''; actions.textContent = ''; err.textContent = '';
    title.textContent = 'Оформление заказа';

    var row = el('div', 'buy__item');
    row.appendChild(el('span', '', NAMES[slug]));
    var cents = catalog && catalog[slug] ? catalog[slug].priceCents / 100 : PRICE[slug];
    row.appendChild(el('span', '', '$' + cents));
    content.appendChild(row);
    content.appendChild(el('p', '', 'Оплата в USDT через платёжный сервис USDPAY. Доступ придёт на указанный email и откроется в разделе «Мои материалы» после подтверждения платежа.'));

    var label = el('label', '', 'Email'); label.setAttribute('for', 'buy-email');
    var input = el('input'); input.type = 'email'; input.id = 'buy-email'; input.autocomplete = 'email'; input.required = true;
    content.appendChild(label); content.appendChild(input);

    var wrap = el('label', 'check');
    var cb = el('input'); cb.type = 'checkbox'; cb.id = 'buy-consent';
    var txt = el('span', '', 'Я ознакомился с ');
    var link = el('a', '', 'условиями'); link.href = 'legal.html#conditions'; link.target = '_blank'; link.rel = 'noopener';
    txt.appendChild(link); txt.appendChild(document.createTextNode(' и согласен с ними.'));
    wrap.appendChild(cb); wrap.appendChild(txt); content.appendChild(wrap);

    var go = el('button', 'btn btn--small', 'Перейти к оплате'); go.type = 'button';
    var close = el('button', 'btn btn--plain btn--small', 'Закрыть'); close.type = 'button';
    close.addEventListener('click', function () { d.close(); });
    go.addEventListener('click', function () { checkout(slug, input, cb, err, go); });
    actions.appendChild(go); actions.appendChild(close);
    if (typeof d.showModal === 'function') d.showModal(); else d.setAttribute('open', '');
    input.focus();
  }

  function checkout(slug, input, cb, err, go) {
    var email = (input.value || '').trim();
    err.textContent = '';
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { err.textContent = ERRORS.INVALID_EMAIL; input.focus(); return; }
    if (!cb.checked) { err.textContent = ERRORS.CONSENT_REQUIRED; cb.focus(); return; }
    go.disabled = true; go.textContent = 'Создаём счёт…';
    fetch(cfg.checkoutEndpoint, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ items: [slug], email: email, consent: true })
    }).then(function (r) { return r.json().catch(function () { return {}; }).then(function (j) { return { ok: r.ok, body: j }; }); })
      .then(function (res) {
        if (res.ok && res.body && typeof res.body.url === 'string' && /^https:\/\//.test(res.body.url)) { window.location.assign(res.body.url); return; }
        throw { code: res.body && res.body.error };
      })
      .catch(function (e) {
        err.textContent = (e && ERRORS[e.code]) || 'Не удалось создать заказ. Деньги не списаны, попробуйте ещё раз.';
        go.disabled = false; go.textContent = 'Перейти к оплате';
      });
  }

  document.addEventListener('click', function (e) {
    var t = e.target.closest('[data-buy]');
    if (!t || t.disabled) return;
    e.preventDefault();
    open(t.getAttribute('data-buy'), t);
  });
})();
