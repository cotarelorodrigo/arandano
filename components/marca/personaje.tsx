import { COLORES_DEL_PERSONAJE, type VarianteDelPersonaje } from '@/lib/marca/colores'

/**
 * El arándano con anteojos, quieto: el logo sin el nombre.
 *
 * Inline y no un <img> a un archivo: así no pide nada por red, toma el tamaño
 * del CSS que lo rodea y lo puede dibujar Satori en la tarjeta social, que no
 * carga imágenes relativas. La versión que se mueve es ./mascota.
 *
 * Es decorativo (`aria-hidden`): siempre va al lado de un texto que ya nombra
 * la marca. Por debajo de 24px de alto es lo que corresponde usar en lugar del
 * logo con nombre, que a ese tamaño no se lee.
 *
 * Sin hooks y sin 'use client', y no es prolijidad: Satori sólo ejecuta
 * componentes que son funciones puras.
 */
export function Personaje({
  variante = 'claro',
  ancho,
  className,
}: {
  variante?: VarianteDelPersonaje
  ancho?: number
  className?: string
}) {
  const { cuerpo, corona, tinta } = COLORES_DEL_PERSONAJE[variante]
  // Sobre el paño oscuro el brillo del cuerpo y el reflejo de los ojos se
  // van: el paquete de marca dibuja esa variante plana.
  const conBrillos = variante === 'claro'

  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="18 23 164 164"
      width={ancho}
      height={ancho}
      className={className}
      aria-hidden="true"
    >
      <circle cx="100" cy="112" r="72" fill={cuerpo} />
      {conBrillos && (
        <ellipse
          cx="68"
          cy="82"
          rx="22"
          ry="14"
          fill="#FFFFFF"
          opacity="0.16"
          transform="rotate(-35 68 82)"
        />
      )}
      <polygon
        points="100,30 105.3,42.7 119,43.8 108.6,52.8 111.8,66.2 100,59 88.2,66.2 91.4,52.8 81,43.8 94.7,42.7"
        fill={corona}
        stroke={corona}
        strokeWidth="6"
        strokeLinejoin="round"
      />
      <g stroke={tinta} strokeWidth="6" strokeLinecap="round" strokeLinejoin="round">
        <rect x="55" y="92" width="41" height="38" rx="11" fill="#FFFFFF" fillOpacity="0.22" />
        <rect x="104" y="92" width="41" height="38" rx="11" fill="#FFFFFF" fillOpacity="0.22" />
        <path d="M96 108 H104 M55 106 L31 100 M145 106 L169 100" fill="none" />
      </g>
      <ellipse cx="76" cy="112" rx="9" ry="12" fill={tinta} />
      <ellipse cx="124" cy="112" rx="9" ry="12" fill={tinta} />
      {conBrillos && (
        <>
          <circle cx="79" cy="107" r="3.2" fill="#FFFFFF" />
          <circle cx="127" cy="107" r="3.2" fill="#FFFFFF" />
        </>
      )}
      <path
        d="M84 136 Q100 151 116 136"
        fill="none"
        stroke={tinta}
        strokeWidth="5"
        strokeLinecap="round"
      />
    </svg>
  )
}
