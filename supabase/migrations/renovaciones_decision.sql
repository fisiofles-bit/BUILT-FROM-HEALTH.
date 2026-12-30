-- Decisión de renovar de cada cliente: 'hablado|si|no' + '|' + fecha en que acaba el plan.
-- Al llevar la fecha, deja de valer sola cuando el plan se renueva.
alter table public.clientes add column if not exists renov_decision text;
