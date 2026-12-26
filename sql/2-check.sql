-- Проверка установки. Запустите после sql/1-setup.sql: в каждой строке «найдено» должно равняться «ожидается».
select 'таблицы (7)' as проверка, count(*) as найдено, 7 as ожидается
  from information_schema.tables where table_schema = 'public'
   and table_name in ('products','bundle_items','orders','order_items','payment_events','entitlements','materials')
union all select 'функции create_order и mark_order_paid', count(*), 2
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname in ('create_order','mark_order_paid')
union all select 'товары: 5 направлений + комплект', count(*), 6 from public.products
union all select 'состав комплекта', count(*), 5 from public.bundle_items
union all select 'колонка orders.checkout_url', count(*), 1
  from information_schema.columns where table_schema = 'public' and table_name = 'orders' and column_name = 'checkout_url'
union all select 'колонка materials.content_html', count(*), 1
  from information_schema.columns where table_schema = 'public' and table_name = 'materials' and column_name = 'content_html'
union all select 'защита строк (RLS) включена на всех 7 таблицах', count(*), 7
  from pg_tables where schemaname = 'public' and rowsecurity
   and tablename in ('products','bundle_items','orders','order_items','payment_events','entitlements','materials')
union all select 'политик чтения на закрытых таблицах (должно быть 0)', count(*), 0
  from pg_policies where schemaname = 'public' and tablename in ('orders','order_items','payment_events','materials')
union all select 'закрытое хранилище materials', count(*), 1
  from storage.buckets where id = 'materials' and not public;

-- Состояние материалов (после загрузки текстов): какие направления опубликованы и какой длины текст.
-- select p.slug, m.version, m.published, length(m.content_html) as символов
--   from public.products p left join public.materials m on m.product_id = p.id where p.kind = 'single' order by p.sort_order;
