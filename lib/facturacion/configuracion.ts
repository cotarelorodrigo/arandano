import { Prisma } from '@/generated/prisma/client'
import type { CondicionFiscal, EstadoFiscal } from '@/generated/prisma/client'
import { enTransaccionDeTenant } from '@/lib/tenant/transaccion'
import { alicuotaDeTexto } from './alicuotas'
import { normalizarCuit } from './cuit'
import { ErrorFiscal } from './errores'

/**
 * Los datos fiscales de un local, como los lee el resto de la app.
 *
 * `null` (no esta forma) es "sin configurar". La alícuota va como texto
 * (`'10.5'`, `'21'`) y no como `Decimal`, para que cruce a un componente de
 * cliente sin arrastrar Prisma.
 */
export type ConfiguracionFiscalDelLocal = {
  cuit: string
  condicion: CondicionFiscal
  puntoDeVenta: number
  alicuotaPorDefecto: string | null
  estado: EstadoFiscal
  delegacionAvisadaEn: Date | null
  delegacionAceptadaEn: Date | null
  verificadaEn: Date | null
  ultimoError: string | null
}

const CAMPOS = {
  cuit: true,
  condicion: true,
  puntoDeVenta: true,
  alicuotaPorDefecto: true,
  estado: true,
  delegacionAvisadaEn: true,
  delegacionAceptadaEn: true,
  verificadaEn: true,
  ultimoError: true,
} as const

type Fila = Prisma.ConfiguracionFiscalGetPayload<{ select: typeof CAMPOS }>

function delLocal(f: Fila): ConfiguracionFiscalDelLocal {
  return {
    ...f,
    // `toString()` de un Decimal(4,2) no arrastra ceros: 21.00 → '21'.
    alicuotaPorDefecto: f.alicuotaPorDefecto ? f.alicuotaPorDefecto.toString() : null,
  }
}

/**
 * La única pregunta que hace quien emite. Pide las dos cosas: que ARCA haya
 * contestado por ese CUIT (`VERIFICADA`) Y que Arándano haya confirmado que el
 * CUIT es del local. Con una sola no alcanza: una fila verificada antes de que
 * existiera la confirmación no factura hasta que se la dé.
 */
export function puedeFacturar(c: ConfiguracionFiscalDelLocal | null): boolean {
  return c !== null && c.estado === 'VERIFICADA' && c.delegacionAceptadaEn !== null
}

/**
 * Si la pantalla le ofrece al local elegir la alícuota de IVA de cada artículo:
 * sólo al responsable inscripto, el único que discrimina IVA. Es una decisión
 * de la pantalla, no del motor de artículos, que acepta el campo siempre —un
 * local puede cambiar de condición y su alícuota cargada tiene que sobrevivir—.
 */
export function discriminaIva(c: Pick<ConfiguracionFiscalDelLocal, 'condicion'> | null): boolean {
  return c?.condicion === 'RESPONSABLE_INSCRIPTO'
}

export async function configuracionFiscal(
  tenantId: string,
): Promise<ConfiguracionFiscalDelLocal | null> {
  return enTransaccionDeTenant(tenantId, async (tx) => {
    const f = await tx.configuracionFiscal.findFirst({ select: CAMPOS })
    return f ? delLocal(f) : null
  })
}

function leerPuntoDeVenta(texto: string): number {
  const limpio = texto.trim()
  const n = Number(limpio)
  if (!/^\d{1,5}$/.test(limpio) || n < 1) {
    throw new ErrorFiscal(
      'PUNTO_DE_VENTA_INVALIDO',
      'El punto de venta es un número entre 1 y 99999, el mismo que figura en ARCA.',
    )
  }
  return n
}

function leerAlicuota(texto: string | undefined): Prisma.Decimal {
  const limpio = alicuotaDeTexto(texto)
  if (limpio === null) {
    throw new ErrorFiscal(
      'ALICUOTA_INVALIDA',
      'Elegí la alícuota de IVA que usás por defecto: 0, 2,5, 5, 10,5, 21 o 27 %.',
    )
  }
  return new Prisma.Decimal(limpio)
}

function esP2002(e: unknown): boolean {
  return e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002'
}

