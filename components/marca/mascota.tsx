import { COLORES_DEL_PERSONAJE } from '@/lib/marca/colores'

/**
 * El arándano que se mueve: respira, parpadea, mira a un costado, piensa
 * mirando arriba, y salta cuando le pasan el mouse por encima.
 *
 * TODO SU CSS VA ADENTRO DEL SVG, y eso es lo load-bearing. La pantalla sin
 * conexión la sirve el service worker desde la caché, sin hoja de estilos: una
 * clase de Tailwind o un var(--primary) ahí no resuelven a nada. Por eso los
 * colores son los hex de lib/marca/colores (atados a los tokens por
 * test/marca.test.ts) y las únicas variables que usa son las suyas, --ar-*.
 *
 * Sin 'use client' y sin JavaScript: la animación es CSS puro. El 404 que
 * llega por notFound() se pinta recién al hidratar (ver app/not-found.tsx),
 * pero no necesita ningún bundle propio para moverse.
 *
 * Con prefers-reduced-motion queda quieta, igual al personaje estático.
 *
 * Los `id` de los clipPath son fijos. Dos mascotas en la misma página los
 * repiten, y no rompe nada: definen exactamente el mismo recorte.
 *
 * La geometría, los keyframes y los tiempos son los del paquete de marca
 * (arandano-animado.svg). Lo único que no vino: el selector `.ar-saltar`, que
 * disparaba el salto desde JavaScript, y el <title>, que reemplaza el
 * aria-label. La versión quieta es ./personaje.
 */

const { cuerpo, corona, tinta } = COLORES_DEL_PERSONAJE.claro

const ESTILOS = `
    .ar { overflow: visible; --ar-body: ${cuerpo}; --ar-crown: ${corona}; --ar-ink: ${tinta}; }
    .ar-hop, .ar-breath, .ar-crown, .ar-look, .ar-eye, .ar-brow-r, .ar-mouth, .ar-glint, .ar-shadow { transform-box: fill-box; }
    .ar-hop    { transform-origin: 50% 100%; }
    .ar-breath { transform-origin: 50% 100%; animation: ar-breath 3s ease-in-out infinite; }
    .ar-crown  { transform-origin: 50% 90%;  animation: ar-crown 8s ease-in-out infinite; }
    .ar-look   { animation: ar-look 8s ease-in-out infinite; }
    .ar-eye    { transform-origin: 50% 50%;  animation: ar-blink 5s linear infinite; }
    .ar-hi     { animation: ar-hi 5s linear infinite; }
    .ar-brow-r { animation: ar-brow 8s ease-in-out infinite; }
    .ar-mouth  { transform-origin: 50% 0%;   animation: ar-mouth 8s ease-in-out infinite; }
    .ar-glint  { animation: ar-glint 6s ease-in-out infinite; }
    .ar-shadow { transform-origin: 50% 50%;  animation: ar-shadow 3s ease-in-out infinite; }

    @keyframes ar-breath { 0%, 100% { transform: scale(1, 1); } 50% { transform: scale(1.012, 1.025); } }
    @keyframes ar-shadow { 0%, 100% { transform: scaleX(1); } 50% { transform: scaleX(1.04); } }
    @keyframes ar-crown  { 0%, 62%, 82%, 100% { transform: rotate(0deg); } 68% { transform: rotate(-7deg); } 76% { transform: rotate(5deg); } }
    /* mira a un costado, vuelve, piensa mirando arriba, vuelve */
    @keyframes ar-look   { 0%, 18%, 44%, 60%, 86%, 100% { transform: translate(0, 0); } 24%, 38% { transform: translate(-6px, 0); } 66%, 80% { transform: translate(5px, -5px); } }
    @keyframes ar-brow   { 0%, 60%, 86%, 100% { transform: translateY(0); } 66%, 80% { transform: translateY(-5px); } }
    @keyframes ar-mouth  { 0%, 60%, 86%, 100% { transform: scale(1, 1) translateX(0); } 66%, 80% { transform: scale(0.8, 0.35) translateX(5px); } }
    @keyframes ar-blink  { 0%, 46%, 50%, 100% { transform: scaleY(1); } 48% { transform: scaleY(0.1); } }
    @keyframes ar-hi     { 0%, 46.5%, 49.5%, 100% { opacity: 1; } 47%, 49% { opacity: 0; } }
    @keyframes ar-glint  { 0%, 70% { transform: translateX(-46px) rotate(20deg); } 82%, 100% { transform: translateX(110px) rotate(20deg); } }
    @keyframes ar-hop    { 0% { transform: translateY(0) scale(1, 1); } 18% { transform: translateY(0) scale(1.04, 0.95); } 50% { transform: translateY(-16px) scale(0.97, 1.05); } 80% { transform: translateY(0) scale(1.04, 0.95); } 100% { transform: translateY(0) scale(1, 1); } }

    /* salta al pasarle el mouse, o al enfocar el enlace que la contenga */
    .ar:hover .ar-hop, a:focus-visible .ar .ar-hop { animation: ar-hop 0.6s ease-in-out; }

    @media (prefers-reduced-motion: reduce) {
      .ar *, .ar:hover .ar-hop { animation: none !important; }
      .ar-glint { transform: translateX(-46px) rotate(20deg); }
    }
  `

