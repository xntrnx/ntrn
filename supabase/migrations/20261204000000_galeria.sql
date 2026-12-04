-- Galería: catálogo, compradores, pedidos, envíos y certificados de autenticidad.
--
-- Reglas que esta base de datos garantiza por sí misma (no dependen de la página):
--   * Una obra única no puede venderse dos veces: un solo pedido vivo por obra.
--   * El precio lo fija el administrador al publicar; el cobro siempre usa el de la base.
--   * Una obra solo se publica con 5 fotos de la pieza física, precio, medidas de
--     empaque y un certificado firmado que coincide con su ficha.
--   * Los compradores solo ven sus propios datos. El registro público muestra la
--     historia de propiedad sin datos personales.
--   * Cambios de estado de obras y pedidos solo ocurren a través de las funciones
--     de este archivo, nunca escribiendo la tabla directamente.

create extension if not exists pgcrypto with schema extensions;

-- ---------------------------------------------------------------------------
-- Tipos
-- ---------------------------------------------------------------------------

create type public.work_status as enum ('draft', 'available', 'reserved', 'sold', 'not_for_sale');
create type public.order_status as enum (
  'pending_payment',   -- sesión de Stripe abierta
  'awaiting_payment',  -- pago diferido (p. ej. OXXO) en espera
  'paid',              -- pagado, guía por generar
  'label_failed',      -- pagado, la guía falló: el administrador reintenta
  'label_created',     -- guía generada, falta entregar a la paquetería
  'shipped',           -- en camino
  'delivered',         -- entregado
  'expired',           -- la sesión de pago venció sin pagar
  'cancelled',         -- cancelado antes de pagar
  'refunded'           -- reembolsado
);
create type public.photo_kind as enum ('front', 'back', 'signature', 'detail', 'side', 'extra');
create type public.key_status as enum ('active', 'retired', 'revoked');

-- ---------------------------------------------------------------------------
-- Ajustes
-- ---------------------------------------------------------------------------

-- Datos públicos del sitio (una sola fila).
create table public.shop_settings (
  id boolean primary key default true check (id),
  artist_name text not null default '',
  tagline text not null default '',
  statement text not null default '',
  contact_email text not null default '',
  contact_phone text not null default '',
  instagram text not null default '',
  location text not null default '',
  site_url text not null default '',
  id_prefix text not null default 'OBRA' check (id_prefix ~ '^[A-Z0-9]{1,8}$'),
  updated_at timestamptz not null default now()
);
insert into public.shop_settings default values;

-- Origen y reglas de envío: solo el administrador.
create table public.shipping_settings (
  id boolean primary key default true check (id),
  origin_name text not null default '',
  origin_company text not null default '',
  origin_phone text not null default '',
  origin_email text not null default '',
  origin_street text not null default '',
  origin_number text not null default '',
  origin_district text not null default '',
  origin_city text not null default '',
  origin_state text not null default '',
  origin_postal_code text not null default '',
  origin_reference text not null default '',
  carrier text not null default 'estafeta',
  preferred_service text not null default 'express',
  insure boolean not null default true,
  packaging_fee_mxn integer not null default 0 check (packaging_fee_mxn between 0 and 1000000),
  updated_at timestamptz not null default now()
);
insert into public.shipping_settings default values;

-- ---------------------------------------------------------------------------
-- Usuarios
-- ---------------------------------------------------------------------------

create table public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  email text not null default '',
  full_name text not null default '' check (length(full_name) <= 120),
  phone text not null default '' check (length(phone) <= 25),
  -- Nombre que aparece en la historia pública de propiedad, solo si el
  -- comprador lo autoriza. Si no, aparece "Colección privada, <ciudad>".
  public_name text not null default '' check (length(public_name) <= 120),
  show_in_provenance boolean not null default false,
  is_admin boolean not null default false,
  privacy_accepted_at timestamptz,
  created_at timestamptz not null default now()
);

create function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.profiles (id, email, full_name, phone, privacy_accepted_at)
  values (
    new.id,
    coalesce(new.email, ''),
    left(coalesce(new.raw_user_meta_data ->> 'full_name', ''), 120),
    left(coalesce(new.raw_user_meta_data ->> 'phone', ''), 25),
    case when (new.raw_user_meta_data ->> 'privacy_accepted') = 'true' then now() end
  );
  return new;
end $$;

create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_user();

create function public.is_admin() returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((select p.is_admin from public.profiles p where p.id = (select auth.uid())), false)
$$;

-- Verdadero solo para las funciones de servidor (llave secreta). Se basa en
-- el rol que la API fijó para la sesión (SET ROLE) o en el del token, nunca en
-- current_user: dentro de una función security definer current_user siempre
-- es el dueño de la función.
create function public.is_service() returns boolean
language sql stable set search_path = '' as $$
  select coalesce(current_setting('role', true), '') = 'service_role'
      or coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role', '') = 'service_role'
$$;

