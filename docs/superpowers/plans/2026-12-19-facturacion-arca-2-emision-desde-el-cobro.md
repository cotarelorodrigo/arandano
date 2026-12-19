# Facturación ARCA, plan 2 de 3: emisión desde el cobro — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Que el cajero de un local con la facturación verificada marque "Facturar" al cobrar (o facture después desde el detalle de la venta) y la venta quede con su comprobante de ARCA —tipo, número, CAE— a nombre del CUIT del local, sin que una falla de ARCA impida cobrar ni que un reintento emita dos.

**Architecture:** La venta se cobra como hoy; la factura se emite **después del commit**, en el mismo pedido y con tope de 20 s. El comprobante es una tabla propia con RLS cuya fila nace `PENDIENTE` con el input fiscal ya armado y guardado; su `id` es la clave de idempotencia de `facturas`, así que cada reintento manda exactamente el mismo input con la misma clave. Todo lo de `facturas` sigue encerrado en `lib/facturacion/arca.ts`, detrás de `PuertoArca`, que crece con `validar`, `emitir` y `recuperar`.

**Tech Stack:** Next.js App Router, TypeScript, Prisma 7 + PostgreSQL con RLS, vitest, `facturas` 0.28.0.

**Spec:** `docs/superpowers/specs/2026-11-29-facturacion-arca-design.md`. Este plan cubre sus decisiones 2, 3, 4, 6, 7, 8, 9 y 10, más la decisión del dueño del 2026-12-19 que cierra el riesgo *"Nada ata un CUIT a un tenant"* (Task 1). La 11 (nota de crédito) es el plan 3.

## Decisiones de este plan

- *(dueño, 2026-12-19)* **Arándano confirma cada CUIT para cada local.** "Verificada" deja de depender sólo de que ARCA conteste: además, Arándano tuvo que confirmar con `npm run delegaciones -- --aceptar` que ese CUIT es de ese local. Se apoya en el paso manual que ya existía (aceptar la designación en ARCA), así que no suma trabajo. Cierra el caso de un local borrado cuyo CUIT carga otro y queda verificado solo. **No cierra** que alguien cargue un CUIT ajeno primero y bloquee a su dueño con "ya está en uso": queda como riesgo, ahora visible porque ese local aparece en la lista de Arándano sin confirmar.
- *(dueño, 2026-12-19)* **La revisión del contador de la regla de reparto (decisión 6) es condición para encender la facturación en producción**, no para construir. La regla vive en una sola función pura (Task 3) con sus tests: si el contador pide otra cosa, se cambia ahí.
- *(dueño, 2026-12-19)* En producción Arándano opera con **el CUIT personal del dueño** por ahora. No cambia código: decide con qué certificado se enciende.
- *(llamada propia)* **Hasta el plan 3, una venta con factura viva no se anula.** Anularla sin nota de crédito dejaría un comprobante fiscal vivo por una venta que el sistema dice que no existió. El mensaje lo dice; el plan 3 levanta el bloqueo.
- *(llamada propia)* **`EN_CONFLICTO` cuenta como factura viva**: bloquea refacturar hasta que soporte lo resuelva, porque no se sabe qué hay en ese número.
- *(llamada propia)* **Los errores de input se atajan antes de crear la fila.** `validar` (el `preview` de `facturas`, sin I/O) corre antes del INSERT: el umbral de identificación del consumidor final o un importe que no cierra vuelven al cajero como mensaje, sin dejar un comprobante muerto.
- *(llamada propia)* Se queda en `facturas` **0.28.0** (la última es 0.29.0). Actualizar es su propio cambio, con el changelog leído; no viaja escondido en éste.

## Global Constraints

- Todo `import` de `facturas` vive en `lib/facturacion/arca.ts` (`test/limite-de-facturas.test.ts`). Cada campo y método se verifica contra `node_modules/facturas/dist/client-n_Bkci4D.d.ts` y `node_modules/facturas/docs/guides/{invoices,avoid-duplicates}.md`, no contra la memoria.
- La llamada a ARCA va **fuera** de toda transacción (retiene una de las 5 conexiones del pool hasta 20 s). Tope: `AbortSignal.timeout(20_000)`, el `TOPE_MS` que ya existe en `arca.ts`.
- La clave de idempotencia es `Comprobante.id`. El input fiscal se arma **una vez**, al crear la fila, y se guarda en `Comprobante.pedido`; los reintentos lo leen de ahí y nunca lo recalculan.
- El CUIT emisor de una emisión nueva sale de la configuración fiscal del tenant de la sesión; el de un reintento, de `Comprobante.cuitEmisor`. Nunca de un dato del navegador.
- Toda emisión pregunta, en este orden: facturación encendida (`puertoArca() !== null`), `funciones.tiene('arca')`, y `puedeFacturar(config)` (Task 1).
- Importes a `facturas` como enteros en centavos. Lo cobrado sale de `pesosEntregados` (`lib/ventas/totales.ts`), **nunca** de `montoEnPesos`.
- Sin datos personales en logs (ids sí; CUIT, DNI, nombres no). Logs de `facturas` en `warn`.
- Migraciones sólo aditivas, con timestamp posterior a `20261215120000_descripcion_de_articulo`. Toda tabla nueva con `tenant_id` lleva la policy `tenant_aislamiento` (`test/rls-cobertura.test.ts`).
- Ningún test del gate habla con ARCA: usan el doble de `test/arca-de-mentira.ts` (Task 4).
- Un solo `vitest` a la vez en toda la máquina.
- Las pantallas nuevas (control "Facturar", tarjeta de comprobante) salen primero de Juice con `reference_ids: ["gen_GuF9ImNzSSKsLZdTtD0CRjqf"]`: de Juice se toma composición y jerarquía; colores, fuentes y radios salen de `app/globals.css` y `docs/sistema-de-diseno.md`.
- Producción queda con la facturación apagada: este plan no toca `/srv/arandano/prod/.env`.

## Review Focus

