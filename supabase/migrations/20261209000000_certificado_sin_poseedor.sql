-- El certificado acredita la autenticidad de la obra y nada más: ya no lleva
-- al poseedor ni la historia de propiedad. Así no cambia cuando la obra se
-- vende o se transfiere; solo se emite una revisión nueva si cambian la ficha,
-- las fotografías o la versión digital. El registro de propiedad sigue en la
-- base (works.holder_label, work_private.holder_user_id y ownership_events).
--
-- Formato nuevo: ntrn.certificate/3 (sin "holder" ni "provenance").

create or replace function public.certificate_draft(p_work text) returns jsonb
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
    'schema', 'ntrn.certificate/3',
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
    'revision', coalesce(cur.revision, 0) + 1,
    'supersedes', cur.fingerprint,
    'issued', to_char((now() at time zone 'America/Mexico_City')::date, 'YYYY-MM-DD'),
    'code', encode(extensions.gen_random_bytes(8), 'hex')
  );
end $$;

create or replace function public.insert_certificate(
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
  insert into public.certificates (work_id, revision, code, record, fingerprint, public_key, issued_on)
  values (p_work, (c ->> 'revision')::int, c ->> 'code', p_record, p_fingerprint, p_public_key,
          (c ->> 'issued')::date)
  returning * into row;
  -- Los pedidos pagados de la obra apuntan siempre al certificado vigente.
  update public.orders o set certificate_id = row.id
   where o.work_id = p_work
     and o.status in ('paid', 'label_failed', 'label_created', 'shipped', 'delivered');
  return row;
end $$;

-- Al pagarse, el pedido queda ligado al certificado vigente de la obra: el
-- certificado no cambia con la venta.
create or replace function public.mark_order_paid(p_order uuid, p_payment_intent text) returns public.orders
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

  update public.orders set status = 'paid', paid_at = now(), stripe_payment_intent = p_payment_intent,
         certificate_id = (select c.id from public.certificates c where c.work_id = o.work_id
                            order by c.revision desc limit 1)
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

-- La colección del comprador ya no compara a nombre de quién está el certificado.
drop function public.my_collection();
create function public.my_collection() returns table (
  work_id text, title text, year text, holder_label text, has_digital boolean,
  certificate_code text, certificate_revision integer
)
language sql stable security definer set search_path = '' as $$
  select w.id, w.title, w.year, w.holder_label, w.digital_sha256 is not null,
         c.code, c.revision
    from public.work_private wp
    join public.works w on w.id = wp.work_id
    left join lateral (select * from public.certificates c where c.work_id = w.id
                       order by revision desc limit 1) c on true
   where wp.holder_user_id = (select auth.uid())
$$;
revoke execute on function public.my_collection() from public, anon;
grant execute on function public.my_collection() to authenticated;

alter table public.certificates drop column holder_label;
