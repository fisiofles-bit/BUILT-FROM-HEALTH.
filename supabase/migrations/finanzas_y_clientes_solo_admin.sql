-- Dinero y clientes: solo admin. Restrictiva: se suma a la política que ya tenga cada tabla.
do $do$ declare t text; begin
  foreach t in array array['finanzas','facturas','factura_series','gastos_futuros','config','clientes','renovaciones',
    'documentos','contratos','pasarela_aceptaciones','campanas','ads_insights','metricas_diarias'] loop
    if not exists (select 1 from pg_policies where schemaname='public' and tablename=t and policyname='solo_admin') then
      execute format('create policy solo_admin on public.%I as restrictive for all to authenticated using ((select public.es_admin())) with check ((select public.es_admin()))', t);
    end if;
  end loop;
  if not exists (select 1 from pg_policies where schemaname='storage' and tablename='objects' and policyname='documentos_solo_admin') then
    create policy documentos_solo_admin on storage.objects as restrictive for all to authenticated
      using (bucket_id <> 'documentos' or (select public.es_admin())) with check (bucket_id <> 'documentos' or (select public.es_admin()));
  end if;
end $do$;

-- Estaba abierta a cualquiera, incluso sin iniciar sesión
alter policy "allow all gastos_futuros" on public.gastos_futuros to authenticated;

-- La numeración de facturas pasa a respetar los permisos de quien la llama
alter function public.next_factura_numero(text, integer) security invoker;
alter function public.bump_factura_series(text, integer, integer) security invoker;