1. **Doble submit del cobro con "Facturar" marcado** (doble click, F5, reintento de red con la misma `clave`) → una venta y **un** comprobante; el segundo pedido devuelve el mismo. (Task 6, test `cobrar repetido no factura dos veces`)
2. **Dos "Reintentar" casi simultáneos sobre un indeterminado** → ARCA recibe a lo sumo una emisión por clave y la fila termina en un solo estado coherente; nunca dos autorizados. (Task 5, test `dos reintentos a la vez`)
3. **Anular o corregir pagos mientras la factura se está emitiendo** → la anulación espera el lock de la venta y, al verla facturada, se niega; nunca queda una venta anulada con factura autorizada. (Task 8, test `anular choca con una factura recién creada`)
4. **Reintentar dos semanas después un pendiente con fecha vieja** → no emite con la fecha vieja ni con una nueva bajo la misma clave: queda `CERRADO_SIN_EMITIR` y se ofrece "Volver a facturar", que crea otro comprobante con la fecha de hoy. (Task 5, test `pendiente fuera de ventana se cierra`)
5. **Venta en dólares cobrada con pesos a una cotización distinta de la del artículo** → el ítem en dólares se factura a lo que efectivamente se cobró en pesos, y la suma de ítems es exactamente lo cobrado al centavo. (Task 3, test `ítem en dólares cobrado en pesos`)

---

### Task 1: Arándano confirma el CUIT de cada local

**Files:**
- Create: `prisma/migrations/20261219120000_aceptacion_de_delegacion/migration.sql`
- Modify: `prisma/schema.prisma` (modelo `ConfiguracionFiscal`), `lib/facturacion/configuracion.ts`, `lib/facturacion/verificar.ts`, `lib/facturacion/errores.ts`, `scripts/delegaciones.mts`, `app/(app)/facturacion/cuerpo.tsx` (texto del estado)
- Test: `test/facturacion-verificar.test.ts`, `test/facturacion-configuracion.test.ts`, `scripts/delegaciones.binario.test.ts`

**Interfaces — Produces:**

```ts
// lib/facturacion/configuracion.ts
export type ConfiguracionFiscalDelLocal = { /* lo de hoy */ delegacionAceptadaEn: Date | null }
/** La única pregunta que hace quien emite. */
export function puedeFacturar(c: ConfiguracionFiscalDelLocal | null): boolean // estado === 'VERIFICADA' && delegacionAceptadaEn !== null

// lib/facturacion/verificar.ts
export type ResultadoDeVerificar =
  | { estado: 'VERIFICADA' }
  | { estado: 'SIN_VERIFICAR'; codigo: 'DELEGACION_FALTA' | 'CONFIRMACION_FALTA' | 'ARCA_NO_RESPONDE'; mensaje: string }
```

Columna nueva: `delegacion_aceptada_en TIMESTAMPTZ(3)` nullable (`delegacionAceptadaEn` en Prisma), con comentario que cuente la decisión. Sin backfill: en producción no hay filas (la pantalla está apagada) y una fila de dev verificada con la regla vieja no factura porque `puedeFacturar` pide las dos cosas.

- [ ] **Step 1: Tests que fallan.**
  - `verificar: ARCA contesta pero Arándano no confirmó → CONFIRMACION_FALTA`: config guardada, doble que responde `0`, `delegacion_aceptada_en` NULL → `{ estado: 'SIN_VERIFICAR', codigo: 'CONFIRMACION_FALTA' }`; la fila queda `SIN_VERIFICAR`, con `ultimo_error` = el mensaje y `delegacion_avisada_en` NO NULL (así aparece en la lista de Arándano aunque el dueño no haya tocado "Ya delegué").
  - `verificar: ARCA contesta y Arándano confirmó → VERIFICADA`: con `delegacion_aceptada_en = now()` → `VERIFICADA`.
  - `cambiar el CUIT borra la confirmación; cambiar sólo el punto de venta no`.
  - `puedeFacturar`: `false` para `null`, para `SIN_VERIFICAR` con confirmación y para `VERIFICADA` sin confirmación; `true` sólo con las dos.
  - `delegaciones --aceptar`: con un local cuyo CUIT es `20111111112`, `--aceptar <subdominio> 20-11111111-2` → exit 0 y la columna queda con fecha; con un CUIT que no es el de ese local → exit 1, mensaje `Ese local no tiene cargado ese CUIT.` y la fila intacta.
  - `delegaciones` sin argumentos lista los locales con `delegacion_aceptada_en IS NULL AND delegacion_avisada_en IS NOT NULL`.
- [ ] **Step 2:** `npx vitest run test/facturacion-verificar.test.ts test/facturacion-configuracion.test.ts scripts/delegaciones.binario.test.ts` → FAIL.
- [ ] **Step 3: Implementar.** Migración + schema. En `guardarConfiguracionFiscal`, si cambia el CUIT, `delegacionAceptadaEn: null` además de lo que ya borra. En `verificarDelegacion`, después de que ARCA conteste: si `delegacionAceptadaEn` es NULL, `updateMany` con `estado: 'SIN_VERIFICAR'`, `ultimoError: CONFIRMACION_FALTA_TEXTO` y `delegacionAvisadaEn: config.delegacionAvisadaEn ?? new Date()`, y devolver `CONFIRMACION_FALTA`. Texto exacto:
  `'ARCA ya nos deja facturar por tu CUIT. Falta que Arándano confirme que ese CUIT es de tu local; te avisamos cuando esté. Si pasaron más de 48 horas, escribinos.'`
  En `scripts/delegaciones.mts`, `--aceptar <subdominio> <cuit>`: normaliza el CUIT con `normalizarCuit`, hace `UPDATE configuraciones_fiscales c SET delegacion_aceptada_en = now() FROM tenants t WHERE t.id = c.tenant_id AND t.subdominio = $1 AND c.cuit = $2`; 0 filas → exit 1. El texto de ayuda al final de la lista suma: `Después: npm run delegaciones -- --aceptar <subdominio> <cuit>, y el local toca "Verificar".`
- [ ] **Step 4:** los tests del Step 2 pasan; `npx tsc --noEmit` limpio.
- [ ] **Step 5:** Commit `feat(facturacion): Arándano confirma el CUIT de cada local antes de verificarlo`.

### Task 2: El schema del comprobante

**Files:**
- Create: `prisma/migrations/20261219130000_comprobantes/migration.sql`
- Modify: `prisma/schema.prisma`, `docs/schema.md`
- Test: `test/comprobantes-schema.test.ts`

**Interfaces — Produces** (Prisma):

