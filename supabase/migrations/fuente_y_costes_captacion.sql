-- De dónde llegó cada cliente, lo que cuesta el equipo y lo cobrado antes de que el panel apuntara los cobros
alter table public.clientes add column if not exists fuente_cliente text;
alter table public.config add column if not exists costes_equipo jsonb;

-- Sin cliente_id: clientes que se fueron antes de tener ficha en el panel
create table if not exists public.cobros_previos (
  id uuid primary key default gen_random_uuid(),
  cliente_id uuid references public.clientes(id) on delete cascade,
  nombre text,
  importe numeric not null default 0,
  inicio date
);
alter table public.cobros_previos enable row level security;
revoke all on public.cobros_previos from anon;
do $$ begin
  if not exists (select 1 from pg_policies where schemaname='public' and tablename='cobros_previos' and policyname='solo_admin') then
    create policy solo_admin on public.cobros_previos for all to authenticated
      using ((select es_admin())) with check ((select es_admin()));
  end if;
end $$;
