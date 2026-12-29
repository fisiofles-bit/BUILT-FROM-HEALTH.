-- Transcripciones que manda Fathom. Van aparte de videollamadas porque el panel guarda esa fila entera:
-- un panel abierto de antes borraría la transcripción al guardar. Solo escribe la función fathom-webhook.
create table if not exists public.grabaciones (
  recording_id bigint primary key,
  videollamada_id uuid not null references public.videollamadas(id) on delete cascade,
  url text,
  inicio timestamptz,
  transcript text not null,
  creado timestamptz not null default now()
);
create index if not exists grabaciones_videollamada on public.grabaciones(videollamada_id);
alter table public.grabaciones enable row level security;
revoke all on public.grabaciones from anon, authenticated;
grant select on public.grabaciones to authenticated;
do $$ begin
  if not exists (select 1 from pg_policies where schemaname='public' and tablename='grabaciones' and policyname='ve_admin_o_quien_la_hizo') then
    create policy ve_admin_o_quien_la_hizo on public.grabaciones for select to authenticated
      using ((select es_admin()) or ((select es_closer()) and exists (select 1 from public.videollamadas v where v.id = videollamada_id and v.realizada_por = (select mi_equipo()))));
  end if;
end $$;
