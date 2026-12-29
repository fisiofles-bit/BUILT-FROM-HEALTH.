-- Cuándo se envió el aviso «Agendado» de cada lead (fecha confirmada + teléfono enviado), para no repetirlo.
alter table public.ig_leads add column if not exists agendado_avisado_en timestamptz;