// El viewBox del paquete: 176 de ancho por 196 de alto (el personaje más su
// sombra y el aire que necesita para saltar).
const PROPORCION = 196 / 176

export function Mascota({ ancho }: { ancho: number }) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="12 6 176 196"
      width={ancho}
      height={Math.round(ancho * PROPORCION)}
      role="img"
      aria-label="Arándano, la mascota"
      className="ar"
    >
      <style dangerouslySetInnerHTML={{ __html: ESTILOS }} />
      <defs>
        <clipPath id="ar-lens-l">
          <rect x="55" y="92" width="41" height="38" rx="11" />
        </clipPath>
        <clipPath id="ar-lens-r">
          <rect x="104" y="92" width="41" height="38" rx="11" />
        </clipPath>
      </defs>

      <ellipse className="ar-shadow" cx="100" cy="190" rx="46" ry="6" fill="var(--ar-ink)" opacity="0.14" />
      <g className="ar-hop">
        <g className="ar-breath">
          <circle cx="100" cy="112" r="72" fill="var(--ar-body)" />
          <ellipse cx="68" cy="82" rx="22" ry="14" fill="#FFFFFF" opacity="0.16" transform="rotate(-35 68 82)" />
          <polygon
            className="ar-crown"
            points="100,30 105.3,42.7 119,43.8 108.6,52.8 111.8,66.2 100,59 88.2,66.2 91.4,52.8 81,43.8 94.7,42.7"
            fill="var(--ar-crown)"
            stroke="var(--ar-crown)"
            strokeWidth="6"
            strokeLinejoin="round"
          />
          <g fill="none" stroke="var(--ar-ink)" strokeWidth="5" strokeLinecap="round">
            <path d="M62 81 Q75 75 88 81" />
            <path className="ar-brow-r" d="M112 81 Q125 75 138 81" />
          </g>
          <g stroke="var(--ar-ink)" strokeWidth="6" strokeLinecap="round" strokeLinejoin="round">
            <rect x="55" y="92" width="41" height="38" rx="11" fill="#FFFFFF" fillOpacity="0.22" />
            <rect x="104" y="92" width="41" height="38" rx="11" fill="#FFFFFF" fillOpacity="0.22" />
            <path d="M96 108 H104 M55 106 L31 100 M145 106 L169 100" fill="none" />
          </g>
          <g clipPath="url(#ar-lens-l)">
            <rect className="ar-glint" x="50" y="78" width="11" height="68" fill="#FFFFFF" opacity="0.75" />
          </g>
          <g clipPath="url(#ar-lens-r)">
            <rect className="ar-glint" x="50" y="78" width="11" height="68" fill="#FFFFFF" opacity="0.75" />
          </g>
          <g className="ar-look">
            <ellipse className="ar-eye" cx="76" cy="112" rx="9" ry="12" fill="var(--ar-ink)" />
            <ellipse className="ar-eye" cx="124" cy="112" rx="9" ry="12" fill="var(--ar-ink)" />
            <circle className="ar-hi" cx="79" cy="107" r="3.2" fill="#FFFFFF" />
            <circle className="ar-hi" cx="127" cy="107" r="3.2" fill="#FFFFFF" />
          </g>
          <path
            className="ar-mouth"
            d="M84 136 Q100 151 116 136"
            fill="none"
            stroke="var(--ar-ink)"
            strokeWidth="5"
            strokeLinecap="round"
          />
        </g>
      </g>
    </svg>
  )
}
