// @vitest-environment jsdom
//
// La otra mitad de la Task 7 (ver el final de punto-de-venta.test.tsx): que
// `agregar()` no sume al carrito un producto sin costo. Necesita DOM real
// porque el caso que importa es el ESCANEO —Enter en el buscador—, que llega a
// `agregar()` sin pasar por el botón deshabilitado de la fila.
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

/** Monta la pantalla, escribe el código en el buscador y manda Enter, como un
 *  lector de códigos de barras. */
async function escanear(articulo: typeof base & { sinCosto: boolean }) {
  buscarArticulos.mockResolvedValue([articulo])
  const { PuntoDeVenta } = await import('./punto-de-venta')
  await act(async () => {
    raiz.render(
      <SidebarProvider>
        <PuntoDeVenta
          planes={[]}
          caja={null}
          cotizacion={{ historial: [], vieja: true, puedeCargar: false }}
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
  await act(async () => {
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
  })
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
