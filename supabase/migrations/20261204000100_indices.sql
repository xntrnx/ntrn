-- Índices para las llaves foráneas que no tenían uno (aviso de rendimiento de Supabase).
create index certificates_public_key_idx on public.certificates (public_key);
create index orders_address_idx on public.orders (address_id);
create index orders_certificate_idx on public.orders (certificate_id);
create index ownership_events_order_idx on public.ownership_events (order_id);
