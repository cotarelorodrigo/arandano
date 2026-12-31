# PostHog: errores, landing y uso de pantallas — diseño

Aprobado por Rodrigo el 2026-12-30.

## Para qué

Enterarnos de los errores sin que avise un cliente (hoy los del navegador no se
capturan), saber de dónde llegan los prospectos, y qué pantallas usan más los
locales.

## Enfoques

- **`posthog-js` con filtro estricto (elegido).** Un solo módulo, carga diferida,
  y todo evento pasa por una lista permitida.
- **Emisor propio de un solo evento.** Más liviano y sin nada que filtrar, pero
  no cubre errores del navegador. Se descartó al sumar Error Tracking.
- **SDK en el layout raíz con la captura automática.** Es la guía de PostHog.
  Manda el texto de los botones y las URLs con ids: datos de clientes de los
  locales a un tercero.

## Decisiones

- **Lista permitida, no lista de bloqueo.** `lib/observabilidad/filtro.ts` decide
  qué eventos y propiedades salen. Una propiedad nueva del SDK no sale hasta que
  alguien la agregue.
- **La URL sale como patrón** (`/clientes/[id]`). Una ruta desconocida sale como
  `[desconocida]`, nunca cruda.
- **Mensajes de error:** se tapan emails y números de 7 dígitos o más, y se omite
  el de los errores de validación de Prisma. Un nombre suelto podría pasar:
  límite aceptado.
- **Sin cookies ni almacenamiento** (`persistence: 'memory'`), sin autocapture,
  grabación, encuestas, feature flags ni scripts externos.
- **La clave llega en runtime** desde el servidor, no como `NEXT_PUBLIC_*`: la
  misma imagen corre en stage y en prod, y sólo prod declara la clave.
- **El id distinto es el local** (`tenant_id`), no la persona: "usuarios
  afectados" en PostHog se lee como "locales afectados". La persona va aparte,
  como `usuario_id` (el id interno, nunca el email ni el nombre), sólo desde la
  plataforma.
- **Un error de servidor se reporta una vez.** El navegador no repite los que
  traen `digest`, que ya salieron por `onRequestError`.
- **`app/global-error.tsx` sí, `app/(app)/error.tsx` no**: taparía el marcador del
  barrido de smoke (`test/boundaries-app.test.ts`).
- **Source maps del navegador:** se generan, se suben con `hog` y se borran en la
  etapa build. La API key vive en `/srv/arandano/prod/.env.build` y no en `.env`,
  que entra completo al contenedor por `env_file`. Si la subida falla, el deploy
  sigue; el borrado corre siempre.

## Tres deploys

1. **Errores**, servidor y navegador.
2. **Landing y registro:** visitas, origen, clics principales, y `lead_enviado` y
   `registro_enviado` sin ningún dato del formulario. El registro público pasó a
   ser el camino principal después de aprobado este diseño.
3. **Plataforma:** `pantalla_vista` con patrón, local, rol, plan y segundos a la
   vista. Los segundos importan: `/vender` queda abierta todo el día y suma una
   sola visita.

## Fuera de alcance

Grabación de sesiones, feature flags, uptime check, y un proxy propio para
esquivar bloqueadores de anuncios.