/**
 * Carga o corrige los datos fiscales del local.
 *
 * **Qué edición hace perder la verificación.** "Verificada" significa que ARCA
 * contestó representando a ESE CUIT en ESE punto de venta. Si cambia cualquiera
 * de los dos, lo verificado ya no es lo guardado: vuelve a "sin verificar" y se
 * borra también el aviso de delegación, que era por el CUIT anterior. Si lo que cambia es el CUIT, se borra además la confirmación de Arándano. La
 * condición fiscal y la alícuota no son parte de lo que ARCA verificó, así que
 * corregirlas no obliga a rehacer nada.
 *
 * **Responsable inscripto.** Tiene que declarar que emite Factura A común. Quien
 * sólo puede emitir Factura M o A con leyenda no se guarda: la librería emite
 * comprobantes ordinarios, y a ese local ARCA le rechazaría cada Factura A
 * (spec, decisión 7). No contestar la pregunta es lo mismo que contestar que no.
 */
export async function guardarConfiguracionFiscal(e: {
  tenantId: string
  cuit: string
  condicion: CondicionFiscal
  puntoDeVenta: string
  alicuotaPorDefecto?: string
  soloFacturaOrdinaria?: boolean
}): Promise<ConfiguracionFiscalDelLocal> {
  const cuit = normalizarCuit(e.cuit)
  const puntoDeVenta = leerPuntoDeVenta(e.puntoDeVenta)

  let alicuotaPorDefecto: Prisma.Decimal | null = null
  if (e.condicion === 'RESPONSABLE_INSCRIPTO') {
    if (e.soloFacturaOrdinaria !== true) {
      throw new ErrorFiscal(
        'FAMILIA_NO_SOPORTADA',
        'Todavía no soportamos Factura M ni Factura A con leyenda. Si emitís Factura A común, marcalo y volvé a guardar.',
      )
    }
    alicuotaPorDefecto = leerAlicuota(e.alicuotaPorDefecto)
  }

  try {
    return await enTransaccionDeTenant(e.tenantId, async (tx) => {
      const actual = await tx.configuracionFiscal.findFirst({
        select: { id: true, cuit: true, puntoDeVenta: true },
      })
      if (!actual) {
        const creada = await tx.configuracionFiscal.create({
          data: { tenantId: e.tenantId, cuit, condicion: e.condicion, puntoDeVenta, alicuotaPorDefecto },
          select: CAMPOS,
        })
        return delLocal(creada)
      }
      const cambiaLoVerificado = actual.cuit !== cuit || actual.puntoDeVenta !== puntoDeVenta
      const editada = await tx.configuracionFiscal.update({
        where: { id: actual.id },
        data: {
          cuit,
          condicion: e.condicion,
          puntoDeVenta,
          alicuotaPorDefecto,
          ...(cambiaLoVerificado
            ? {
                estado: 'SIN_VERIFICAR' as const,
                verificadaEn: null,
                delegacionAvisadaEn: null,
                ultimoError: null,
              }
            : {}),
          // La confirmación de Arándano es por CUIT, no por punto de venta:
          // otro CUIT es otra persona que hay que volver a confirmar.
          ...(actual.cuit !== cuit ? { delegacionAceptadaEn: null } : {}),
        },
        select: CAMPOS,
      })
      return delLocal(editada)
    })
  } catch (err) {
    // El índice único de `cuit` es GLOBAL y RLS no deja ver la fila del otro
    // local, así que la colisión no se puede preguntar antes: llega como
    // violación del índice. El mensaje no dice de quién es el CUIT: eso sería
    // contarle a un local quién más es cliente de Arándano.
    if (esP2002(err)) {
      throw new ErrorFiscal(
        'CUIT_EN_USO',
        'Ese CUIT ya está cargado en otro local de Arándano. Si es tuyo, escribinos y lo resolvemos.',
      )
    }
    throw err
  }
}

/**
 * El "Ya delegué" del dueño. No cambia el estado: sólo deja la fecha, que es lo
 * que pone al local en la lista de `npm run delegaciones` y lo que cambia el
 * mensaje de una verificación fallida ("falta la parte de Arándano").
 */
export async function avisarDelegacion(tenantId: string): Promise<void> {
  await enTransaccionDeTenant(tenantId, async (tx) => {
    const { count } = await tx.configuracionFiscal.updateMany({
      // `ultimoError` se borra: si decía "falta que delegues", el dueño acaba
      // de decir que ya delegó, y dejarlo en pantalla durante toda la espera
      // es contradecirlo con un dato viejo.
      data: { delegacionAvisadaEn: new Date(), ultimoError: null },
    })
    if (count === 0) {
      throw new ErrorFiscal('SIN_CONFIGURAR', 'Primero cargá los datos fiscales del local.')
    }
  })
}