```prisma
enum TipoComprobante   { FACTURA NOTA_DE_CREDITO }                 // @@map("tipo_comprobante")
enum EstadoComprobante { PENDIENTE AUTORIZADO RECHAZADO INDETERMINADO EN_CONFLICTO CERRADO_SIN_EMITIR } // @@map("estado_comprobante")
enum CondicionReceptor { CONSUMIDOR_FINAL MONOTRIBUTO RESPONSABLE_INSCRIPTO EXENTO NO_ALCANZADO }      // @@map("condicion_receptor")
enum TipoDocumento     { CUIT DNI }                                 // @@map("tipo_documento")

model Comprobante {            // @@map("comprobantes")
  id, tenantId, ventaId                       // uuid(7); venta onDelete: Restrict
  tipo               TipoComprobante
  estado             EstadoComprobante @default(PENDIENTE)
  cuitEmisor         String              // @map("cuit_emisor")
  puntoDeVenta       Int
  tipoDeComprobante  Int?                // 1, 6, 11…; null hasta que ARCA lo asigna
  clase              String?             // 'A' | 'B' | 'C'
  numero             Int?
  cae                String?
  caeVence           DateTime? @db.Date
  fecha              DateTime  @db.Date  // la fecha fiscal del pedido
  importe            Decimal   @db.Decimal(12, 2)
  receptorCondicion  CondicionReceptor
  receptorDocTipo    TipoDocumento?
  receptorDocNumero  String?
  qrUrl              String?
  pedido             Json                // PedidoDeFactura (Task 3), congelado
  error              String?             // el mensaje que se le mostró a la persona
  motivos            Json?               // los issues de ARCA, para soporte
  originalId         String?  @db.Uuid   // la factura que acredita una nota de crédito (plan 3)
  pedidoPorId        String   @db.Uuid   // User, onDelete: Restrict
  creadoEn, actualizadoEn
  @@index([tenantId, ventaId])
}
// Articulo:  alicuotaIva   Decimal? @map("alicuota_iva") @db.Decimal(4, 2)
// Cliente:   documentoTipo TipoDocumento?, documentoNumero String?, condicionIva CondicionReceptor?
```

A mano en el SQL (con un comentario que diga por qué cada uno):
- `CREATE UNIQUE INDEX "comprobantes_una_factura_viva" ON "comprobantes" ("venta_id") WHERE "tipo" = 'FACTURA' AND "estado" IN ('PENDIENTE','INDETERMINADO','AUTORIZADO','EN_CONFLICTO');`
- `CHECK ("estado" <> 'AUTORIZADO' OR ("numero" IS NOT NULL AND "cae" IS NOT NULL AND "cae_vence" IS NOT NULL))`
- `CHECK ("cuit_emisor" ~ '^[0-9]{11}$')`, `CHECK ("receptor_doc_numero" IS NULL OR "receptor_doc_numero" ~ '^[0-9]{7,11}$')`, el mismo `CHECK` de alícuotas de `configuraciones_fiscales` sobre `articulos.alicuota_iva`, y `CHECK ("documento_numero" IS NULL OR "documento_numero" ~ '^[0-9]{7,11}$')` en `clientes`.
- La policy `tenant_aislamiento` sobre `comprobantes`, idéntica a la de `configuraciones_fiscales`.

- [ ] **Step 1: Tests que fallan** — `test/comprobantes-schema.test.ts`, como `arandano_app` contra la base efímera:
  - `una venta no tiene dos facturas vivas`: el segundo INSERT `PENDIENTE` sobre la misma venta falla con 23505; con la primera en `RECHAZADO` o `CERRADO_SIN_EMITIR`, el segundo entra.
  - `autorizado exige número y CAE`: un UPDATE a `AUTORIZADO` sin `cae` falla con 23514.
  - `un tenant no ve los comprobantes de otro`: con el tenant B seteado, `SELECT` del comprobante de A devuelve 0 filas.
  - `test/rls-cobertura.test.ts` sigue verde sin tocar su lista blanca.
- [ ] **Step 2:** `npx vitest run test/comprobantes-schema.test.ts test/rls-cobertura.test.ts` → FAIL.
- [ ] **Step 3:** Escribir schema y migración (`npx prisma migrate dev --create-only --name comprobantes`, completar el SQL a mano); `docs/schema.md` suma `comprobantes` y las tres columnas nuevas.
- [ ] **Step 4:** tests pasan; `npx prisma migrate status` sin pendientes; `npx tsc --noEmit` limpio.
- [ ] **Step 5:** Commit `feat(facturacion): tabla de comprobantes con una sola factura viva por venta`.

### Task 3: Armar el pedido fiscal de una venta (puro)

**Files:**
- Create: `lib/facturacion/pedido.ts`
- Modify: `lib/facturacion/puerto.ts` (sólo los tipos de abajo), `lib/facturacion/errores.ts` (código `IMPORTE_INVALIDO`)
- Test: `lib/facturacion/pedido.test.ts`

**Interfaces — Produces:**

```ts
// lib/facturacion/puerto.ts — tipos propios, sin nada de `facturas`
export type Receptor = {
  condicion: 'CONSUMIDOR_FINAL' | 'MONOTRIBUTO' | 'RESPONSABLE_INSCRIPTO' | 'EXENTO' | 'NO_ALCANZADO'
  documento: { tipo: 'CUIT' | 'DNI'; numero: string } | null   // obligatorio salvo CONSUMIDOR_FINAL
}
export type ItemFiscal = { descripcion: string; centavos: number; alicuota: string | null } // '21', '10.5'…; null = sin IVA (clase C)
export type PedidoDeFactura = {
  emisor: 'MONOTRIBUTO' | 'RESPONSABLE_INSCRIPTO' | 'EXENTO' | 'NO_ALCANZADO'
  puntoDeVenta: number
  fecha: string                                                   // YYYY-MM-DD, Argentina
  concepto: 'PRODUCTOS' | 'SERVICIOS' | 'PRODUCTOS_Y_SERVICIOS'
  receptor: Receptor
  items: ItemFiscal[]
  totalCentavos: number
}

// lib/facturacion/pedido.ts
export type VentaParaFacturar = {
  items: { descripcion: string; cantidad: string; precioUnitario: string; moneda: 'ARS' | 'USD';
           tipoArticulo: 'PRODUCTO' | 'SERVICIO'; alicuota: string | null }[]
  pagos: { moneda: 'ARS' | 'USD'; cubre: 'ARS' | 'USD'; monto: string; cotizacion: string }[]
}
export function armarPedido(e: {
  venta: VentaParaFacturar
  config: Pick<ConfiguracionFiscalDelLocal, 'condicion' | 'puntoDeVenta' | 'alicuotaPorDefecto'>
  receptor: Receptor
  fecha: string
}): PedidoDeFactura
```

