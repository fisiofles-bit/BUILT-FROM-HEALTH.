# Edge functions (Supabase)

Copia versionada de las edge functions del proyecto `vxxhkuizeceutbowxcmq`,
descargada el 2026-12-20. Versión desplegada de cada una: ver `_manifest.json`.

**Lo desplegado en Supabase sigue siendo la fuente de verdad** hasta que se
redespliegue desde aquí. Esta copia se extrajo con el MCP de Supabase y parsea
bien con TypeScript, pero no se ha comparado byte a byte con el bundle: antes
del primer redespliegue de una función, compara su `index.ts` con el código del
dashboard (Edge Functions → la función → Code).

## Secretos

El repo es público: aquí no hay tokens. Los que estaban escritos en el código se
leen ahora de los secrets de Supabase. Si falta el secret, la función genera un
valor aleatorio y rechaza todas las peticiones (falla cerrado).

**Antes de redesplegar** cualquiera de estas funciones desde el repo, crea su secret
en Supabase → Edge Functions → Secrets con **el mismo valor** que tiene hoy la
versión desplegada (cópialo del código en el dashboard). Si no, dejarán de
aceptar las llamadas actuales (panel, Make, Fathom, Meta…).

| Secret | Funciones |
|---|---|
| `CRM_IMPORT_TOKEN` | `crm-dedupe`, `ig-import`, `wa-import` |
| `CALENDAR_FEED_TOKEN` | `calendar-feed` |
| `FATHOM_WEBHOOK_SECRET`, `FATHOM_WEBHOOK_SECRET_CLOSER` | `fathom-webhook` (secreto `whsec_…` del webhook de Fathom de Fabián y de la closer) |
| `STRIPE_MIGRATE_TOKEN` | `stripe-migrate` |
| `STRIPE_SYNC_TOKEN` | `stripe-sync-clientes` |
| `IG_VERIFY_TOKEN` | `instagram-webhook` (verificación del webhook de Meta) |

Ya existían como secrets (no tocar): `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`,
`SUPABASE_ANON_KEY`, `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`,
`ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `TELEGRAM_BOT_TOKEN`, `IG_ACCESS_TOKEN`,
`FB_APP_SECRET`.

Lo que queda escrito a propósito: `FB_APP_ID` (público) y la clave anon en
`simulador` (pública por diseño, ya está en `simulador.html`).

## Desplegar

```bash
supabase functions deploy <slug> --project-ref vxxhkuizeceutbowxcmq
```

Respeta el `verify_jwt` del manifest (`--no-verify-jwt` en las que lo tienen a `false`).
