-- Acceso de la closer: ve las llamadas de todos, edita las que llevan su nombre y no ve el dinero de los demás.
-- Además, claves de Instagram/anuncios, CRM y teléfonos del equipo pasan a ser solo del admin.

alter table public.videollamadas add column if not exists ficha jsonb;
alter table public.contratos add column if not exists creado_por uuid;

create or replace function public.es_closer() returns boolean language sql stable security definer set search_path to 'public'
as $$ select exists (select 1 from app_usuarios where lower(email) = lower(auth.jwt() ->> 'email') and rol = 'closer') $$;

-- Equipo sin teléfonos ni claves
create or replace function public.equipo_publico() returns table(id uuid, nombre text, rol text) language sql stable security definer set search_path to 'public'
as $$ select e.id, e.nombre, e.rol from equipo e where exists (select 1 from app_usuarios where lower(email) = lower(auth.jwt() ->> 'email')) $$;

-- Todas las llamadas; en las que no llevan su nombre, sin importe, notas ni ficha
create or replace function public.llamadas_equipo() returns setof videollamadas language sql stable security definer set search_path to 'public'
as $$
  select (case when es_admin() or v.realizada_por = mi_equipo() or v.agendado_por = mi_equipo()::text then v
    else jsonb_populate_record(v, '{"importe":null,"pago_tipo":null,"meses_contratados":null,"ingreso_generado":null,"notas":null,"ficha":null}'::jsonb) end).*
  from videollamadas v where es_admin() or es_closer()
$$;

-- Objeciones del CRM sin teléfono ni conversación
create or replace function public.objeciones_equipo() returns table(id uuid, nombre text, username text, estado text, objecion text, objecion_tipo text, objecion_puerta text, videollamada_hecha boolean, videollamada_id text, tipo_lesion text, wa_meet_en date, realizada_por uuid)
language sql stable security definer set search_path to 'public'
as $$ select l.id, l.nombre, l.username, l.estado, l.objecion, l.objecion_tipo, l.objecion_puerta, l.videollamada_hecha, l.videollamada_id, l.tipo_lesion, l.wa_meet_en, l.realizada_por
  from ig_leads l where l.estado = 'no_cerrado' and exists (select 1 from app_usuarios where lower(email) = lower(auth.jwt() ->> 'email')) $$;

-- Solo el IBAN de cobro, no el resto de la configuración
create or replace function public.iban_transferencia() returns text language sql stable security definer set search_path to 'public'
as $$ select emisor_iban from config where id = 1 and (es_admin() or es_closer()) $$;

do $$ declare f text; begin
  foreach f in array array['es_closer()','equipo_publico()','llamadas_equipo()','objeciones_equipo()','iban_transferencia()'] loop
    execute format('revoke all on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
end $$;

do $$ declare t text; begin
  -- Llamadas: la closer solo toca las suyas y no borra
  if not exists (select 1 from pg_policies where schemaname='public' and tablename='videollamadas' and policyname='closer_las_suyas') then
    create policy closer_las_suyas on public.videollamadas as restrictive for all to authenticated
      using (not (select es_closer()) or realizada_por = (select mi_equipo()) or agendado_por = (select mi_equipo())::text)
      with check (not (select es_closer()) or realizada_por = (select mi_equipo()) or agendado_por = (select mi_equipo())::text);
    create policy closer_no_borra on public.videollamadas as restrictive for delete to authenticated using (not (select es_closer()));
  end if;
  -- Calendario: ve lo compartido y las llamadas, pero solo cambia lo suyo
  if not exists (select 1 from pg_policies where schemaname='public' and tablename='eventos' and policyname='closer_edita_lo_suyo') then
    create policy closer_edita_lo_suyo on public.eventos as restrictive for update to authenticated
      using (not (select es_closer()) or equipo_id = (select mi_equipo()) or origen like 'tarea:%' or exists (select 1 from videollamadas v where 'vid:'||v.id = eventos.origen))
      with check (not (select es_closer()) or equipo_id = (select mi_equipo()) or origen like 'tarea:%' or exists (select 1 from videollamadas v where 'vid:'||v.id = eventos.origen));
    create policy closer_borra_lo_suyo on public.eventos as restrictive for delete to authenticated
      using (not (select es_closer()) or equipo_id = (select mi_equipo()) or origen like 'tarea:%');
  end if;
  -- Contratos: la closer crea y ve los suyos; solo borra los que siguen sin firmar y no cambia ninguno
  alter policy solo_admin on public.contratos
    using ((select es_admin()) or ((select es_closer()) and creado_por = (select mi_equipo())))
    with check ((select es_admin()) or ((select es_closer()) and creado_por = (select mi_equipo()) and estado = 'pendiente' and sin_pago is not true and importe > 0));
  if not exists (select 1 from pg_policies where schemaname='public' and tablename='contratos' and policyname='cambia_admin') then
    create policy cambia_admin on public.contratos as restrictive for update to authenticated using ((select es_admin()));
    create policy borra_sin_firmar on public.contratos as restrictive for delete to authenticated using ((select es_admin()) or estado = 'pendiente');
  end if;
  -- Links y documentos: la closer los ve; solo el admin los cambia
  if not exists (select 1 from pg_policies where schemaname='public' and tablename='recursos' and policyname='ver_ventas') then
    create policy ver_ventas on public.recursos as restrictive for select to authenticated using ((select es_admin()) or ((select es_closer()) and coalesce(tipo,'otro') <> 'leadmagnet'));
    create policy crea_admin on public.recursos as restrictive for insert to authenticated with check ((select es_admin()));
    create policy cambia_admin on public.recursos as restrictive for update to authenticated using ((select es_admin()));
    create policy borra_admin on public.recursos as restrictive for delete to authenticated using ((select es_admin()));
  end if;
  -- Claves, CRM, contenido y datos de contacto del equipo
  foreach t in array array['ia_config','ig_leads','ig_mensajes','ig_followups','ig_import_raw','ig_plantillas','ig_recursos','ig_silenciados','ig_webhook_log','leads','equipo','planes_pasarela','studio_carpetas','studio_guiones','studio_perfiles','tipos_lead'] loop
    if not exists (select 1 from pg_policies where schemaname='public' and tablename=t and policyname='solo_admin') then
      execute format('create policy solo_admin on public.%I as restrictive for all to authenticated using ((select es_admin())) with check ((select es_admin()))', t);
    end if;
  end loop;
  if not exists (select 1 from pg_policies where schemaname='public' and tablename='app_usuarios' and policyname='su_fila') then
    create policy su_fila on public.app_usuarios as restrictive for select to authenticated using ((select es_admin()) or lower(email) = lower(auth.jwt() ->> 'email'));
  end if;
end $$;