La regla de reparto (decisión 6 del spec; **la revisa el contador antes de encender producción**, y el comentario de la función lo dice):

1. Por cada pago, sus centavos en pesos: `dineroEnCentavos(pesosEntregados(p).toFixed(2))`. Se apilan por `cubre`: `pilaArs` y `pilaUsd`.
2. Cada pila se reparte entre los ítems de su moneda en proporción a `cantidad × precioUnitario`: `Math.floor(pila × peso / Σpesos)`. Los centavos que sobran van al ítem de mayor peso; ante un empate, al primero.
3. Los ítems con 0 centavos no viajan. `totalCentavos = pilaArs + pilaUsd`; si da 0 → `ErrorFiscal('IMPORTE_INVALIDO', 'Esta venta no tiene nada cobrado para facturar.')`.
4. `alicuota`: para `RESPONSABLE_INSCRIPTO`, la del ítem o la del local; para el resto, `null`.
5. `concepto`: sólo `PRODUCTO` → `PRODUCTOS`; sólo `SERVICIO` → `SERVICIOS`; mezcla → `PRODUCTOS_Y_SERVICIOS`.

- [ ] **Step 1: Tests que fallan** — `lib/facturacion/pedido.test.ts`:
  - `el recargo se reparte con la regla`: monotributo, ítems ARS de 1000 y 3000, un pago ARS de 4400 → centavos `[110000, 330000]`, total `440000`, alícuotas `null`.
  - `los centavos sobrantes van al ítem más pesado, el primero ante empate`: tres ítems de 100,00 y un pago de 100,00 → `[3334, 3333, 3333]`.
  - `ítem en dólares cobrado en pesos`: ítem USD 100 ×1 y ítem ARS 50000 ×1; pagos ARS 50000 `cubre ARS` y ARS 148500 `cubre USD` con cotización 1485 → el ítem USD lleva `14850000` y el ARS `5000000`; total `19850000`.
  - `pago en dólares que cubre dólares`: ítem USD 100, pago USD 100 a cotización 1450 → `14500000`.
  - `alícuotas de un responsable inscripto`: ítem con `'10.5'` la conserva; ítem `null` toma `'21'` del local.
  - `concepto según los ítems` (tres casos).
  - `nada cobrado → IMPORTE_INVALIDO`.
  - `la suma de los ítems es siempre el total` (5 ventas armadas a mano con precios con centavos, incluidos tres ítems de 33,33).
- [ ] **Step 2:** `npx vitest run lib/facturacion/pedido.test.ts` → FAIL.
- [ ] **Step 3:** Implementar. Sin Prisma ni base: recibe texto y devuelve enteros.
- [ ] **Step 4:** pasa.
- [ ] **Step 5:** Commit `feat(facturacion): armar el pedido fiscal repartiendo lo cobrado entre los ítems`.

### Task 4: El puerto emite, valida y recupera

**Files:**
- Modify: `lib/facturacion/puerto.ts`, `lib/facturacion/arca.ts`
- Create: `test/arca-de-mentira.ts` (el doble compartido), `test/facturacion-traduccion.test.ts`
- Modify: los dobles que ya implementan `PuertoArca` (`test/facturacion-verificar.test.ts`, `app/(app)/facturacion/acciones.test.ts`) pasan a usar `test/arca-de-mentira.ts`
- Test: `test/facturacion-traduccion.test.ts`, `lib/facturacion/arca.integracion.test.ts` (opcional, apagado)

**Interfaces — Produces:**

```ts
// lib/facturacion/puerto.ts
export type ConsultaPendiente = 'NO_ENCONTRADO' | 'INCOMPLETO' | 'FALLO' | 'CORTADO' | 'BLOQUEADO' | 'SUPERADO'
export type ResultadoDeEmision =
  | { tipo: 'AUTORIZADO'; tipoDeComprobante: number; clase: 'A' | 'B' | 'C'; numero: number;
      cae: string; caeVence: string; fecha: string; qrUrl: string | null }
  | { tipo: 'RECHAZADO'; motivos: { codigo: string | null; mensaje: string }[] }
  | { tipo: 'INDETERMINADO'; consulta: ConsultaPendiente }
  | { tipo: 'EN_CONFLICTO'; numero: number }
export type FallaDeDatos = 'FUERA_DE_FECHA' | 'FALTA_IDENTIFICAR' | 'IMPORTE_DISTINTO' | 'OTRA'
export class ErrorDeDatosFiscales extends Error { constructor(readonly falla: FallaDeDatos, mensaje: string) }

export type PuertoArca = {
  ultimoAutorizado(/* sin cambios */): Promise<number>
  /** Sin I/O. Lanza ErrorDeDatosFiscales si `facturas` rechazaría el input,
   *  o si `amounts.sentTotal` difiere de `pedido.totalCentavos` (IMPORTE_DISTINTO). */
  validar(e: { cuitRepresentado: string; pedido: PedidoDeFactura }): void
  /** Lanza ErrorDeArca (no llegó a ARCA) o ErrorDeDatosFiscales (input). */
  emitir(e: { cuitRepresentado: string; pedido: PedidoDeFactura; clave: string }): Promise<ResultadoDeEmision>
  /** Nunca emite. `SIN_RESERVA` = esa clave nunca reservó número. */
  recuperar(e: { cuitRepresentado: string; clave: string }): Promise<ResultadoDeEmision | { tipo: 'SIN_RESERVA' }>
}

// lib/facturacion/arca.ts — exportadas sólo para test/facturacion-traduccion.test.ts, como `fallaDe`
export function aInputDeFacturas(p: PedidoDeFactura): IssueInput
export function resultadoDe(o: IssueOutcome): ResultadoDeEmision
export function fallaDeDatos(e: unknown): FallaDeDatos | null   // null = no es ArcaInputError

// test/arca-de-mentira.ts
export function arcaDeMentira(guion?: Partial<{ ultimoAutorizado: number | FallaDeArca;
  emitir: (ResultadoDeEmision | ErrorDeArca | ErrorDeDatosFiscales)[];   // uno por llamada, en orden
  recuperar: (ResultadoDeEmision | { tipo: 'SIN_RESERVA' } | ErrorDeArca)[];
  validar: ErrorDeDatosFiscales | null }>): PuertoArca & { llamadas: { metodo: string; clave?: string; cuit: string }[] }
```

