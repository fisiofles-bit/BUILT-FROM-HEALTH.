-- PDF del contrato firmado: texto legal aceptado, archivo y huella
alter table public.contratos add column if not exists terminos_texto text;
alter table public.contratos add column if not exists pdf_path text;
alter table public.contratos add column if not exists pdf_sha256 text;

-- En cuanto un contrato tiene PDF y cliente (al firmar, o al pagar si es Stripe),
-- aparece en "Contrato de prestación de servicios" de su ficha.
create or replace function public.contrato_pdf_a_documentos() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.pdf_path is not null and new.cliente_id is not null
     and not exists (select 1 from public.documentos d where d.path = new.pdf_path) then
    insert into public.documentos (cliente_id, categoria, nombre, path)
    values (new.cliente_id, 'contrato',
            'Contrato firmado ' || to_char(new.acepta_fecha at time zone 'Europe/Madrid', 'DD-MM-YYYY') || '.pdf', new.pdf_path);
  end if;
  return new;
end $$;
revoke execute on function public.contrato_pdf_a_documentos() from public, anon, authenticated;
create or replace trigger contrato_pdf_a_documentos
  after update of pdf_path, cliente_id on public.contratos
  for each row execute function public.contrato_pdf_a_documentos();
