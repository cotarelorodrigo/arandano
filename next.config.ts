import type { NextConfig } from 'next'

const nextConfig: NextConfig = {
  // Necesario para la imagen Docker: genera .next/standalone con un
  // server.js autocontenido y sólo las dependencias que se usan.
  output: 'standalone',
  // Los source maps del navegador, para que los errores de Error Tracking digan
  // components/x.tsx:40. En la imagen NO quedan: scripts/source-maps-navegador.sh
  // los sube a PostHog y los borra en la etapa build del Dockerfile, porque
  // .next/static se sirve público.
  productionBrowserSourceMaps: true,
  experimental: {
    // Habilita forbidden() de next/navigation, que es lo que permite responder
    // 403 desde un componente de servidor. Un tenant suspendido tiene que
    // recibir 403 y no 404: el 404 le dice que su negocio no existe, el 403 le
    // dice que hay que pagar. Confusión cara, y un llamado de soporte asustado.
    authInterrupts: true,
    // Source maps del servidor, para que los stacktraces que llegan a PostHog
    // (lib/observabilidad/) y a `docker logs` digan lib/bot/procesar.ts:66 y
    // no .next/server/chunks/8123.js:1:48211 — el código de servidor sale
    // minificado (serverMinification es true por defecto). Hacen falta las
    // otras dos piezas: el standalone descarta los *.map al copiar, así que el
    // Dockerfile los suma a mano, y Node sólo los aplica con
    // --enable-source-maps (NODE_OPTIONS de la etapa runtime).
    serverSourceMaps: true,
  },
}

export default nextConfig
