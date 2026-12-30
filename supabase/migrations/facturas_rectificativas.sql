-- Facturas rectificativas: guardan a qué factura corrigen y por qué
alter table public.facturas
  add column if not exists rectifica_id uuid,
  add column if not exists rectifica_num text,
  add column if not exists rectifica_fecha date,
  add column if not exists motivo text;
