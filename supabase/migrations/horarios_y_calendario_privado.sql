-- Quién ha entrado, según app_usuarios
create or replace function public.mi_equipo() returns uuid language sql stable security definer set search_path = public
  as $f$ select nullif(equipo_id, '')::uuid from app_usuarios where lower(email) = lower(auth.jwt() ->> 'email') limit 1 $f$;
create or replace function public.es_admin() returns boolean language sql stable security definer set search_path = public
  as $f$ select exists (select 1 from app_usuarios where lower(email) = lower(auth.jwt() ->> 'email') and rol = 'admin') $f$;
revoke all on function public.mi_equipo(), public.es_admin() from public, anon;
grant execute on function public.mi_equipo(), public.es_admin() to authenticated;

-- El usuario admin apuntaba a una ficha de equipo que ya no existe
update app_usuarios u set equipo_id = (select e.id::text from equipo e where e.rol = 'Admin')
  where u.rol = 'admin' and not exists (select 1 from equipo e where e.id::text = u.equipo_id)
    and (select count(*) from equipo e where e.rol = 'Admin') = 1;

-- Horario de cada persona por semana (semana = lunes). Que haya fila significa "cubierto", aunque no trabaje.
create table if not exists public.horarios (
  equipo_id uuid not null references public.equipo(id) on delete cascade,
  semana date not null check (extract(isodow from semana) = 1),
  franjas jsonb not null default '{}'::jsonb,   -- {"1":[["10:00","14:00"]], ...}  1 = lunes, 7 = domingo
  actualizado timestamptz not null default now(),
  primary key (equipo_id, semana)
);
alter table public.horarios enable row level security;
revoke all on public.horarios from anon;
grant select, insert, update on public.horarios to authenticated;

-- Eventos: de quién es cada uno y si es del equipo
alter table public.eventos add column if not exists equipo_id uuid references public.equipo(id) on delete set null;
alter table public.eventos add column if not exists compartido boolean default false;

do $do$ begin
  if not exists (select 1 from pg_policies where tablename='horarios' and policyname='horarios_ver') then
    create policy horarios_ver on public.horarios for select to authenticated using (true);
  end if;
  if not exists (select 1 from pg_policies where tablename='horarios' and policyname='horarios_crear') then
    create policy horarios_crear on public.horarios for insert to authenticated with check (equipo_id = (select public.mi_equipo()));
  end if;
  if not exists (select 1 from pg_policies where tablename='horarios' and policyname='horarios_editar') then
    create policy horarios_editar on public.horarios for update to authenticated
      using (equipo_id = (select public.mi_equipo())) with check (equipo_id = (select public.mi_equipo()));
  end if;
  -- Restrictivas: se suman a auth_all y recortan lo que ve cada uno
  if not exists (select 1 from pg_policies where tablename='tareas' and policyname='tareas_privadas') then
    create policy tareas_privadas on public.tareas as restrictive for all to authenticated
      using ((select public.es_admin()) or asignado_id = (select public.mi_equipo()))
      with check ((select public.es_admin()) or asignado_id = (select public.mi_equipo()));
  end if;
  if not exists (select 1 from pg_policies where tablename='eventos' and policyname='eventos_privados') then
    create policy eventos_privados on public.eventos as restrictive for all to authenticated
      using (origen like 'vid:%' or compartido or equipo_id = (select public.mi_equipo())
        or ((select public.es_admin()) and equipo_id is null)
        or exists (select 1 from public.tareas t where eventos.origen = 'tarea:' || t.id and t.asignado_id = (select public.mi_equipo())))
      with check (origen like 'vid:%' or compartido or equipo_id = (select public.mi_equipo())
        or ((select public.es_admin()) and equipo_id is null)
        or exists (select 1 from public.tareas t where eventos.origen = 'tarea:' || t.id and t.asignado_id = (select public.mi_equipo())));
  end if;
end $do$;