Traducción (verificar cada nombre contra los `.d.ts` antes de escribirla):
- `aInputDeFacturas`: `issuer` en minúsculas (`'monotributo'`…); `salesPoint`; `date: fecha`; `concept`: `'products' | 'services' | 'products_and_services'`; si hay servicios, `service: { from: fecha, to: fecha, dueDate: fecha }`; `to`: `{ condition: 'consumidor_final', dni? , cuit? }` o `{ condition: '<condición>', cuit }`; `items`: alícuota `null` → `{ amount: centavos, description }`, si no → `{ gross: centavos, vat: Number(alicuota), description }`.
- `resultadoDe`: `authorized` (las dos variantes, `recoveredByMatch` incluido) → `AUTORIZADO` con `voucher.{voucherType, voucherClass, number, cae, caeExpiry, date, qr}`; `rejected` → `RECHAZADO` con `issues[].{code, message}`; `indeterminate` → `INDETERMINADO` con `lookup.kind` `not_found|incomplete|failed|aborted|blocked|superseded` → `NO_ENCONTRADO|INCOMPLETO|FALLO|CORTADO|BLOQUEADO|SUPERADO`; `conflict` → `EN_CONFLICTO` con `attempted.number`.
- `fallaDeDatos`: `ArcaInputError` con `ARCA_INPUT_DATE_OUTSIDE_WINDOW` → `FUERA_DE_FECHA`; el código que lanza el umbral de identificación del consumidor final (leer `docs/guides/invoices.md`, alrededor de la línea 206, y confirmarlo con un `preview` de ARS 10.000.000 sin documento en el test) → `FALTA_IDENTIFICAR`; el resto de `ArcaInputError` → `OTRA`.
- `recuperar`: `ArcaInputError` con `ARCA_INPUT_RESERVATION_NOT_FOUND` → `{ tipo: 'SIN_RESERVA' }`.
- `emitir` y `recuperar` pasan `{ idempotencyKey/clave, representedTaxId, abortSignal: AbortSignal.timeout(TOPE_MS) }`; lo que no sea `ArcaInputError` pasa por `fallaDe` y sale como `ErrorDeArca`, con el mismo `log.warn` de autenticación que ya tiene `ultimoAutorizado`.

- [ ] **Step 1: Tests que fallan** — `test/facturacion-traduccion.test.ts` (importa `arca.ts`; no llama a ARCA: construye outcomes a mano con la forma de los tipos):
  - `aInputDeFacturas` para monotributo/productos/consumidor final, para RI con dos alícuotas y CUIT del receptor, y para servicios (lleva `service` con las tres fechas iguales).
  - `resultadoDe` para cada `kind` y cada `lookup.kind` (once casos).
  - `fallaDeDatos` para fuera de ventana, umbral de identificación, otro `ArcaInputError` y un `Error` cualquiera (`null`).
- [ ] **Step 2:** `npx vitest run test/facturacion-traduccion.test.ts` → FAIL.
- [ ] **Step 3:** Implementar en `puerto.ts` y `arca.ts`; crear `test/arca-de-mentira.ts` y migrar los dobles existentes.
- [ ] **Step 4:** `npx vitest run test/facturacion-traduccion.test.ts test/facturacion-verificar.test.ts "app/(app)/facturacion"` pasa; `test/limite-de-facturas.test.ts` sigue verde; `npx tsc --noEmit` limpio.
- [ ] **Step 5: Integración opcional** — en `lib/facturacion/arca.integracion.test.ts` (ya apagado salvo `ARCA_INTEGRACION=1`) agregar `emite una Factura C de ARS 1 representando a ARCA_CUIT_REPRESENTADO_PRUEBA`: `emitir` → `AUTORIZADO`; un segundo `emitir` con la misma clave → el mismo número; `recuperar` → `AUTORIZADO`. Si la variable falta, el caso se saltea. Correrlo a mano una vez y anotar el resultado (fecha, últimos 4 dígitos del CUIT, número) en *Lo primero que hay que verificar* del spec: cierra "emitir representando".
- [ ] **Step 6:** Commit `feat(facturacion): el puerto de ARCA valida, emite y recupera comprobantes`.

### Task 5: El motor de comprobantes

**Files:**
- Create: `lib/facturacion/comprobantes.ts`
- Modify: `lib/facturacion/errores.ts`
- Test: `test/facturacion-comprobantes.test.ts`

**Interfaces — Consumes:** `armarPedido` (Task 3), `PuertoArca`/`ResultadoDeEmision`/`ErrorDeDatosFiscales` (Task 4), `puedeFacturar` (Task 1), `hoyEnArgentina()` (`lib/formato/fechas.ts`), `FuncionesDelLocal['tiene']`.

**Interfaces — Produces:**

```ts
// lib/facturacion/errores.ts suma:
// 'SIN_PLAN' | 'SIN_VERIFICAR' | 'VENTA_ANULADA' | 'VENTA_INEXISTENTE' | 'NO_REINTENTABLE' | 'DATOS_DE_FACTURA'

// lib/facturacion/comprobantes.ts
export type ComprobanteDeVenta = {
  id: string; tipo: 'FACTURA' | 'NOTA_DE_CREDITO'; estado: EstadoComprobante
  clase: 'A' | 'B' | 'C' | null; puntoDeVenta: number; numero: number | null
  cae: string | null; caeVence: string | null; fecha: string; importe: string
  receptor: Receptor; error: string | null; creadoEn: Date
}
export function numeroVisible(c: Pick<ComprobanteDeVenta, 'puntoDeVenta' | 'numero'>): string | null // '00003-00000012'
export async function facturarVenta(e: { tenantId: string; usuarioId: string; ventaId: string; receptor: Receptor;
  arca: PuertoArca | null; funciones: Pick<FuncionesDelLocal, 'tiene'>; fecha?: string }): Promise<ComprobanteDeVenta>
export async function reintentarComprobante(e: { tenantId: string; comprobanteId: string;
  arca: PuertoArca | null; funciones: Pick<FuncionesDelLocal, 'tiene'> }): Promise<ComprobanteDeVenta>
export async function comprobantesDeVenta(tenantId: string, ventaId: string): Promise<ComprobanteDeVenta[]> // más nuevo primero
export async function facturacionParaCobrar(tenantId: string, e: { arca: PuertoArca | null;
  funciones: Pick<FuncionesDelLocal, 'tiene'> }): Promise<{ lista: boolean; condicion: CondicionFiscal | null }>
```

