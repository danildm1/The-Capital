-- ОПАСНО: удаляет ВСЕ таблицы THE CAPITAL вместе с заказами, платежами, доступами и текстами материалов.
-- Запускайте только если настоящих покупок ещё не было и вы хотите начать с чистого листа.
-- После него запустите sql/1-setup.sql. Пользователей Supabase Auth и ваши другие проекты это не затрагивает.

drop function if exists public.create_order(citext, text[], text);
drop function if exists public.mark_order_paid(uuid, integer);
drop table if exists public.entitlements, public.payment_events, public.order_items, public.orders,
  public.materials, public.bundle_items, public.products cascade;
