-- ============================================================================
-- Novi status „Slaviša vozi" — kao „Poslato" (upisuje `shipped_at`), ali robu
-- vozi naš vozač. Čisto interna oznaka: ne gura se u WooCommerce
-- (`wooStatusForApp` vraća null). Stoji odmah iza „Poslato".
-- ============================================================================

update public.order_statuses set sort_order = 4 where name = 'Isporučeno';
update public.order_statuses set sort_order = 5 where name = 'Otkazano';
update public.order_statuses set sort_order = 6 where name = 'Vraćeno';

insert into public.order_statuses (id, name, sort_order, color) values
  ('00000000-0000-0000-0000-000000000a06'::uuid, 'Slaviša vozi', 3, '#7C3AED')
on conflict (id) do nothing;