`facturarVenta`, en este orden:
1. Las tres puertas (Global Constraints). Sin facturación → `FACTURACION_APAGADA`; sin plan → `SIN_PLAN` con el texto de `/facturacion`; `!puedeFacturar` → `SIN_VERIFICAR`: `'La facturación del local todavía no está verificada. Revisala en Facturación.'`
2. Transacción de tenant: `SELECT … FROM ventas WHERE id = $1 FOR UPDATE` (el mismo lock que toman anular y corregir pagos, Task 8). Inexistente → `VENTA_INEXISTENTE`; anulada → `VENTA_ANULADA`. Si ya hay una factura viva, **devolverla** sin llamar a ARCA (es lo que hace idempotente al cobro repetido). Cargar ítems (con `articulo.tipo` y `articulo.alicuotaIva`) y pagos; `armarPedido` con `fecha ?? hoyEnArgentina()`; `arca.validar(...)` (un `ErrorDeDatosFiscales` sale como `ErrorFiscal('DATOS_DE_FACTURA', <mensaje>)`, sin fila; para `FALTA_IDENTIFICAR`: `'Para este importe ARCA pide identificar al comprador: cargá su DNI o CUIT.'`); INSERT `PENDIENTE` con el pedido; si hay documento y la venta tiene cliente, copiarlo a `clientes.documento_*` y `condicion_iva`. Un 23505 del índice de factura viva (carrera) → leer y devolver la viva.
3. Fuera de la transacción: `emitirYGuardar`.

`emitirYGuardar(comprobante, cuit)` y lo que deja cada resultado (todo UPDATE con `WHERE id = $1 AND estado = <el que se leyó>`; si no toca filas, devolver lo que haya en la base):

| Sale de `emitir` | Estado | `error` (texto exacto) |
|---|---|---|
| `AUTORIZADO` | `AUTORIZADO` + tipo, clase, número, CAE, vence, QR | `null` |
| `RECHAZADO` | `RECHAZADO`, `motivos` guardados | `'ARCA rechazó la factura: <mensajes unidos por "; ">. Si habla del punto de venta, corregilo en Facturación y volvé a facturar.'` |
| `INDETERMINADO` | `INDETERMINADO` | `'No sabemos si ARCA la emitió. Tocá Reintentar: primero le preguntamos a ARCA, nunca se emite dos veces.'` |
| `EN_CONFLICTO` | `EN_CONFLICTO` + `log.error` con ids | `'ARCA tiene otro comprobante en ese número. Lo revisa soporte; no vuelvas a facturar esta venta.'` |
| `ErrorDeArca` `NO_RESPONDE`/`OTRA` | queda `PENDIENTE` | `'ARCA no respondió. La venta está cobrada; tocá Reintentar en unos minutos.'` |
| `ErrorDeArca` `NO_AUTORIZADO` | queda `PENDIENTE`; la config pasa a `SIN_VERIFICAR` con el texto `FALTA_DELEGAR` de `verificar.ts` | `'ARCA ya no nos deja facturar por tu CUIT. Revisá la delegación en Facturación.'` |
| `ErrorDeDatosFiscales` `FUERA_DE_FECHA` | `CERRADO_SIN_EMITIR` | `'Pasó demasiado tiempo para emitirla con su fecha original. Volvé a facturar la venta: sale con la fecha de hoy.'` |
| otro `ErrorDeDatosFiscales` | `CERRADO_SIN_EMITIR` + `log.error` | `'No pudimos armar la factura. Escribinos.'` |

`reintentarComprobante`: puertas de facturación y plan (no la de verificada: un indeterminado se concilia aunque la config haya cambiado). Sólo `PENDIENTE` e `INDETERMINADO`; si no, `NO_REINTENTABLE`. Usa `cuitEmisor` y `pedido` **guardados**. Primero `recuperar`:
- `SIN_RESERVA` o `INDETERMINADO/NO_ENCONTRADO` → `emitir` de nuevo (misma clave y mismo pedido) y guardar con la tabla.
- `INDETERMINADO/SUPERADO` → `CERRADO_SIN_EMITIR`, con el texto de `FUERA_DE_FECHA`.
- `INDETERMINADO/BLOQUEADO|FALLO|CORTADO` → sigue `INDETERMINADO`, con el texto de la tabla.
- `INDETERMINADO/INCOMPLETO` → sigue `INDETERMINADO` + `log.error`; texto `'ARCA tiene un comprobante en ese número pero no confirma que sea éste. Lo revisa soporte; no vuelvas a facturar.'`
- `AUTORIZADO`, `RECHAZADO`, `EN_CONFLICTO` → se guardan con la tabla.

