create or replace function public.lead_por_instagram(usuario text)
returns table(username text, nombre text, telefono text, lesion text, tipo_lesion text, tiempo_lesion text, operado text, intentos text, impacto text, resumen text)
language sql stable security definer set search_path to 'public'
as $f$
  select l.username, l.nombre, l.telefono, l.lesion, l.tipo_lesion, l.tiempo_lesion, l.operado::text, l.intentos, l.impacto, l.resumen
  from ig_leads l
  where nullif(usuario, '') is not null
    and lower(l.username) = lower(usuario)
    and coalesce(l.estado, '') <> 'duplicado'
    and exists (select 1 from app_usuarios where lower(email) = lower(auth.jwt() ->> 'email') and rol in ('admin', 'agendador'))
  order by l.ultimo_mensaje desc nulls last limit 1
$f$;
revoke all on function public.lead_por_instagram(text) from public, anon;
grant execute on function public.lead_por_instagram(text) to authenticated, service_role;
