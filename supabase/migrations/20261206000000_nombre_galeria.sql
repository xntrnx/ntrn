-- Nombre de la galería para la cabecera, el pie y los títulos de las páginas.
-- Es distinto de artist_name, que es el nombre que se firma en cada certificado.
alter table public.shop_settings
  add column site_name text not null default 'unapausa galería'
  check (length(btrim(site_name)) between 1 and 60);