- [ ] **Step 1: Tests que fallan** — `test/facturacion-comprobantes.test.ts`, contra la base efímera con `arcaDeMentira`. Fixture: un local monotributo verificado y confirmado, una venta cobrada de dos ítems.
  - Puertas: apagada, sin plan, sin confirmar (`delegacion_aceptada_en` NULL con estado `VERIFICADA`) → cada error, sin fila y sin llamadas al doble.
  - `autorizada`: queda `AUTORIZADO` con número y CAE; el doble recibió `clave === comprobante.id` y el CUIT de la config.
  - Una prueba por fila de la tabla (estado y `error` exactos).
  - `NO_AUTORIZADO baja la config a SIN_VERIFICAR`.
  - `falta identificar no crea fila`: `validar` lanza `FALTA_IDENTIFICAR` → `DATOS_DE_FACTURA` con su texto y 0 comprobantes.
  - `facturar dos veces devuelve la misma` (sin segunda llamada a `emitir`); `facturar dos veces en paralelo` (`Promise.all`) → un solo comprobante y una sola llamada.
  - `venta anulada no se factura`.
  - `rechazada permite volver a facturar con otra clave`.
  - `reintentar`: cada rama de la lista, incluido `pendiente fuera de ventana se cierra` (`recuperar` → `SIN_RESERVA`, `emitir` → `FUERA_DE_FECHA` → `CERRADO_SIN_EMITIR`), y que el reintento manda el `pedido` guardado aunque los ítems de la venta hayan cambiado.
  - `dos reintentos a la vez` → a lo sumo una llamada a `emitir` que termina en autorizado; la fila queda `AUTORIZADO`.
  - `un tenant no reintenta el comprobante de otro` → `VENTA_INEXISTENTE`.
  - `facturacionParaCobrar` → `lista` sólo con las tres puertas abiertas.
- [ ] **Step 2:** `npx vitest run test/facturacion-comprobantes.test.ts` → FAIL.
- [ ] **Step 3:** Implementar.
- [ ] **Step 4:** pasa; `npx tsc --noEmit` limpio.
- [ ] **Step 5:** Commit `feat(facturacion): emitir y reintentar la factura de una venta sin duplicar`.

### Task 6: "Facturar" en el cobro

**Files:**
- Modify: `app/(app)/vender/acciones.ts`, `app/(app)/vender/page.tsx`, `app/(app)/vender/punto-de-venta.tsx` (y su CSS de cobro si hace falta)
- Create: `app/(app)/vender/facturar.tsx` (el control y la identificación del comprador)
- Test: `app/(app)/vender/acciones.test.ts`, `app/(app)/vender/facturar.test.tsx`

**Interfaces — Consumes:** `facturarVenta`, `facturacionParaCobrar`, `numeroVisible` (Task 5).

**Interfaces — Produces:**

```ts
export type EstadoCobro = {
  error: string | null
  venta: { id: string; numero: number } | null
  /** null = no se pidió factura. */
  factura: { estado: EstadoComprobante; numero: string | null; clase: 'A' | 'B' | 'C' | null; mensaje: string | null } | null
}
// FormData nuevo: `facturar` ('1' o ausente) y `receptor` (JSON de Receptor; ausente = consumidor final sin identificar)
```

`cobrar`: después de `crearVenta`, si `facturar === '1'`, parsea `receptor` (JSON inválido, condición fuera de la lista, documento que no son 7 a 11 dígitos, o falta de documento en una condición que no es consumidor final → `factura.mensaje` con el error y la venta igual cobrada) y llama `facturarVenta` con `puertoArca()` y `funcionesDelRequest(sesion.tenant)`. **Nada de la factura puede hacer fallar el cobro**: un `ErrorFiscal` va a `factura.mensaje`; cualquier otro error, `log.error` y `factura.mensaje = 'No pudimos facturar. La venta está cobrada: facturala desde su detalle.'`. `error` sigue `null`.

UI (primero el diseño en Juice, ver Global Constraints): el control sólo existe si `facturacionParaCobrar(...).lista`; arranca **apagado** en cada venta nueva. Encendido, ofrece "Identificar al comprador" plegado (condición + DNI o CUIT). El cartel de venta cobrada suma una línea: autorizada → `Factura <clase> <número> · CAE <cae>`; si no, el `mensaje` y un enlace a `/ventas/<id>`.

- [ ] **Step 1: Tests que fallan.**
  - `acciones.test.ts` (con `vi.mock('@/lib/facturacion/arca')` como en `app/(app)/facturacion/acciones.test.ts`, devolviendo `arcaDeMentira`): `sin facturar no crea comprobante`; `facturar autorizada devuelve número y clase`; `ARCA caído: venta cobrada y factura pendiente` (`error: null`, `factura.estado: 'PENDIENTE'`); `receptor ilegible: venta cobrada y mensaje`; `cobrar repetido no factura dos veces` (misma `clave` dos veces → un comprobante, una llamada a `emitir`).
  - `facturar.test.tsx`: no se renderiza con `lista: false`; arranca apagado; con DNI cargado postea `receptor` con `{ condicion: 'CONSUMIDOR_FINAL', documento: { tipo: 'DNI', numero } }`.
- [ ] **Step 2:** `npx vitest run "app/(app)/vender/acciones.test.ts" "app/(app)/vender/facturar.test.tsx"` → FAIL.
- [ ] **Step 3:** Diseño en Juice; implementar.
- [ ] **Step 4:** pasan, y todo `app/(app)/vender` sigue verde.
- [ ] **Step 5:** Commit `feat(vender): facturar a ARCA al cobrar`.

### Task 7: El comprobante en el detalle y en el listado de ventas

**Files:**
- Modify: `app/(app)/ventas/[id]/page.tsx` (reemplaza el `'Sin factura ARCA'` fijo de la línea 318), `app/(app)/ventas/acciones.ts`, `app/(app)/ventas/page.tsx`, `app/(app)/ventas/chip-estado.tsx`, `lib/ventas/` (la consulta del listado), `docs/pantallas.md`
- Create: `app/(app)/ventas/[id]/comprobante.tsx`
- Test: `app/(app)/ventas/[id]/page.test.tsx`, `app/(app)/ventas/acciones.test.ts`, `app/(app)/ventas/page.test.tsx`

**Interfaces — Produces:**

```ts
// app/(app)/ventas/acciones.ts — exigirSesion, como `cobrar`: factura quien puede cobrar (spec, decisión 16)
export type EstadoFactura = { error: string | null; aviso: string | null }
export async function facturarDesdeDetalle(_e: EstadoFactura, datos: FormData): Promise<EstadoFactura> // ventaId, receptor
export async function reintentarFactura(_e: EstadoFactura, datos: FormData): Promise<EstadoFactura>    // comprobanteId
```

