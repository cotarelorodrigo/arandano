# PostHog Error Tracking (deploy 1) — plan

**Goal:** los errores del servidor y del navegador llegan a Error Tracking sin datos de clientes.
**Spec:** `docs/superpowers/specs/2026-12-30-posthog-errores-y-analitica-design.md`

## Global Constraints

- Sin `POSTHOG_PROJECT_KEY` no se carga ni se manda nada.
- Reportar un error nunca puede tirar otro.
- Versiones exactas de `posthog-js`, `posthog-node` y `hog`.

## Review Focus

- Errores en ráfaga (Postgres caído): el tope por minuto evita gastar la cuota.
- Errores anteriores a que cargue el SDK: se guardan y salen después.
- `error.cause` con un error de validación de Prisma adentro: también se omite.
- URL con id de cliente dentro de un frame del stack: sale como patrón.
- Subida de source maps caída: el build termina y la imagen no lleva `.map`.

## Tareas

- [x] **1. Filtro** — `lib/observabilidad/filtro.ts`: `limpiarTexto`, `patronDeRuta`, `filtrarEvento`.
- [x] **2. Servidor** — `captura.ts` (registro en `globalThis`, sin SDK) e `iniciar-errores.ts` (`posthog-node`); llamados desde `log.error` y `onRequestError`.
- [x] **3. Navegador** — `navegador.ts` (cola, tope y carga diferida) y `components/observabilidad/`; montado en `(app)`, login, suscripción y ápex.
- [x] **4. `app/global-error.tsx`.**
- [x] **5. Source maps** — `next.config.ts`, `scripts/source-maps-navegador.sh`, `Dockerfile`, `deploy.sh`.
- [x] **6. Verificación** — suite, typecheck, lint, Chrome real contra un PostHog falso, y build de Docker con el tope de 2 GiB.
- [x] **7. Docs** — `opciones-descartadas.md`, `proximos-pasos.md`, `entorno-y-deploy.md`, runbook.
