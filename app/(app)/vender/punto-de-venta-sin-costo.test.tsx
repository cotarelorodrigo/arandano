// @vitest-environment jsdom
//
// La otra mitad de la Task 7 (ver el final de punto-de-venta.test.tsx): que
// `agregar()` no sume al carrito un producto sin costo, ni por escaneo —Enter
// en el buscador, que no pasa por la fila— ni tocando la fila del desplegable.
// Necesita DOM real: los dos caminos son eventos sobre la pantalla montada.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createRoot, type Root } from 'react-dom/client'
import { act } from 'react'
import { SidebarProvider } from '@/components/ui/sidebar'

const { toastWarning, buscarArticulos } = vi.hoisted(() => ({
  toastWarning: vi.fn(),
  buscarArticulos: vi.fn(),
}))

vi.mock('sonner', () => ({
  toast: Object.assign(vi.fn(), { warning: toastWarning, error: vi.fn(), success: vi.fn() }),
}))
vi.mock('../clientes/acciones', () => ({ buscarClientesDelLocal: vi.fn(async () => []) }))
vi.mock('./acciones', () => ({
  cobrar: vi.fn(),
  buscarArticulos,
  unidadesDeArticulo: vi.fn(async () => []),
  abrirCajaDesdeVender: vi.fn(),
  cerrarCajaDesdeVender: vi.fn(),
  registrarMovimientoDesdeVender: vi.fn(),
  cargarCotizacionDesdeVender: vi.fn(),
}))

const base = {
  id: 'a1', sku: 'FUN-1', nombre: 'Funda iPhone', precio: '1000', moneda: 'ARS' as const,
  stock: '5', esProducto: true, llevaSerie: false,
}

let contenedor: HTMLDivElement
let raiz: Root

beforeEach(() => {
  // React pide este flag para que `act` no avise en cada render.
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  // jsdom no implementa estas dos, y la pantalla las usa al montarse.
  window.matchMedia ??= ((q: string) => ({
    matches: false, media: q, addEventListener() {}, removeEventListener() {},
    addListener() {}, removeListener() {}, onchange: null, dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} }
  contenedor = document.createElement('div')
  document.body.appendChild(contenedor)
  raiz = createRoot(contenedor)
  toastWarning.mockClear()
})

afterEach(() => {
  act(() => raiz.unmount())
  contenedor.remove()
})

/** Monta la pantalla y escribe el código en el buscador. */
async function escribir(
  articulo: typeof base & { sinCosto: boolean },
  opciones: { puedeCargarCosto?: boolean } = {},
): Promise<HTMLInputElement> {
  buscarArticulos.mockResolvedValue([articulo])
  const { PuntoDeVenta } = await import('./punto-de-venta')
  await act(async () => {
    raiz.render(
      <SidebarProvider>
        <PuntoDeVenta
          planes={[]}
          caja={null}
          cotizacion={{ historial: [], vieja: true, puedeCargar: false }}
          puedeCargarCosto={opciones.puedeCargarCosto ?? false}
        />
      </SidebarProvider>,
    )
  })
  const input = contenedor.querySelector<HTMLInputElement>('#buscar')!
  await act(async () => {
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
    set.call(input, 'FUN-1')
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  return input
}

/** Escribe el código y manda Enter, como un lector de códigos de barras. */
async function escanear(articulo: typeof base & { sinCosto: boolean }) {
  const input = await escribir(articulo)
  await act(async () => {
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
  })
}

/** Escribe el código, espera el debounce del buscador (200 ms) para que el
 *  desplegable muestre la fila, y la toca: el camino del mouse y del dedo,
 *  que no pasa por el Enter. */
async function tocarLaFila(
  articulo: typeof base & { sinCosto: boolean },
  opciones: { puedeCargarCosto?: boolean } = {},
) {
  await escribir(articulo, opciones)
  await act(async () => {
    await new Promise((r) => setTimeout(r, 300))
  })
  const fila = [...contenedor.querySelectorAll<HTMLButtonElement>('li button')].find((b) =>
    b.textContent?.includes(articulo.nombre),
  )
  expect(fila, 'el desplegable no mostró la fila').toBeDefined()
  await act(async () => {
    fila!.click()
  })
}

/** Renderiza el contenido del último aviso para poder mirar su link. */
function renderizarAviso(): HTMLDivElement {
  const aviso = document.createElement('div')
  const raizAviso = createRoot(aviso)
  act(() => raizAviso.render(toastWarning.mock.calls.at(-1)![0]))
  return aviso
}

describe('agregar() con un producto sin costo', () => {
  it('el escaneo de un artículo sin costo no lo suma al carrito y avisa', async () => {
    await escanear({ ...base, sinCosto: true })
    expect(toastWarning).toHaveBeenCalledTimes(1)
    // El carrito sigue vacío: el artículo no está en ninguna línea.
    expect(contenedor.querySelector('[role="cell"]')).toBeNull()
  })

  it('el escaneo de un artículo con costo lo suma, sin aviso', async () => {
    await escanear({ ...base, sinCosto: false })
    expect(toastWarning).not.toHaveBeenCalled()
    expect(contenedor.querySelector('[role="cell"]')).not.toBeNull()
  })
})

// El mouse y el dedo: la fila de un producto sin costo NO es `disabled` (sería
// un botón muerto, y el aviso con el link a la ficha sólo existe en
// `agregar()`), sino `aria-disabled`, así que el toque llega a `agregar()`, que
// rechaza y avisa. Sin esto, el dueño en el teléfono no tenía cómo llegar al
// link: sólo el Enter lo mostraba.
describe('tocar la fila de un producto sin costo', () => {
  it('no lo suma al carrito y avisa', async () => {
    await tocarLaFila({ ...base, sinCosto: true })
    expect(toastWarning).toHaveBeenCalledTimes(1)
    expect(contenedor.querySelector('[role="cell"]')).toBeNull()
  })

  it('con el permiso COSTOS, el aviso trae el link a la ficha', async () => {
    await tocarLaFila({ ...base, sinCosto: true }, { puedeCargarCosto: true })
    const link = renderizarAviso().querySelector('a')
    expect(link?.getAttribute('href')).toBe('/inventario/a1')
  })

  it('sin el permiso, el aviso es sólo texto', async () => {
    await tocarLaFila({ ...base, sinCosto: true }, { puedeCargarCosto: false })
    const aviso = renderizarAviso()
    expect(aviso.textContent).toContain('no tiene costo cargado')
    expect(aviso.querySelector('a')).toBeNull()
  })

  it('una fila con costo se suma al tocarla, sin aviso', async () => {
    await tocarLaFila({ ...base, sinCosto: false })
    expect(toastWarning).not.toHaveBeenCalled()
    expect(contenedor.querySelector('[role="cell"]')).not.toBeNull()
  })
})
