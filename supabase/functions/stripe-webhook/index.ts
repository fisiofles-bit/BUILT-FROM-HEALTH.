import Stripe from 'https://esm.sh/stripe@14?target=deno';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const stripe = new Stripe(Deno.env.get('STRIPE_SECRET_KEY') ?? '', { apiVersion: '2024-06-20' });
const WHSEC = Deno.env.get('STRIPE_WEBHOOK_SECRET') ?? '';
const supabase = createClient(Deno.env.get('SUPABASE_URL') ?? '', Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '');

function conceptoContado(meses: number, nombre: string) {
  const base = meses === 3 ? 'Pago Trimestre' : meses === 6 ? 'Pago Semestre' : ('Pago ' + (meses || '') + ' meses');
  return base + ' - ' + nombre;
}

Deno.serve(async (req) => {
  const sig = req.headers.get('stripe-signature');
  const body = await req.text();
  let event;
  try {
    event = await stripe.webhooks.constructEventAsync(body, sig ?? '', WHSEC);
  } catch (err) {
    console.error('Firma invalida', err.message);
    return new Response('Bad signature', { status: 400 });
  }

  if (event.type === 'invoice.payment_succeeded' || event.type === 'invoice.paid') {
    try {
      const inv: any = event.data.object;
      const total = (inv.amount_paid ?? inv.amount_due ?? 0) / 100;
      const customerId = inv.customer;
      const fecha = new Date((inv.created ?? Date.now()/1000) * 1000).toISOString().slice(0,10);
      const periodo = new Date(((inv.period_end ?? inv.created) ?? Date.now()/1000) * 1000).toISOString().slice(0,7);

      const { data: dup } = await supabase.from('finanzas').select('id').eq('stripe_invoice', inv.id).maybeSingle();
      if (dup) return new Response('ok (dup)', { status: 200 });

      let custEmail = inv.customer_email ?? null;
      let custName = null;
      if (customerId) {
        try {
          const c: any = await stripe.customers.retrieve(customerId);
          if (!c.deleted) { custEmail = c.email ?? custEmail; custName = c.name ?? null; }
        } catch (_) {}
      }

      let cliente: any = null;
      if (customerId) {
        const { data } = await supabase.from('clientes').select('*').eq('stripe_customer_id', customerId).maybeSingle();
        cliente = data;
      }
      if (!cliente && custEmail) {
        const { data } = await supabase.from('clientes').select('*').eq('email', custEmail).maybeSingle();
        cliente = data;
        if (cliente && customerId) {
          await supabase.from('clientes').update({ stripe_customer_id: customerId }).eq('id', cliente.id);
        }
      }
      if (!cliente && custName) {
        const nm = String(custName).trim();
        let m = await supabase.from('clientes').select('*').ilike('nombre', nm).maybeSingle();
        if (m.data) cliente = m.data;
        if (!cliente) {
          m = await supabase.from('clientes').select('*').ilike('pagador', nm).maybeSingle();
          if (m.data) cliente = m.data;
        }
        if (cliente && customerId && !cliente.stripe_customer_id) {
          await supabase.from('clientes').update({ stripe_customer_id: customerId }).eq('id', cliente.id);
        }
      }

      const nombreMostrar = cliente?.nombre ?? custName ?? custEmail ?? 'Pago Stripe';

      const { data: mov, error: movErr } = await supabase.from('finanzas').insert({
        fecha, tipo: 'ingreso', concepto: 'Cuota Mensual - ' + nombreMostrar,
        categoria: 'Suscripcion', fuente_pago: 'Stripe', importe: total, cliente_id: cliente?.id ?? null, stripe_invoice: inv.id
      }).select().single();
      if (movErr) { console.error('Error ingreso', movErr); return new Response('err', { status: 500 }); }

      if (cliente) {
        const { data: cfg } = await supabase.from('config').select('*').eq('id', 1).single();
        const ivaPct = Number(cfg?.iva_default ?? 0);
        const tipo = total > 400 ? 'nominativa' : 'simplificada';
        const base = ivaPct > 0 ? total / (1 + ivaPct/100) : total;
        const ivaCuota = total - base;
        const nombreFact = (cliente?.nombre_facturacion && String(cliente.nombre_facturacion).trim()) ? cliente.nombre_facturacion : nombreMostrar;
        const { data: facRow } = await supabase.from('facturas').insert({
          numero: null, estado: 'borrador', fecha, tipo, periodo, concepto: 'Servicio de readaptacion',
          cliente_nombre: nombreFact, cliente_nif: cliente?.nif ?? null, cliente_dir: cliente?.direccion ?? null,
          base: Number(base.toFixed(2)), iva_pct: ivaPct, iva_cuota: Number(ivaCuota.toFixed(2)),
          irpf_pct: 0, irpf_cuota: 0, total: Number(total.toFixed(2)), origen_id: mov?.id ?? null
        }).select().single();

        const faltaDatos = tipo === 'nominativa' && (!cliente?.nif || !cliente?.direccion);
        if (facRow && !faltaDatos) {
          try {
            const anio = parseInt(fecha.slice(0,4), 10);
            const { data: num } = await supabase.rpc('next_factura_numero', { p_serie: tipo, p_anio: anio });
            if (num) {
              let numero = String(num);
              if (anio >= 2027) numero = (tipo === 'nominativa' ? 'N-' : 'S-') + numero;
              await supabase.from('facturas').update({ numero, estado: 'emitida' }).eq('id', facRow.id);
            }
          } catch (e) { console.error('numerar', e); }
        }
      }

      return new Response('ok', { status: 200 });
    } catch (e) {
      console.error('Error procesando factura', e);
      return new Response('error', { status: 500 });
    }
  }

  if (event.type === 'checkout.session.completed') {
    try {
      const s: any = event.data.object;
      const cid = s.metadata?.contrato_id;
      if (!cid) return new Response('ok (sin contrato)', { status: 200 });
      const { data: ct } = await supabase.from('contratos').select('*').eq('id', cid).maybeSingle();
      if (!ct) return new Response('ok (contrato no hallado)', { status: 200 });
      const customerId = s.customer ?? null;
      const fecha = new Date((s.created ?? Date.now()/1000) * 1000).toISOString().slice(0,10);
      const total = (s.amount_total ?? 0) / 100;
      const esFraccionado = ct.modo_pago === 'fraccionado';
      const addMonths = (d: string, m: number) => { const dt = new Date(d); dt.setMonth(dt.getMonth() + (m||0)); return dt.toISOString().slice(0,10); };

      let cliente: any = null;
      if (ct.cliente_id) { const { data } = await supabase.from('clientes').select('*').eq('id', ct.cliente_id).maybeSingle(); cliente = data; }
      if (!cliente && customerId) { const { data } = await supabase.from('clientes').select('*').eq('stripe_customer_id', customerId).maybeSingle(); cliente = data; }
      if (!cliente && ct.email) { const { data } = await supabase.from('clientes').select('*').eq('email', ct.email).maybeSingle(); cliente = data; }
      if (!cliente) {
        const { data: nuevo } = await supabase.from('clientes').insert({
          nombre: ct.nombre_cliente || ct.nombre_firma || 'Cliente',
          email: ct.email ?? null, nif: ct.dni ?? null, direccion: ct.residencia ?? null, telefono: ct.telefono ?? null,
          tarifa: Number(ct.importe || 0), estado: 'activo', fecha_alta: fecha,
          duracion_plan: ct.duracion_meses ?? null,
          fecha_vencimiento: ct.duracion_meses ? addMonths(fecha, ct.duracion_meses) : null,
          pago_unico: !esFraccionado, fuente_pago: 'Stripe', stripe_customer_id: customerId
        }).select().single();
        cliente = nuevo;
      } else if (customerId && !cliente.stripe_customer_id) {
        await supabase.from('clientes').update({ stripe_customer_id: customerId }).eq('id', cliente.id);
      }

      await supabase.from('contratos').update({ estado: 'pagado', pagado_fecha: new Date().toISOString(), stripe_customer_id: customerId, cliente_id: cliente?.id ?? null }).eq('id', cid);

      if (!esFraccionado) {
        const { data: dup } = await supabase.from('finanzas').select('id').eq('stripe_invoice', s.id).maybeSingle();
        if (!dup) {
          const nombreMostrar = cliente?.nombre || ct.nombre_cliente || '';
          const { data: mov } = await supabase.from('finanzas').insert({
            fecha, tipo: 'ingreso', concepto: conceptoContado(ct.duracion_meses, nombreMostrar),
            categoria: 'Contrato', fuente_pago: 'Stripe', importe: total, cliente_id: cliente?.id ?? null, stripe_invoice: s.id
          }).select().single();
          if (cliente && mov) {
            const { data: cfg } = await supabase.from('config').select('*').eq('id', 1).single();
            const ivaPct = Number(cfg?.iva_default ?? 0);
            const tipo = total > 400 ? 'nominativa' : 'simplificada';
            const base = ivaPct > 0 ? total / (1 + ivaPct/100) : total;
            const ivaCuota = total - base;
            const periodo = fecha.slice(0,7);
            const nombreFact = (cliente?.nombre_facturacion && String(cliente.nombre_facturacion).trim()) ? cliente.nombre_facturacion : nombreMostrar;
            const { data: facRow } = await supabase.from('facturas').insert({
              numero: null, estado: 'borrador', fecha, tipo, periodo, concepto: 'Servicio de readaptacion',
              cliente_nombre: nombreFact, cliente_nif: cliente?.nif ?? ct.dni ?? null, cliente_dir: cliente?.direccion ?? ct.residencia ?? null,
              base: Number(base.toFixed(2)), iva_pct: ivaPct, iva_cuota: Number(ivaCuota.toFixed(2)),
              irpf_pct: 0, irpf_cuota: 0, total: Number(total.toFixed(2)), origen_id: mov?.id ?? null
            }).select().single();
            const faltaDatos = tipo === 'nominativa' && (!cliente?.nif || !cliente?.direccion);
            if (facRow && !faltaDatos) {
              try {
                const anio = parseInt(fecha.slice(0,4), 10);
                const { data: num } = await supabase.rpc('next_factura_numero', { p_serie: tipo, p_anio: anio });
                if (num) { let numero = String(num); if (anio >= 2027) numero = (tipo === 'nominativa' ? 'N-' : 'S-') + numero; await supabase.from('facturas').update({ numero, estado: 'emitida' }).eq('id', facRow.id); }
              } catch (e) { console.error('numerar', e); }
            }
          }
        }
      }
      return new Response('ok', { status: 200 });
    } catch (e) {
      console.error('Error checkout.session.completed', e);
      return new Response('error', { status: 500 });
    }
  }

  return new Response('ignored', { status: 200 });
});