create table public.addresses (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  recipient text not null check (length(recipient) between 3 and 120),
  phone text not null check (phone ~ '^\+?[0-9 ()-]{10,20}$'),
  street text not null check (length(street) between 2 and 120),
  number text not null check (length(number) between 1 and 20),
  interior text not null default '' check (length(interior) <= 20),
  district text not null check (length(district) between 2 and 120),
  city text not null check (length(city) between 2 and 120),
  state text not null check (state in (
    'AG','BC','BS','CM','CS','CH','CX','CO','CL','DG','GT','GR','HG','JA','MI','MO',
    'EM','NA','NL','OA','PU','QT','QR','SL','SI','SO','TB','TM','TL','VE','YU','ZA')),
  postal_code text not null check (postal_code ~ '^[0-9]{5}$'),
  reference text not null default '' check (length(reference) <= 200),
  validated_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);
create index addresses_user_idx on public.addresses (user_id);

-- ---------------------------------------------------------------------------
-- Obras
-- ---------------------------------------------------------------------------

create table public.works (
  id text primary key check (id ~ '^[A-Z0-9][A-Z0-9-]{2,31}$'),
  title text not null check (length(title) between 1 and 200),
  year text not null default '' check (length(year) <= 20),
  medium text not null default '' check (length(medium) <= 200),
  dimensions text not null default '' check (length(dimensions) <= 200),
  edition text not null default 'Obra única' check (length(edition) <= 100),
  description text not null default '' check (length(description) <= 4000),
  price_mxn integer check (price_mxn between 1 and 100000000),
  status public.work_status not null default 'draft',
  -- Paquete ya embalado, para cotizar el envío.
  weight_kg numeric(7, 2) check (weight_kg > 0 and weight_kg <= 500),
  length_cm integer check (length_cm between 1 and 400),
  width_cm integer check (width_cm between 1 and 400),
  height_cm integer check (height_cm between 1 and 400),
  -- Versión digital (archivo privado; se entrega al propietario).
  digital_name text,
  digital_sha256 text check (digital_sha256 ~ '^[a-f0-9]{64}$'),
  digital_bytes bigint check (digital_bytes > 0),
  digital_type text,
  -- Quién posee la obra hoy (texto público). El usuario está en work_private.
  holder_label text not null default '',
  sort_order integer not null default 0,
  published_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Datos de la obra que no son públicos.
create table public.work_private (
  work_id text primary key references public.works (id) on delete cascade,
  digital_path text,
  holder_user_id uuid references public.profiles (id) on delete set null
);
create index work_private_holder_idx on public.work_private (holder_user_id);

create table public.work_photos (
  id uuid primary key default gen_random_uuid(),
  work_id text not null references public.works (id) on delete cascade,
  kind public.photo_kind not null,
  path text not null unique check (path ~ '^[A-Z0-9-]+/[a-z]+-[a-f0-9]{12}\.(jpg|png|webp)$'),
  sha256 text not null check (sha256 ~ '^[a-f0-9]{64}$'),
  width integer,
  height integer,
  position integer not null default 0,
  created_at timestamptz not null default now()
);
create unique index work_photos_one_per_kind on public.work_photos (work_id, kind) where kind <> 'extra';
create index work_photos_work_idx on public.work_photos (work_id);

-- Historia de propiedad (pública). Las ventas las escribe el sistema.
create table public.ownership_events (
  id bigint generated always as identity primary key,
  work_id text not null references public.works (id) on delete cascade,
  happened_on date not null,
  event text not null check (length(event) between 3 and 300),
  kind text not null default 'note' check (kind in ('created', 'sale', 'transfer', 'note')),
  order_id uuid,
  voided boolean not null default false,
  created_at timestamptz not null default now()
);
create index ownership_events_work_idx on public.ownership_events (work_id);

-- ---------------------------------------------------------------------------
-- Llaves y certificados
-- ---------------------------------------------------------------------------

create table public.signing_keys (
  public_key text primary key check (public_key ~ '^[A-Za-z0-9+/]{43}=$'),
  fingerprint text not null unique check (fingerprint ~ '^[a-f0-9]{64}$'),
  status public.key_status not null default 'active',
  created_at timestamptz not null default now(),
  revoked_at timestamptz
);
create unique index signing_keys_one_active on public.signing_keys (status) where status = 'active';

create table public.certificates (
  id uuid primary key default gen_random_uuid(),
  work_id text not null references public.works (id) on delete restrict,
  revision integer not null check (revision > 0),
  -- Código único del certificado: va en el QR.
  code text not null unique check (code ~ '^[a-f0-9]{16}$'),
  -- { certificate, signature } tal como se firmó.
  record jsonb not null,
  -- Huella: SHA-256 del registro firmado en forma canónica. Es lo que se
  -- sella en Bitcoin con OpenTimestamps.
  fingerprint text not null unique check (fingerprint ~ '^[a-f0-9]{64}$'),
  public_key text not null references public.signing_keys (public_key),
  holder_label text not null,
  issued_on date not null,
  ots_proof text,
  ots_status text not null default 'none' check (ots_status in ('none', 'pending', 'confirmed', 'failed')),
  ots_block integer,
  ots_block_time timestamptz,
  ots_checked_at timestamptz,
  created_at timestamptz not null default now(),
  unique (work_id, revision)
);

-- ---------------------------------------------------------------------------
-- Pedidos
-- ---------------------------------------------------------------------------

create table public.orders (
  id uuid primary key default gen_random_uuid(),
  number bigint generated always as identity unique,
  work_id text not null references public.works (id) on delete restrict,
  buyer_id uuid not null references public.profiles (id) on delete restrict,
  buyer_name text not null,
  buyer_email text not null,
  buyer_phone text not null,
  address_id uuid references public.addresses (id) on delete set null,
  ship_to jsonb not null,
  price_mxn integer not null check (price_mxn > 0),
  shipping_mxn integer not null check (shipping_mxn >= 0),
  total_mxn integer generated always as (price_mxn + shipping_mxn) stored,
  carrier text not null,
  service text not null,
  service_label text not null default '',
  insured boolean not null,
  status public.order_status not null default 'pending_payment',
  stripe_session_id text unique,
  stripe_payment_intent text,
  expires_at timestamptz not null,
  paid_at timestamptz,
  tracking_number text,
  track_url text,
  label_path text,
  label_cost_mxn numeric(10, 2),
  label_error text,
  label_attempted_at timestamptz,
  tracking_status text,
  tracking_checked_at timestamptz,
  shipped_at timestamptz,
  delivered_at timestamptz,
  closed_at timestamptz,
  refund_id text,
  certificate_id uuid references public.certificates (id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
-- Una obra única: un solo pedido vivo por obra.
create unique index orders_one_live_per_work on public.orders (work_id)
  where status not in ('expired', 'cancelled', 'refunded');
create index orders_buyer_idx on public.orders (buyer_id);
create index orders_status_idx on public.orders (status);

alter table public.ownership_events
  add constraint ownership_events_order_fk foreign key (order_id) references public.orders (id) on delete set null;

create table public.order_events (
  id bigint generated always as identity primary key,
  order_id uuid not null references public.orders (id) on delete cascade,
  status public.order_status not null,
  note text not null default '',
  created_at timestamptz not null default now()
);
create index order_events_order_idx on public.order_events (order_id);

-- ---------------------------------------------------------------------------
-- Disparadores
-- ---------------------------------------------------------------------------

create function public.touch_updated_at() returns trigger
language plpgsql set search_path = '' as $$
begin new.updated_at := now(); return new; end $$;

create trigger works_touch before update on public.works for each row execute function public.touch_updated_at();
create trigger orders_touch before update on public.orders for each row execute function public.touch_updated_at();
create trigger shop_settings_touch before update on public.shop_settings for each row execute function public.touch_updated_at();
create trigger shipping_settings_touch before update on public.shipping_settings for each row execute function public.touch_updated_at();

create function public.new_work_private() returns trigger
language plpgsql security definer set search_path = '' as $$
begin insert into public.work_private (work_id) values (new.id); return new; end $$;
create trigger works_private after insert on public.works for each row execute function public.new_work_private();

-- El estado de una obra, su poseedor y su precio (mientras está apartada o
-- vendida) solo cambian dentro de las funciones de este archivo.
create function public.guard_work_update() returns trigger
language plpgsql set search_path = '' as $$
begin
  if coalesce(current_setting('ntrn.internal', true), '') = 'on' then
    return new;
  end if;
  if new.status is distinct from old.status then
    raise exception 'El estado de una obra se cambia con publish_work / set_work_status.';
  end if;
  if new.holder_label is distinct from old.holder_label then
    raise exception 'El poseedor de una obra se cambia con record_transfer.';
  end if;
  if new.id is distinct from old.id then
    raise exception 'El ID de una obra no se puede cambiar.';
  end if;
  if old.status in ('reserved', 'sold') and new.price_mxn is distinct from old.price_mxn then
    raise exception 'No se puede cambiar el precio de una obra apartada o vendida.';
  end if;
  return new;
end $$;
create trigger works_guard before update on public.works for each row execute function public.guard_work_update();

create function public.guard_work_insert() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.status <> 'draft' then raise exception 'Una obra nueva empieza como borrador.'; end if;
  if new.holder_label <> '' then raise exception 'El poseedor se asigna con el sistema.'; end if;
  return new;
end $$;
create trigger works_guard_insert before insert on public.works for each row execute function public.guard_work_insert();

-- Las fotos de una obra apartada o vendida no se tocan.
create function public.guard_photos() returns trigger
language plpgsql set search_path = '' as $$
declare st public.work_status;
begin
  select status into st from public.works where id = coalesce(new.work_id, old.work_id);
  if st in ('reserved', 'sold') then
    raise exception 'No se pueden cambiar las fotos de una obra apartada o vendida.';
  end if;
  return coalesce(new, old);
end $$;
create trigger work_photos_guard before insert or update or delete on public.work_photos
  for each row execute function public.guard_photos();

-- ---------------------------------------------------------------------------
-- Certificados: borrador, sincronía y emisión
-- ---------------------------------------------------------------------------

-- Cuerpo del siguiente certificado de una obra, construido con los datos de
-- la base. El administrador lo firma en su navegador; la función de servidor
-- lo vuelve a construir y exige que coincida campo por campo.
create function public.certificate_draft(p_work text) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  w public.works;
  s public.shop_settings;
  cur public.certificates;
begin
  if not (public.is_admin() or public.is_service()) then
    raise exception 'Solo el administrador.' using errcode = '42501';
  end if;
  select * into w from public.works where id = p_work;
  if not found then raise exception 'No existe la obra %.', p_work; end if;
  select * into s from public.shop_settings;
  if s.artist_name = '' then raise exception 'Escribe el nombre del artista en Ajustes.'; end if;
  select * into cur from public.certificates where work_id = p_work order by revision desc limit 1;

  return jsonb_build_object(
    'schema', 'ntrn.certificate/2',
    'id', w.id,
    'artist', s.artist_name,
    'title', w.title,
    'year', w.year,
    'medium', w.medium,
    'dimensions', w.dimensions,
    'edition', w.edition,
    'description', w.description,
    'images', coalesce((
      select jsonb_agg(jsonb_build_object('kind', p.kind, 'src', p.path, 'sha256', p.sha256)
                       order by p.position, p.created_at)
      from public.work_photos p where p.work_id = w.id), '[]'::jsonb),
    'digital', case when w.digital_sha256 is null then null else jsonb_build_object(
      'name', w.digital_name, 'sha256', w.digital_sha256, 'bytes', w.digital_bytes) end,
    'holder', coalesce(nullif(w.holder_label, ''), s.artist_name),
    'provenance', coalesce((
      select jsonb_agg(jsonb_build_object('date', to_char(e.happened_on, 'YYYY-MM-DD'), 'event', e.event)
                       order by e.happened_on, e.id)
      from public.ownership_events e where e.work_id = w.id and not e.voided), '[]'::jsonb),
    'revision', coalesce(cur.revision, 0) + 1,
    'supersedes', cur.fingerprint,
    'issued', to_char((now() at time zone 'America/Mexico_City')::date, 'YYYY-MM-DD'),
    'code', encode(extensions.gen_random_bytes(8), 'hex')
  );
end $$;

-- ¿El certificado vigente describe la obra tal como está hoy?
create function public.certificate_in_sync(p_work text) returns boolean
language plpgsql volatile security definer set search_path = '' as $$
declare d jsonb; c jsonb;
begin
  if not (public.is_admin() or public.is_service()) then
    raise exception 'Solo el administrador.' using errcode = '42501';
  end if;
  select record -> 'certificate' into c from public.certificates
    where work_id = p_work order by revision desc limit 1;
  if c is null then return false; end if;
  d := public.certificate_draft(p_work);
  return (d - 'revision' - 'supersedes' - 'issued' - 'code')
       = (c - 'revision' - 'supersedes' - 'issued' - 'code');
end $$;

-- Guarda un certificado ya verificado por la función de servidor.
create function public.insert_certificate(
  p_work text, p_record jsonb, p_fingerprint text, p_public_key text
) returns public.certificates
language plpgsql security definer set search_path = '' as $$
declare
  c jsonb := p_record -> 'certificate';
  cur public.certificates;
  row public.certificates;
begin
  if not public.is_service() then raise exception 'Solo el servidor.' using errcode = '42501'; end if;
  select * into cur from public.certificates where work_id = p_work order by revision desc limit 1 for update;
  if (c ->> 'revision')::int <> coalesce(cur.revision, 0) + 1 then
    raise exception 'Revisión fuera de orden.';
  end if;
  if (c ->> 'supersedes') is distinct from cur.fingerprint then
    raise exception 'El certificado no reemplaza a la revisión vigente.';
  end if;
  insert into public.certificates (work_id, revision, code, record, fingerprint, public_key, holder_label, issued_on)
  values (p_work, (c ->> 'revision')::int, c ->> 'code', p_record, p_fingerprint, p_public_key,
          c ->> 'holder', (c ->> 'issued')::date)
  returning * into row;
  -- Si la obra se vendió y el comprador esperaba su certificado, se lo asigna.
  update public.orders o set certificate_id = row.id
   where o.work_id = p_work and o.certificate_id is null
     and o.status in ('paid', 'label_failed', 'label_created', 'shipped', 'delivered');
  return row;
end $$;

-- ---------------------------------------------------------------------------
-- Publicación
-- ---------------------------------------------------------------------------

create function public.publish_check(p_work text) returns text[]
language plpgsql volatile security definer set search_path = '' as $$
declare
  w public.works;
  ship public.shipping_settings;
  missing text[] := '{}';
  k public.photo_kind;
begin
  if not (public.is_admin() or public.is_service()) then
    raise exception 'Solo el administrador.' using errcode = '42501';
  end if;
  select * into w from public.works where id = p_work;
  if not found then raise exception 'No existe la obra %.', p_work; end if;
  foreach k in array array['front', 'back', 'signature', 'detail', 'side']::public.photo_kind[] loop
    if not exists (select 1 from public.work_photos where work_id = p_work and kind = k) then
      missing := missing || ('Foto: ' || k::text);
    end if;
  end loop;
  if w.price_mxn is null then missing := missing || 'Precio'::text; end if;
  if w.weight_kg is null or w.length_cm is null or w.width_cm is null or w.height_cm is null then
    missing := missing || 'Peso y medidas del paquete'::text;
  end if;
  select * into ship from public.shipping_settings;
  if ship.origin_postal_code = '' or ship.origin_street = '' or ship.origin_number = ''
     or ship.origin_state = '' or ship.origin_phone = '' or ship.origin_name = '' then
    missing := missing || 'Dirección de origen de los envíos (Ajustes)'::text;
  end if;
  if not public.certificate_in_sync(p_work) then
    missing := missing || 'Certificado firmado y al día'::text;
  end if;
  return missing;
end $$;

create function public.set_work_status(p_work text, p_status public.work_status) returns public.works
language plpgsql security definer set search_path = '' as $$
declare w public.works; missing text[];
begin
  if not public.is_admin() then raise exception 'Solo el administrador.' using errcode = '42501'; end if;
  select * into w from public.works where id = p_work for update;
  if not found then raise exception 'No existe la obra %.', p_work; end if;
  if w.status in ('reserved', 'sold') then
    raise exception 'La obra tiene un pedido en curso o ya se vendió.';
  end if;
  if p_status not in ('draft', 'available', 'not_for_sale') then
    raise exception 'Estado no permitido.';
  end if;
  if p_status = 'available' then
    missing := public.publish_check(p_work);
    if cardinality(missing) > 0 then
      raise exception 'Falta para publicar: %', array_to_string(missing, ', ');
    end if;
  end if;
  perform set_config('ntrn.internal', 'on', true);
  update public.works
     set status = p_status,
         published_at = case when p_status = 'available' then coalesce(published_at, now()) else published_at end
   where id = p_work returning * into w;
  perform set_config('ntrn.internal', 'off', true);
  return w;
end $$;

-- Registra que la obra cambió de manos fuera del sitio (reventa entre
-- coleccionistas). p_user es opcional: si el nuevo dueño tiene cuenta, verá
-- la obra y su certificado en su perfil.
create function public.record_transfer(
  p_work text, p_label text, p_user_email text, p_date date, p_event text
) returns public.works
language plpgsql security definer set search_path = '' as $$
declare w public.works; uid uuid;
begin
  if not public.is_admin() then raise exception 'Solo el administrador.' using errcode = '42501'; end if;
  select * into w from public.works where id = p_work for update;
  if not found then raise exception 'No existe la obra %.', p_work; end if;
  if w.status = 'reserved' then raise exception 'La obra tiene un pedido en curso.'; end if;
  if coalesce(p_label, '') = '' then raise exception 'Escribe cómo aparece el nuevo poseedor.'; end if;
  if coalesce(p_user_email, '') <> '' then
    select id into uid from public.profiles where lower(email) = lower(p_user_email);
    if uid is null then raise exception 'No hay una cuenta con el correo %.', p_user_email; end if;
  end if;
  insert into public.ownership_events (work_id, happened_on, event, kind)
  values (p_work, coalesce(p_date, current_date), p_event, 'transfer');
  update public.work_private set holder_user_id = uid where work_id = p_work;
  perform set_config('ntrn.internal', 'on', true);
  update public.works set holder_label = p_label,
         status = case when status = 'available' then 'sold'::public.work_status else status end
   where id = p_work returning * into w;
  perform set_config('ntrn.internal', 'off', true);
  return w;
end $$;

-- ---------------------------------------------------------------------------
-- Pedidos: transiciones (solo desde las funciones de servidor)
-- ---------------------------------------------------------------------------

create function public.log_order(p_order uuid, p_status public.order_status, p_note text)
returns void language sql security definer set search_path = '' as $$
  insert into public.order_events (order_id, status, note) values (p_order, p_status, coalesce(p_note, ''));
$$;

-- Aparta la obra y crea el pedido. Falla si la obra ya no está disponible.
create function public.create_order(
  p_buyer uuid, p_work text, p_address uuid, p_shipping_mxn integer,
  p_carrier text, p_service text, p_service_label text, p_insured boolean, p_expires timestamptz
) returns public.orders
language plpgsql security definer set search_path = '' as $$
declare
  w public.works;
  p public.profiles;
  a public.addresses;
  o public.orders;
begin
  if not public.is_service() then raise exception 'Solo el servidor.' using errcode = '42501'; end if;
  select * into w from public.works where id = p_work for update;
  if not found or w.status <> 'available' then
    raise exception 'OBRA_NO_DISPONIBLE';
  end if;
  if w.price_mxn is null then raise exception 'OBRA_SIN_PRECIO'; end if;
  if not public.certificate_in_sync(p_work) then raise exception 'CERTIFICADO_DESACTUALIZADO'; end if;
  select * into p from public.profiles where id = p_buyer;
  if p.full_name = '' or p.phone = '' then raise exception 'PERFIL_INCOMPLETO'; end if;
  if p.privacy_accepted_at is null then raise exception 'AVISO_NO_ACEPTADO'; end if;
  select * into a from public.addresses where id = p_address and user_id = p_buyer;
  if not found then raise exception 'DIRECCION_INVALIDA'; end if;

  insert into public.orders (work_id, buyer_id, buyer_name, buyer_email, buyer_phone, address_id, ship_to,
                             price_mxn, shipping_mxn, carrier, service, service_label, insured, expires_at)
  values (p_work, p_buyer, p.full_name, p.email, p.phone, a.id,
          jsonb_build_object('recipient', a.recipient, 'phone', a.phone, 'street', a.street,
            'number', a.number, 'interior', a.interior, 'district', a.district, 'city', a.city,
            'state', a.state, 'postal_code', a.postal_code, 'reference', a.reference),
          w.price_mxn, p_shipping_mxn, p_carrier, p_service, coalesce(p_service_label, ''), p_insured, p_expires)
  returning * into o;

  perform set_config('ntrn.internal', 'on', true);
  update public.works set status = 'reserved' where id = p_work;
  perform set_config('ntrn.internal', 'off', true);
  perform public.log_order(o.id, 'pending_payment', 'Pedido creado; esperando el pago.');
  return o;
end $$;

-- El pago se confirmó: la obra pasa al comprador.
create function public.mark_order_paid(p_order uuid, p_payment_intent text) returns public.orders
language plpgsql security definer set search_path = '' as $$
declare
  o public.orders;
  p public.profiles;
  label text;
begin
  if not public.is_service() then raise exception 'Solo el servidor.' using errcode = '42501'; end if;
  select * into o from public.orders where id = p_order for update;
  if not found then raise exception 'No existe el pedido.'; end if;
  if o.status not in ('pending_payment', 'awaiting_payment') then
    return o; -- ya procesado (Stripe reintenta los avisos)
  end if;
  select * into p from public.profiles where id = o.buyer_id;
  label := case when p.show_in_provenance and p.public_name <> '' then p.public_name
                else 'Colección privada, ' || (o.ship_to ->> 'city') end;

  update public.orders set status = 'paid', paid_at = now(), stripe_payment_intent = p_payment_intent
   where id = p_order returning * into o;
  update public.work_private set holder_user_id = o.buyer_id where work_id = o.work_id;
  perform set_config('ntrn.internal', 'on', true);
  update public.works set status = 'sold', holder_label = label where id = o.work_id;
  perform set_config('ntrn.internal', 'off', true);
  insert into public.ownership_events (work_id, happened_on, event, kind, order_id)
  values (o.work_id, (now() at time zone 'America/Mexico_City')::date,
          'Adquirida al artista. ' || label || '.', 'sale', o.id);
  perform public.log_order(o.id, 'paid', 'Pago confirmado por Stripe.');
  return o;
end $$;

create function public.mark_order_awaiting(p_order uuid) returns public.orders
language plpgsql security definer set search_path = '' as $$
declare o public.orders;
begin
  if not public.is_service() then raise exception 'Solo el servidor.' using errcode = '42501'; end if;
  update public.orders set status = 'awaiting_payment', expires_at = greatest(expires_at, now() + interval '10 days')
   where id = p_order and status = 'pending_payment' returning * into o;
  if found then perform public.log_order(o.id, 'awaiting_payment', 'Pago en efectivo pendiente (ficha generada).'); end if;
  select * into o from public.orders where id = p_order;
  return o;
end $$;

-- Cierra un pedido sin venta (vencido, cancelado o reembolsado) y libera la obra.
create function public.release_order(p_order uuid, p_status public.order_status, p_note text) returns public.orders
language plpgsql security definer set search_path = '' as $$
declare
  o public.orders;

begin
  if not public.is_service() then raise exception 'Solo el servidor.' using errcode = '42501'; end if;
  if p_status not in ('expired', 'cancelled', 'refunded') then raise exception 'Estado de cierre inválido.'; end if;
  select * into o from public.orders where id = p_order for update;
  if not found then raise exception 'No existe el pedido.'; end if;
  if o.status in ('expired', 'cancelled', 'refunded') then return o; end if;
  if p_status = 'expired' and o.status not in ('pending_payment', 'awaiting_payment') then
    return o; -- ya se pagó: no se libera por vencimiento
  end if;
  if o.status in ('shipped', 'delivered') and p_status <> 'refunded' then
    raise exception 'Un pedido enviado solo puede reembolsarse.';
  end if;

  update public.orders set status = p_status, closed_at = now() where id = p_order returning * into o;
  update public.ownership_events set voided = true where order_id = o.id;
  -- Toda venta del sitio es del artista al comprador: sin venta, la obra
  -- vuelve al artista. Si ya se había emitido el certificado a nombre del
  -- comprador, queda desactualizado y la obra no se puede volver a vender
  -- hasta que el administrador emita uno nuevo (la página lo avisa).
  update public.work_private set holder_user_id = null where work_id = o.work_id;
  perform set_config('ntrn.internal', 'on', true);
  update public.works set status = 'available', holder_label = ''
   where id = o.work_id and status in ('reserved', 'sold');
  perform set_config('ntrn.internal', 'off', true);
  perform public.log_order(o.id, p_status, p_note);
  return o;
end $$;

-- Pedidos cuya sesión de pago ya venció (Stripe avisa, esto es el respaldo).
create function public.expire_stale_orders() returns integer
language plpgsql security definer set search_path = '' as $$
declare r record; n integer := 0;
begin
  if not public.is_service() then raise exception 'Solo el servidor.' using errcode = '42501'; end if;
  for r in select id from public.orders where status = 'pending_payment' and expires_at < now() loop
    perform public.release_order(r.id, 'expired', 'La sesión de pago venció.');
    n := n + 1;
  end loop;
  return n;
end $$;

-- ---------------------------------------------------------------------------
-- Consultas para las páginas
-- ---------------------------------------------------------------------------

-- Obras del usuario actual, con su certificado vigente.
create function public.my_collection() returns table (
  work_id text, title text, year text, holder_label text, has_digital boolean,
  certificate_code text, certificate_revision integer, certificate_holder text
)
language sql stable security definer set search_path = '' as $$
  select w.id, w.title, w.year, w.holder_label, w.digital_sha256 is not null,
         c.code, c.revision, c.holder_label
    from public.work_private wp
    join public.works w on w.id = wp.work_id
    left join lateral (select * from public.certificates c where c.work_id = w.id
                       order by revision desc limit 1) c on true
   where wp.holder_user_id = (select auth.uid())
$$;

-- Registro público: cada obra certificada con su poseedor actual.
create function public.public_registry() returns table (
  work_id text, title text, year text, status public.work_status, holder_label text,
  revision integer, code text, issued_on date, ots_status text, ots_block integer
)
language sql stable security definer set search_path = '' as $$
  select w.id, w.title, w.year, w.status, coalesce(nullif(w.holder_label, ''), s.artist_name),
         c.revision, c.code, c.issued_on, c.ots_status, c.ots_block
    from public.works w
    cross join public.shop_settings s
    join lateral (select * from public.certificates c where c.work_id = w.id
                  order by revision desc limit 1) c on true
   where w.status <> 'draft'
   order by w.sort_order, w.published_at desc nulls last, w.id
$$;

-- ---------------------------------------------------------------------------
-- Seguridad por filas
-- ---------------------------------------------------------------------------

alter table public.shop_settings enable row level security;
alter table public.shipping_settings enable row level security;
alter table public.profiles enable row level security;
alter table public.addresses enable row level security;
alter table public.works enable row level security;
alter table public.work_private enable row level security;
alter table public.work_photos enable row level security;
alter table public.ownership_events enable row level security;
alter table public.signing_keys enable row level security;
alter table public.certificates enable row level security;
alter table public.orders enable row level security;
alter table public.order_events enable row level security;

create policy "ajustes: lectura pública" on public.shop_settings for select using (true);
create policy "ajustes: admin edita" on public.shop_settings for update to authenticated
  using (public.is_admin()) with check (public.is_admin());

create policy "envío: admin lee" on public.shipping_settings for select to authenticated using (public.is_admin());
create policy "envío: admin edita" on public.shipping_settings for update to authenticated
  using (public.is_admin()) with check (public.is_admin());

create policy "perfil: dueño o admin" on public.profiles for select to authenticated
  using (id = (select auth.uid()) or public.is_admin());
create policy "perfil: dueño edita" on public.profiles for update to authenticated
  using (id = (select auth.uid())) with check (id = (select auth.uid()));

create policy "direcciones: dueño o admin" on public.addresses for select to authenticated
  using (user_id = (select auth.uid()) or public.is_admin());
create policy "direcciones: dueño borra" on public.addresses for delete to authenticated
  using (user_id = (select auth.uid()));

create policy "obras: publicadas" on public.works for select
  using (status <> 'draft' or public.is_admin());
create policy "obras: admin crea" on public.works for insert to authenticated with check (public.is_admin());
create policy "obras: admin edita" on public.works for update to authenticated
  using (public.is_admin()) with check (public.is_admin());
create policy "obras: admin borra borradores" on public.works for delete to authenticated
  using (public.is_admin() and status = 'draft');

create policy "privado: admin" on public.work_private for select to authenticated using (public.is_admin());
create policy "privado: admin edita" on public.work_private for update to authenticated
  using (public.is_admin()) with check (public.is_admin());

create policy "fotos: de obras publicadas" on public.work_photos for select
  using (public.is_admin() or exists (select 1 from public.works w where w.id = work_id and w.status <> 'draft'));
create policy "fotos: admin agrega" on public.work_photos for insert to authenticated with check (public.is_admin());
create policy "fotos: admin edita" on public.work_photos for update to authenticated
  using (public.is_admin()) with check (public.is_admin());
create policy "fotos: admin borra" on public.work_photos for delete to authenticated using (public.is_admin());

create policy "historia: pública" on public.ownership_events for select
  using (public.is_admin() or (not voided and exists (
    select 1 from public.works w where w.id = work_id and w.status <> 'draft')));
create policy "historia: admin agrega notas" on public.ownership_events for insert to authenticated
  with check (public.is_admin() and kind in ('created', 'note'));
create policy "historia: admin edita notas" on public.ownership_events for update to authenticated
  using (public.is_admin() and kind in ('created', 'note')) with check (public.is_admin() and kind in ('created', 'note'));
create policy "historia: admin borra notas" on public.ownership_events for delete to authenticated
  using (public.is_admin() and kind in ('created', 'note'));

create policy "llaves: públicas" on public.signing_keys for select using (true);
create policy "llaves: admin agrega" on public.signing_keys for insert to authenticated with check (public.is_admin());
create policy "llaves: admin cambia estado" on public.signing_keys for update to authenticated
  using (public.is_admin()) with check (public.is_admin());

create policy "certificados: públicos" on public.certificates for select
  using (public.is_admin() or exists (select 1 from public.works w where w.id = work_id and w.status <> 'draft'));

create policy "pedidos: comprador o admin" on public.orders for select to authenticated
  using (buyer_id = (select auth.uid()) or public.is_admin());

create policy "eventos de pedido: comprador o admin" on public.order_events for select to authenticated
  using (public.is_admin() or exists (
    select 1 from public.orders o where o.id = order_id and o.buyer_id = (select auth.uid())));

-- Columnas que el comprador puede editar de su propio perfil.
revoke insert, update, delete on public.profiles from anon, authenticated;
grant update (full_name, phone, public_name, show_in_provenance, privacy_accepted_at) on public.profiles to authenticated;

-- Tablas que solo escriben las funciones de servidor.
revoke insert, update, delete on public.orders, public.order_events, public.certificates, public.addresses
  from anon, authenticated;
revoke insert, delete on public.shop_settings, public.shipping_settings, public.work_private from anon, authenticated;

-- Funciones internas: nadie las llama desde la página.
revoke execute on function
  public.insert_certificate(text, jsonb, text, text),
  public.create_order(uuid, text, uuid, integer, text, text, text, boolean, timestamptz),
  public.mark_order_paid(uuid, text),
  public.mark_order_awaiting(uuid),
  public.release_order(uuid, public.order_status, text),
  public.expire_stale_orders(),
  public.log_order(uuid, public.order_status, text),
  public.handle_new_user(),
  public.new_work_private()
from public, anon, authenticated;

-- Para el administrador (cada una lo comprueba por dentro).
revoke execute on function
  public.certificate_draft(text), public.certificate_in_sync(text), public.publish_check(text),
  public.set_work_status(text, public.work_status), public.record_transfer(text, text, text, date, text)
from public, anon;
grant execute on function
  public.certificate_draft(text), public.certificate_in_sync(text), public.publish_check(text),
  public.set_work_status(text, public.work_status), public.record_transfer(text, text, text, date, text)
to authenticated;

revoke execute on function public.my_collection() from public, anon;
grant execute on function public.my_collection() to authenticated;
grant execute on function public.public_registry() to anon, authenticated;

-- ---------------------------------------------------------------------------
-- Almacenamiento
-- ---------------------------------------------------------------------------

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types) values
  ('obras', 'obras', true, 10485760, array['image/jpeg', 'image/png', 'image/webp']),
  ('digital', 'digital', false, 52428800, null),
  ('etiquetas', 'etiquetas', false, 10485760, array['application/pdf'])
on conflict (id) do nothing;

create policy "obras: admin sube" on storage.objects for insert to authenticated
  with check (bucket_id in ('obras', 'digital') and public.is_admin());
create policy "obras: admin reemplaza" on storage.objects for update to authenticated
  using (bucket_id in ('obras', 'digital') and public.is_admin());
create policy "obras: admin borra" on storage.objects for delete to authenticated
  using (bucket_id in ('obras', 'digital') and public.is_admin());
create policy "privados: admin lee" on storage.objects for select to authenticated
  using (bucket_id in ('digital', 'etiquetas') and public.is_admin());
