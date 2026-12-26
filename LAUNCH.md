# THE CAPITAL: запуск продаж, пошагово

Покупатель платит → USDPAY присылает подписанное уведомление → сервер выдаёт доступ → покупателю приходит письмо со ссылкой → он открывает «Мои материалы» и читает материал прямо на сайте.

## Структура проекта
```
public/      ← сайт (только это видно в интернете): html, styles.css, capital.js, account.js, reader.js, config.js
api/         ← серверная часть (оплата, вход, выдача материалов)
sql/         ← SQL для Supabase (в интернет не публикуется)
materials/   ← тексты платных материалов (в интернет не публикуются, в Git не попадают)
scripts/     ← конвертер текста материала в SQL
tests/       ← проверки (npm test)
```
`vercel.json` отдаёт в интернет только `public/`. Поэтому тексты материалов и SQL нельзя скачать по адресу сайта.

## 1. VS Code: удалить и добавить
**Удалить из вашего проекта:**
- `api/access.js`, `api/create-order.js`, `api/_supabase.js` (`access.js` отдавал чужие покупки по email),
- `schema.sql` и `ARCHITECTURE.md` в корне (вместо них `sql/` и этот файл),
- старые `*.html`, `styles.css`, `capital.js`, `config.js` в корне проекта (новые лежат в `public/`).

**Добавить:** скопируйте всё содержимое папки `the-capital-v2` в корень проекта (папки `public`, `api`, `sql`, `materials`, `scripts`, `tests` и файлы `package.json`, `vercel.json`, `.gitignore`, `.vercelignore`, `LAUNCH.md`). Новый `api/webhook/usdpay.js` заменяет старый (адрес тот же).
Затем в терминале: `npm install`, `npm test` (должно быть 44 из 44).

## 2. SQL (Supabase → SQL Editor)
1. **Только если настоящих покупок ещё нет и хотите начать с чистого листа:** `sql/0-reset-DANGER.sql` (удаляет все таблицы THE CAPITAL).
2. `sql/1-setup.sql`: вставить весь файл, Run. Создаёт всё: таблицы, защиту, функции выдачи доступа, пять направлений и комплект, закрытое хранилище.
3. `sql/2-check.sql`: Run. В каждой строке «найдено» должно равняться «ожидается».
Если Supabase покажет ошибку, пришлите её текст и номер строки.

## 3. Supabase и Vercel
- Supabase → Authentication → URL Configuration: **Site URL** = адрес сайта; в **Redirect URLs** добавьте `https://ВАШ-ДОМЕН/account.html`.
- Authentication → Emails: подключите свой SMTP. Встроенная почта Supabase для продаж не подходит (очень мало писем в час).
- Vercel → Environment Variables: уже есть `SITE_URL`, `SUPABASE_URL`, `SUPABASE_SECRET_KEY`, `USDPAY_SECRET_KEY`, `USDPAY_WEBHOOK_SECRET`; **добавить** `SUPABASE_PUBLISHABLE_KEY` (публикуемый ключ из Project Settings → API Keys). Необязательно: `USDPAY_DEFAULT_NETWORK`, `USDPAY_CHECKOUT_HOSTS`.
- USDPAY (кабинет): адрес уведомлений `https://ВАШ-ДОМЕН/api/webhook/usdpay`, события `invoice.paid` и `invoice.expired`, секрет вебхука = `USDPAY_WEBHOOK_SECRET`.
Ключи не храните в репозитории; если ключ когда-либо попадал в чат или в публичный код, перевыпустите его.

## 4. Материалы
Тексты лежат в `materials/<направление>.txt` (заготовки уже есть). Как оформлять: `materials/ПРИМЕР-ФОРМАТА.txt`.
1. Откройте `materials/foundations.txt`, удалите строку с `[[ЗАПОЛНИТЬ]]`, вставьте текст.
2. `npm run material:foundations`
3. Откройте `materials/foundations.preview.html` в браузере и прочитайте: так увидит читатель.
4. Содержимое `materials/foundations.sql` вставьте в Supabase → SQL Editor → Run.
Остальные: `material:business`, `material:capital`, `material:casefiles`, `material:playbook`. Кнопка «Купить» включается сама, когда материал загружен; комплект включится, когда загружены все пять.
Править позже: меняете `.txt`, снова команда и новый SQL; читатели сразу видят новый текст. Храните свои `.txt` как резервную копию: сайт хранит только готовый HTML в базе.
Отдельные «красивые HTML-страницы» для каждого материала делать не нужно: оформление чтения одно на все (`public/read.html`, `public/styles.css`), а текст подставляется из базы только после проверки покупки.

## 5. Тестовый платёж (обязательно до рекламы)
1. Купите FOUNDATIONS на свой email минимальным платежом.
2. В Supabase: `select event_id, order_id, processed_at, process_error from payment_events order by received_at desc limit 5;`
   Ожидаем: `process_error` пусто, `processed_at` заполнено. Если `unrecognized_event` или `no_invoice_id`: формат уведомления USDPAY отличается от предположения; пришлите строку `payload`, поле допишем.
3. Проверьте: заказ `paid` (`select status from orders order by created_at desc limit 1;`), пришло письмо, ссылка открывает «Мои материалы», «Читать» показывает текст.
4. Зайдите с другого email: вашей покупки он видеть не должен.

## 6. Перед реальными продажами: за вами
- Юридические документы (условия, конфиденциальность, возврат) на `public/legal.html`. Окно покупки уже требует согласия и ссылается на эту страницу.
- Остальные четыре материала.
- Решение по возвратам: оплата в криптовалюте обычно необратима, каждый случай решается вручную.

## 7. Поддержка вручную
Выдать доступ: `select * from mark_order_paid('<id заказа>', <сумма в центах>);` в SQL Editor.
Отозвать: `update entitlements set revoked_at = now() where email = '...' and product_id = (select id from products where slug = '...');`
