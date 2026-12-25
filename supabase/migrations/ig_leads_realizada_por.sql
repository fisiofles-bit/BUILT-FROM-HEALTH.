-- Quién hizo la llamada que no cerró («asignado» lo usa el Setter IA para el setter)
alter table public.ig_leads add column if not exists realizada_por uuid references public.equipo(id) on delete set null;