La tarjeta "Comprobante" muestra la factura viva (o la última) con su estado y `error`; botón **Reintentar** para `PENDIENTE`/`INDETERMINADO`; **Facturar** (o **Volver a facturar** tras `RECHAZADO`/`CERRADO_SIN_EMITIR`) si no hay viva, la venta no está anulada y `facturacionParaCobrar` está `lista`, con el receptor precargado desde el cliente de la venta si tiene documento. Los intentos anteriores se listan debajo, plegados. El listado de `/ventas` suma al chip de cada fila `Facturada` (autorizada) o `Factura pendiente` (pendiente, indeterminada, en conflicto), leyendo la factura viva en la misma consulta, sin una query por fila.

- [ ] **Step 1: Tests que fallan:** la tarjeta para cada estado (texto y botón esperados); `Facturar` ausente con `lista: false` y en venta anulada; `reintentarFactura` sobre un comprobante de otro tenant → `'Esa venta no existe.'` (el mismo `NO_EXISTE` de este archivo); un uuid mal formado → lo mismo sin tocar la base; el chip del listado para una venta autorizada y una pendiente.
- [ ] **Step 2:** correr esos tests → FAIL.
- [ ] **Step 3:** Diseño en Juice; implementar; `docs/pantallas.md` describe la tarjeta y el chip.
- [ ] **Step 4:** pasan; todo `app/(app)/ventas` verde.
- [ ] **Step 5:** Commit `feat(ventas): estado de la factura ARCA en el detalle y el listado`.

### Task 8: Una venta facturada no se corrige ni se anula

**Files:**
- Modify: `lib/ventas/anular.ts`, el motor de corrección de pagos que llama `corregirPagos` (`lib/ventas/correccion.ts`/`lib/ventas/editar.ts`, el que abre la transacción), `lib/ventas/errores.ts`
- Test: `test/ventas-facturadas.test.ts`

**Interfaces — Produces:** códigos `ErrorDeVenta` nuevos `VENTA_FACTURADA` y `VENTA_FACTURADA_SIN_NC`.

Las dos transacciones toman primero `SELECT id FROM ventas WHERE id = $1 FOR UPDATE` (el mismo lock que `facturarVenta`) y después miran si hay factura viva:
- corregir pagos → `VENTA_FACTURADA`: `'Esta venta ya tiene factura. Para cambiar sus pagos hay que anularla y cobrarla de nuevo.'`
- anular → `VENTA_FACTURADA_SIN_NC`: `'Esta venta tiene factura ARCA. Anularla tiene que emitir su nota de crédito, y eso todavía no está disponible: por ahora no se puede anular.'` (el plan 3 lo reemplaza por la emisión de la nota de crédito).

`guardarDetalle` y `asignarCliente` no cambian. Una factura `RECHAZADA` o `CERRADO_SIN_EMITIR` no bloquea nada.

- [ ] **Step 1: Tests que fallan:** corregir pagos y anular con factura `AUTORIZADO`, `PENDIENTE` e `INDETERMINADO` → cada error, sin cambios en la venta; con `RECHAZADO` → pasan; `guardarDetalle` sobre una facturada → pasa; `anular choca con una factura recién creada`: con un cliente `pg` aparte como owner, `BEGIN`, `SELECT … FROM ventas WHERE id = $1 FOR UPDATE`, `INSERT` de una factura `PENDIENTE`; lanzar `anularVenta` sin `await`; esperar 200 ms y `COMMIT` → la anulación termina en `VENTA_FACTURADA_SIN_NC` y la venta sigue sin `anulada_en`.
- [ ] **Step 2:** `npx vitest run test/ventas-facturadas.test.ts` → FAIL.
- [ ] **Step 3:** Implementar; las actions existentes ya traducen `ErrorDeVenta` a su cartel.
- [ ] **Step 4:** pasa, y los tests de `lib/ventas` y `app/(app)/ventas` siguen verdes.
- [ ] **Step 5:** Commit `feat(ventas): una venta con factura viva no se corrige ni se anula`.

### Task 9: Alícuota de IVA por artículo

**Files:**
- Modify: `app/(app)/inventario/formularios.tsx`, las actions y el motor de alta/edición de artículos (`lib/inventario/articulos.ts`), la página que arma el formulario
- Test: los tests existentes de ese formulario y ese motor

El campo "Alícuota de IVA" (vacío = la del local, o una de `ALICUOTAS` de `lib/facturacion/alicuotas.ts`) sólo aparece si el local está configurado como `RESPONSABLE_INSCRIPTO`. Un valor fuera de la lista → el `ErrorFiscal('ALICUOTA_INVALIDA')` que ya existe, mostrado en el formulario. El motor lo acepta siempre (un local puede cambiar de condición), pero la pantalla no lo ofrece a quien no discrimina IVA.

- [ ] **Step 1: Tests que fallan:** el campo se ve para RI y no para monotributo; guardar `'10,5'` deja `10.5`; vacío deja `NULL`; `'19'` → error.
- [ ] **Step 2:** correrlos → FAIL.
- [ ] **Step 3:** Implementar.
- [ ] **Step 4:** pasan; todo `app/(app)/inventario` verde.
- [ ] **Step 5:** Commit `feat(inventario): alícuota de IVA por artículo para responsables inscriptos`.

### Task 10: Cierre del ciclo

- [ ] **Step 1:** `npm test`, `npx tsc --noEmit` y `npm run lint` completos, verdes.
- [ ] **Step 2:** En dev, con `.env.dev` (homologación): configurar un local monotributo, confirmarlo con `npm run delegaciones -- --aceptar`, verificar, cobrar con "Facturar" y ver el CAE en el detalle; forzar un reintento cortando la red del contenedor. Anotar lo observado en la entrada del ciclo.
- [ ] **Step 3: Docs.**
  - `docs/contexto/proximos-pasos.md`: el plan 2 pasa a hecho, con sus decisiones *(dueño)* y *(llamada propia)*, lo que se midió en homologación y lo pendiente: **revisión del contador antes de encender producción**, certificado de producción con el CUIT del dueño, vigilancia de su vencimiento, plan 3.
  - `docs/contexto/riesgos-y-decisiones-abiertas.md`: la entrada *"Nada ata un CUIT a un tenant"* pasa a decidida (confirmación de Arándano), conservando el riesgo que queda (un CUIT ajeno cargado primero); se cierra la decisión abierta de numeración fiscal (vive en `comprobantes`).
  - El spec: la decisión 5 suma la confirmación de Arándano.
- [ ] **Step 4:** Commit `docs(facturacion): cierre del plan 2 de ARCA`.
