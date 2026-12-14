# Facturación ARCA, plan 2 — emisión desde el cobro

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Que el cajero pueda marcar "Facturar" al cobrar (o facturar después desde el detalle de la venta) y la venta quede con su comprobante de ARCA a nombre del CUIT del local, sin que una falla de ARCA impida cobrar ni un reintento emita dos.

**Architecture:** Una tabla nueva `comprobantes_fiscales` (con RLS) guarda cada intento con su input fiscal congelado; la clave de idempotencia de `facturas` es el id de esa fila. `lib/facturacion/armar.ts` (puro) traduce venta + pagos a un input fiscal propio; `lib/facturacion/comprobantes.ts` crea la fila en una transacción, emite **después** del commit por el `PuertoArca` y guarda el resultado. `arca.ts` sigue siendo el único importador de `facturas`.

**Tech Stack:** Next.js App Router (server actions), Prisma + SQL crudo en la migración, `facturas` **0.29.0** exacta, vitest contra el Postgres efímero de `test/postgres-efimero.ts`.

**Spec:** `docs/superpowers/specs/2026-11-29-facturacion-arca-design.md` — este plan implementa las decisiones 2, 3, 4, 6, 7, 8, 9 y 10. La 11 (nota de crédito) es el plan 3.

## Global Constraints

- Todo `import` de `facturas` vive en `lib/facturacion/arca.ts` (`test/limite-de-facturas.test.ts`). `puerto.ts`, `armar.ts`, `formato.ts` y `errores.ts` no importan nada de afuera del repo (lo usan componentes `'use client'`; `test/limite-cliente-servidor.test.ts`).
- `facturas` va con la versión **exacta** `0.29.0` en `package.json`.
- Importes hacia `facturas` en **centavos enteros**. Nunca pesos con decimales.
- Tope de cada llamada a ARCA: `AbortSignal.timeout(20_000)` (`TOPE_MS` de `arca.ts`).
- La emisión ocurre **después del commit** de la venta, nunca dentro de una transacción (decisión 3).
- `idempotencyKey` = `comprobantes_fiscales.id`. Nunca el id de la venta, nunca un CUIT (decisión 9).
- El CUIT emisor sale de `configuraciones_fiscales` del tenant de la sesión, nunca del `FormData` (decisión 12).
- Emitir comprobante **nuevo** exige las tres: `puertoArca() !== null`, `funcionesDelRequest(tenant).tiene('arca')` y configuración fiscal `VERIFICADA`. Reintentar o conciliar uno **existente** exige sólo `puertoArca() !== null` *(llamada propia: resolver una operación ya empezada no es "emitir uno nuevo" del spec de funciones por plan, decisión 11, y dejarla colgada es peor)*.
- Facturas vivas = estado `PENDIENTE`, `INDETERMINADO` o `AUTORIZADO`: a lo sumo una por venta, garantizado por índice único parcial en la base.
- Logs: ids sí; CUIT, DNI o nombres del receptor no (`entorno-y-deploy.md`, *Observabilidad*). Logger de `facturas` en `warn`.
- Migraciones aditivas solamente (expand/contract). Después de cambiar `prisma/schema.prisma`: `scripts/generar-erd.sh --schema=prisma/schema.prisma --salida=docs/schema.md`.
- Un solo vitest a la vez entre worktrees (el Postgres efímero tiene nombre fijo).
- Textos de UI en castellano rioplatense, sin jerga fiscal que el cajero no use ("Factura C 00001-00000012", no "CbteTipo 11").

## Review Focus

1. **Doble click en "Facturar", o dos pestañas** sobre la misma venta: tiene que quedar un solo comprobante vivo y el segundo pedido devolver el primero, no un error. → Task 4, `factura dos veces la misma venta: devuelve la misma fila`.
2. **El cobro repetido con la misma clave de idempotencia y "Facturar" marcado** (red lenta, el navegador reenvía): `crearVenta` devuelve la venta existente; la facturación tampoco puede duplicar. → Task 6, `cobrar dos veces con la misma clave factura una sola vez`.
3. **El local cambia su CUIT o punto de venta entre el intento y el reintento**: el reintento usa la `entrada` y el `cuit_emisor` guardados en la fila, no la configuración actual (si no, `facturas` lanza `ARCA_INPUT_IDEMPOTENCY_MISMATCH` o, peor, emite por otro CUIT). → Task 4, `reintentar usa la entrada guardada aunque cambie la configuración`.
4. **Ítems de regalo (precio 0) o una venta de total 0**: el reparto no puede dividir por cero; una venta sin importe no se factura y lo dice. → Task 3, `un ítem de precio 0 recibe 0` y `venta sin importe: SIN_IMPORTE`.
5. **Venta en dólares cobrada en pesos** (pago `moneda=ARS, cubre=USD`, cotización 1485): lo facturado son los pesos entregados, no `monto × cotizacion` (el bug que documenta `pesosEntregados`). → Task 3, `pago en pesos que cubre dólares factura los pesos entregados`.

---

### Task 0: `facturas` 0.29.0

0.28.1 arregla el TLS de WSFE de **producción** (suites ECDHE) y 0.29.0 cierra el caso de "tres comprobantes para dos ventas" devolviendo `indeterminate` con `lookup.kind === "blocked"`. Las dos importan antes de emitir.

**Files:**
- Modify: `package.json`, `package-lock.json`
- Modify: `test/limite-de-facturas.test.ts:14,45`

- [ ] **Step 1:** En `test/limite-de-facturas.test.ts`, cambiar el esperado a `expect(pkg.dependencies.facturas).toBe('0.29.0')` y el `0.28` del comentario de la línea 14.
- [ ] **Step 2:** `npx vitest run test/limite-de-facturas.test.ts` → FAIL (`0.28.0`).
- [ ] **Step 3:** `npm install --save-exact facturas@0.29.0`.
- [ ] **Step 4:** `npx tsc --noEmit` → sin errores, y `npx vitest run test/limite-de-facturas.test.ts lib/facturacion` → PASS.
- [ ] **Step 5:** Correr a mano el test de integración contra homologación con el comando del comentario de `lib/facturacion/arca.integracion.test.ts` (con `DATABASE_URL` en `@100.64.81.63:5433` y `ARCA_CUIT_REPRESENTADO_DE_PRUEBA=30708673001`) → 3 PASS. Si homologación está caída, anotarlo y seguir: no es gate.
- [ ] **Step 6: Commit** — `chore(facturacion): facturas 0.29.0`

### Task 1: El schema — comprobantes, alícuota por artículo, receptor del cliente

**Files:**
- Modify: `prisma/schema.prisma`
- Create: `prisma/migrations/20261214120000_comprobantes_fiscales/migration.sql`
- Modify: `docs/schema.md` (regenerado)
- Test: `test/facturacion-comprobantes-schema.test.ts`

**Interfaces:**
- Produces (Prisma): `model ComprobanteFiscal` (`@@map("comprobantes_fiscales")`), enums `TipoComprobanteFiscal { FACTURA NOTA_DE_CREDITO }`, `EstadoComprobante { PENDIENTE AUTORIZADO RECHAZADO INDETERMINADO EN_CONFLICTO CERRADO_SIN_EMITIR }`, `CondicionReceptor { CONSUMIDOR_FINAL MONOTRIBUTO RESPONSABLE_INSCRIPTO EXENTO NO_ALCANZADO }`; `Articulo.alicuotaIva Decimal? @db.Decimal(4,2) @map("alicuota_iva")`; `Cliente.cuit String?`, `Cliente.dni String?`, `Cliente.condicionIva CondicionReceptor? @map("condicion_iva")`.

Columnas de `comprobantes_fiscales` (todas `snake_case`, camelCase en Prisma):

| Columna | Tipo | Nota |
|---|---|---|
| `id` | uuid PK, `uuid(7)` | es la `idempotencyKey` |
| `tenant_id` | uuid FK tenants, cascade | RLS |
| `venta_id` | uuid FK ventas, restrict | |
| `tipo` | `tipo_comprobante_fiscal` | `NOTA_DE_CREDITO` lo usa el plan 3; entra ahora para no migrar dos veces |
| `estado` | `estado_comprobante` default `PENDIENTE` | |
| `cuit_emisor` | text, CHECK `^[0-9]{11}$` | copia: no cambia si cambia la configuración |
| `punto_de_venta` | int, CHECK 1..99999 | |
| `clase` | text, CHECK `IN ('A','B','C')` | de la vista previa |
| `tipo_comprobante` | int | código de ARCA (11 = Factura C) |
| `numero` | int null | |
| `cae` | text null | |
| `cae_vencimiento` | date null | |
| `fecha` | date | la del input, fija |
| `importe` | decimal(12,2) | pesos |
| `receptor_condicion` | `condicion_receptor` | copia |
| `receptor_cuit`, `receptor_dni` | text null | copia |
| `entrada` | jsonb | el `EntradaFiscal` congelado (Task 2) |
| `qr_url` | text null | |
| `detalle_error` | text null | para la persona, ya traducido |
| `original_id` | uuid null FK self, restrict | plan 3 |
| `pedido_por_id` | uuid FK users, restrict | |
| `creado_en`, `actualizado_en` | timestamptz(3) | |

SQL a mano en la migración, después de lo que genere `prisma migrate dev --create-only`:
- `CREATE UNIQUE INDEX "comprobantes_fiscales_una_factura_viva" ON "comprobantes_fiscales"("venta_id") WHERE "tipo" = 'FACTURA' AND "estado" IN ('PENDIENTE','INDETERMINADO','AUTORIZADO');` — con un comentario en `schema.prisma` sobre el modelo (Prisma no expresa índices parciales; mismo patrón que `suscripciones`).
- CHECK `comprobantes_fiscales_autorizado_completo`: `estado <> 'AUTORIZADO' OR (numero IS NOT NULL AND cae IS NOT NULL AND cae_vencimiento IS NOT NULL)`.
- CHECK `articulos_alicuota_iva_check`: `alicuota_iva IS NULL OR alicuota_iva IN (0, 2.5, 5, 10.5, 21, 27)` (la misma lista que `lib/facturacion/alicuotas.ts`; agregar la migración nueva al comentario de ese archivo).
- RLS + política `tenant_aislamiento`, copiadas de `20261201120000_configuracion_fiscal`.
- Índice `(tenant_id, venta_id)`.

- [ ] **Step 1: Write the failing test** — `test/facturacion-comprobantes-schema.test.ts`, contra `urlOwner()` con `SET arandano.tenant_id` (ver `test/facturacion-configuracion.test.ts` para el armado de tenant, usuario y venta):
  - `una venta no puede tener dos facturas vivas`: insertar dos `FACTURA` `PENDIENTE` para la misma venta → la segunda falla con código `23505`.
  - `una rechazada no cuenta como viva`: `RECHAZADO` + `PENDIENTE` para la misma venta → ok.
  - `autorizado sin CAE no entra`: `estado='AUTORIZADO', cae=NULL` → `23514`.
  - `alícuota de artículo fuera de la lista no entra`: `UPDATE articulos SET alicuota_iva = 19` → `23514`.
- [ ] **Step 2:** `npx vitest run test/facturacion-comprobantes-schema.test.ts` → FAIL (la tabla no existe).
- [ ] **Step 3:** Modelos y enums en `schema.prisma`; `npx prisma migrate dev --create-only --name comprobantes_fiscales`; renombrar la carpeta a `20261214120000_comprobantes_fiscales`; agregar el SQL a mano de arriba; `npx prisma migrate dev`; regenerar `docs/schema.md`.
- [ ] **Step 4:** `npx vitest run test/facturacion-comprobantes-schema.test.ts test/rls-cobertura.test.ts` → PASS (la tabla nueva tiene `tenant_id` y RLS, así que `rls-cobertura` no necesita entrada nueva).
- [ ] **Step 5: Commit** — `feat(facturacion): la tabla de comprobantes, la alícuota del artículo y el receptor del cliente`

### Task 2: El puerto emite — `emitir`, `conciliar`, `previsualizar`

**Files:**
- Modify: `lib/facturacion/puerto.ts`, `lib/facturacion/arca.ts`
- Test: `test/facturacion-resultados.test.ts`

**Interfaces:**
- Produces, en `puerto.ts` (sin imports):

```ts
export type CondicionEmisor = 'MONOTRIBUTO' | 'RESPONSABLE_INSCRIPTO' | 'EXENTO' | 'NO_ALCANZADO'
export type CondicionDelReceptor = 'CONSUMIDOR_FINAL' | CondicionEmisor
export type ItemFiscal = { centavos: number; alicuota: string | null } // null en clase C
export type EntradaFiscal = {
  condicionEmisor: CondicionEmisor
  puntoDeVenta: number
  fecha: string // YYYY-MM-DD, Buenos Aires
  concepto: 'PRODUCTOS' | 'SERVICIOS' | 'PRODUCTOS_Y_SERVICIOS'
  receptor: { condicion: CondicionDelReceptor; cuit?: string; dni?: string }
  items: ItemFiscal[]
  totalCentavos: number
}
export type Previa = { clase: 'A' | 'B' | 'C'; tipoComprobante: number; fecha: string; totalCentavos: number }
export type ConsultaAbierta = 'VACIO' | 'FALLO' | 'INCOMPLETO' | 'BLOQUEADO' | 'SUPERADO'
export type ResultadoDeEmision =
  | { tipo: 'AUTORIZADO'; numero: number; cae: string; caeVencimiento: string; qr: string | null }
  | { tipo: 'RECHAZADO'; numero: number | null; motivos: string[] }
  | { tipo: 'INDETERMINADO'; numero: number | null; consulta: ConsultaAbierta }
  | { tipo: 'CONFLICTO'; numero: number }
export type CodigoInputFiscal = 'FALTA_IDENTIFICAR' | 'FECHA_FUERA_DE_VENTANA' | 'SIN_RESERVA' | 'OTRO'
export class ErrorDeInputFiscal extends Error { constructor(readonly codigo: CodigoInputFiscal, mensaje: string) }
// PuertoArca suma:
previsualizar(e: { entrada: EntradaFiscal; cuitRepresentado: string }): Previa          // sincrónico; lanza ErrorDeInputFiscal
emitir(e: { clave: string; entrada: EntradaFiscal; cuitRepresentado: string }): Promise<ResultadoDeEmision> // lanza ErrorDeInputFiscal o ErrorDeArca
conciliar(e: { clave: string; cuitRepresentado: string }): Promise<ResultadoDeEmision> // recover(); nunca emite
```

- Produces, en `arca.ts` (exportadas sólo para el test, como `fallaDe`): `entradaDeFacturas(e: EntradaFiscal): IssueInput`, `resultadoDe(o: IssueOutcome): ResultadoDeEmision`, `errorDeInput(e: ArcaInputError): ErrorDeInputFiscal`.

Traducción (verificar cada nombre contra `node_modules/facturas/dist/index.d.ts` de la 0.29.0):
- `entradaDeFacturas`: `issuer` = condición en minúscula (`'monotributo'`…); `to.condition` igual, con `'consumidor_final'`; items `{ gross: centavos, vat: Number(alicuota) }` si `RESPONSABLE_INSCRIPTO`, si no `{ amount: centavos }`; `total: totalCentavos`; `date: fecha`; `concept` en minúscula (`'products'`, `'services'`, `'products_and_services'`); si el concepto no es `PRODUCTOS`, `service: { from: fecha, to: fecha, dueDate: fecha }`.
- `resultadoDe`: `authorized` → `AUTORIZADO` con `voucher.number`, `voucher.cae`, `voucher.caeExpiry`, `voucher.qr ?? null`; `rejected` → `RECHAZADO`, `numero: attempted?.number ?? null`, `motivos` = cada issue como `"<code>: <message>"`; `indeterminate` → `INDETERMINADO` con `lookup.kind` mapeado `not_found→VACIO`, `failed|aborted→FALLO`, `incomplete→INCOMPLETO`, `blocked→BLOQUEADO`, `superseded→SUPERADO`; `conflict` → `CONFLICTO` con `attempted.number`. `default: o satisfies never`.
- `errorDeInput`: `ARCA_INPUT_MISSING_FIELD` con `field === 'to'` → `FALTA_IDENTIFICAR` ("Desde $ 10.000.000 ARCA pide identificar al consumidor final: cargá su DNI o CUIT."); `ARCA_INPUT_DATE_OUTSIDE_WINDOW` → `FECHA_FUERA_DE_VENTANA`; `ARCA_INPUT_RESERVATION_NOT_FOUND` → `SIN_RESERVA`; resto → `OTRO` con el mensaje de la librería (va al log, no a la pantalla).
- `emitir` llama `arca.issue(entradaDeFacturas(entrada), { idempotencyKey: clave, representedTaxId: cuitRepresentado, abortSignal: AbortSignal.timeout(TOPE_MS) })`; `conciliar` llama `arca.recover(clave, { representedTaxId, abortSignal })`; `previsualizar` llama `arca.preview(…, { representedTaxId })` y devuelve `{ clase: voucherClass, tipoComprobante: voucherType, fecha: date, totalCentavos: amounts.sentTotal }`. En los tres, `ArcaInputError` → `errorDeInput`; lo demás que se lance → `ErrorDeArca(fallaDe(e), …)` como ya hace `ultimoAutorizado`.

- [ ] **Step 1: Write the failing test** — `test/facturacion-resultados.test.ts` (sin red: objetos `IssueOutcome` armados a mano):
  - `monotributo va como amount, sin vat`: `entradaDeFacturas({ condicionEmisor: 'MONOTRIBUTO', items: [{ centavos: 150_000, alicuota: null }], … }).items` → `[{ amount: 150_000 }]`, `issuer` → `'monotributo'`.
  - `responsable inscripto va como gross con su alícuota`: `[{ centavos: 11_000_000, alicuota: '21' }, { centavos: 1_100_000, alicuota: '10.5' }]` → `[{ gross: 11_000_000, vat: 21 }, { gross: 1_100_000, vat: 10.5 }]`.
  - `servicios llevan período y vencimiento con la fecha del comprobante`: concepto `SERVICIOS`, fecha `'2026-12-14'` → `service: { from: '2026-12-14', to: '2026-12-14', dueDate: '2026-12-14' }`.
  - `cada lookup.kind cae en su consulta`: los cinco casos de la tabla de arriba.
  - `un rechazo junta los motivos de ARCA`: `issues: [{ code: '10016', message: 'x' }]` → `motivos: ['10016: x']`.
  - `el umbral de identificación es FALTA_IDENTIFICAR`: `new ArcaInputError('…', { code: 'ARCA_INPUT_MISSING_FIELD', field: 'to' })` → `codigo 'FALTA_IDENTIFICAR'`.
  - `la vista previa de verdad, sin red`: con un cliente real armado con `createMemoryStore()` y PEMs de prueba (o el patrón que ya use `test/facturacion-fallas.test.ts`), `preview` de una Factura C de ARS 1 a consumidor final → `clase 'C'`, `tipoComprobante 11`. Si `createArcaClient` exige PEMs válidos, saltear este caso y dejarlo dicho en el test.
- [ ] **Step 2:** `npx vitest run test/facturacion-resultados.test.ts` → FAIL.
- [ ] **Step 3:** Implementar los tipos en `puerto.ts` y las tres funciones + los tres métodos en `arca.ts`. Actualizar el comentario de cabecera de `puerto.ts`: la emisión ya existe y pregunta `tiene('arca')` en `comprobantes.ts`.
- [ ] **Step 4:** `npx vitest run test/facturacion-resultados.test.ts test/limite-de-facturas.test.ts test/limite-cliente-servidor.test.ts` → PASS; `npx tsc --noEmit` limpio (los dobles de `PuertoArca` en `app/(app)/facturacion/acciones.test.ts` ahora necesitan los métodos nuevos: completarlos con `vi.fn()` que lancen si se llaman).
- [ ] **Step 5: Commit** — `feat(facturacion): el puerto emite, concilia y previsualiza`

### Task 3: Armar el input fiscal desde la venta (decisiones 6, 7 y 8)

**Files:**
- Create: `lib/facturacion/armar.ts`
- Test: `lib/facturacion/armar.test.ts`

**Interfaces:**
- Consumes: `EntradaFiscal`, `CondicionEmisor`, `CondicionDelReceptor` (Task 2).
- Produces:

```ts
export type ItemParaFacturar = {
  tipo: 'PRODUCTO' | 'SERVICIO'
  moneda: 'ARS' | 'USD'
  cantidad: string        // Decimal como texto: armar.ts no importa Prisma
  precioUnitario: string
  alicuota: string | null // la del artículo
}
export type PagoParaFacturar = { moneda: 'ARS' | 'USD'; cubre: 'ARS' | 'USD'; monto: string; cotizacion: string }
export function armarEntradaFiscal(e: {
  condicionEmisor: CondicionEmisor
  alicuotaPorDefecto: string | null
  puntoDeVenta: number
  fecha: string
  receptor: EntradaFiscal['receptor']
  items: ItemParaFacturar[]
  pagos: PagoParaFacturar[]
}): EntradaFiscal   // lanza ErrorFiscal('SIN_IMPORTE') si lo cobrado en pesos es 0
export function fechaDeHoyEnBuenosAires(ahora?: Date): string // YYYY-MM-DD
```

- Suma `'SIN_IMPORTE'` a `CodigoErrorFiscal` en `lib/facturacion/errores.ts`: "Esta venta no tiene importe cobrado en pesos para facturar."

Regla (spec, decisión 6), trabajando todo en centavos enteros (`Math.round` sólo al convertir cada pago):
1. Pesos de cada pago = `pesosEntregados` (`lib/ventas/totales.ts`) pasado a centavos. **No** `montoEnPesos`. `armar.ts` no puede importar `totales.ts` (arrastra Prisma): reimplementar la regla de una línea (`moneda === 'ARS' ? monto : monto × cotizacion`, redondeado a centavos) y citar a `pesosEntregados` en el comentario; un test cruza los dos.
2. Pozo ARS = pesos de los pagos con `cubre = 'ARS'`; pozo USD = los de `cubre = 'USD'`.
3. Cada pozo se reparte entre los ítems de su moneda en proporción a `cantidad × precioUnitario` (importe de lista). Por cada ítem: `floor(pozo × lista_i / lista_total)`; los centavos que sobran van al ítem de mayor importe de lista (empate: el primero). Si la lista total del grupo es 0, todo el pozo va al primer ítem del grupo.
4. `totalCentavos` = suma de los dos pozos = suma de los ítems, exacto.
5. Alícuota de cada ítem: sólo si `condicionEmisor === 'RESPONSABLE_INSCRIPTO'`, `item.alicuota ?? alicuotaPorDefecto`; si no, `null`.
6. Concepto: sólo `PRODUCTO` → `PRODUCTOS`; sólo `SERVICIO` → `SERVICIOS`; mezcla → `PRODUCTOS_Y_SERVICIOS`.
7. Ítems con 0 centavos después del reparto se omiten del input (ARCA no los necesita y `facturas` puede rechazar importes 0); si quedan cero ítems, `SIN_IMPORTE`.

- [ ] **Step 1: Write the failing test** — `lib/facturacion/armar.test.ts`:
  - `el ejemplo del contador`: RI; celular ARS 100.000 (21 %) + cargador ARS 10.000 (10,5 %); un pago ARS 121.000 `cubre ARS` → items `[{ centavos: 11_000_000, alicuota: '21' }, { centavos: 1_100_000, alicuota: '10.5' }]`, `totalCentavos 12_100_000`.
  - `los centavos sobrantes van al ítem más caro`: tres ítems ARS 1,00 + un pago ARS 3,01 → `[101, 100, 100]` con el primero como mayor (empate → primero).
  - `pago en pesos que cubre dólares factura los pesos entregados`: ítem USD 100; pago `{ moneda: 'ARS', cubre: 'USD', monto: '148500', cotizacion: '1485' }` → `totalCentavos 14_850_000` (no `148500 × 1485`).
  - `pago en dólares que cubre pesos se convierte a su cotización`: ítem ARS 1.485; pago `{ moneda: 'USD', cubre: 'ARS', monto: '1', cotizacion: '1485' }` → `148_500`.
  - `cada pozo se reparte en su moneda`: un ítem ARS y uno USD, un pago por cada uno → cada ítem recibe sólo su pozo.
  - `un ítem de precio 0 recibe 0 y se omite`: ítems ARS 0 y ARS 100, pago 100 → un solo item de `10_000`.
  - `venta sin importe: SIN_IMPORTE`: un pago de 0 → lanza `ErrorFiscal` con `codigo 'SIN_IMPORTE'`.
  - `monotributo no lleva alícuota aunque el artículo tenga`: `alicuota: '21'` en el ítem, emisor `MONOTRIBUTO` → `alicuota: null`.
  - `RI sin alícuota en el artículo usa la del local`: `alicuota: null`, `alicuotaPorDefecto: '21'` → `'21'`.
  - `el concepto sale de los tipos`: los tres casos.
  - `la misma regla que pesosEntregados`: para las cuatro combinaciones moneda/cubre, centavos de `armar` = `pesosEntregados(...)` × 100.
  - `fechaDeHoyEnBuenosAires`: `new Date('2026-12-15T02:30:00Z')` → `'2026-12-14'`.
- [ ] **Step 2:** `npx vitest run lib/facturacion/armar.test.ts` → FAIL.
- [ ] **Step 3:** Implementar en `lib/facturacion/armar.ts`. El reparto es el único algoritmo que el plan fija: centavos enteros, `floor` por ítem, resto al de mayor lista. Comentario de cabecera: es la regla que el contador revisa (decisión 6) y la única función a cambiar si pide otra (por ejemplo, el recargo como ítem aparte).
- [ ] **Step 4:** `npx vitest run lib/facturacion/armar.test.ts test/limite-cliente-servidor.test.ts` → PASS.
- [ ] **Step 5: Commit** — `feat(facturacion): el input fiscal de una venta, con el reparto de lo cobrado`

### Task 4: Facturar, reintentar y guardar el resultado

**Files:**
- Create: `lib/facturacion/comprobantes.ts`, `lib/facturacion/formato.ts`
- Test: `test/facturacion-comprobantes.test.ts`, `lib/facturacion/formato.test.ts`

**Interfaces:**
- Consumes: `PuertoArca`, `ResultadoDeEmision`, `ErrorDeInputFiscal` (Task 2); `armarEntradaFiscal`, `fechaDeHoyEnBuenosAires` (Task 3); `enTransaccionDeTenant` (`lib/tenant/transaccion.ts`).
- Produces:

```ts
// formato.ts — sin imports, lo usan componentes de cliente
export type ResumenComprobante = {
  id: string
  estado: 'PENDIENTE' | 'AUTORIZADO' | 'RECHAZADO' | 'INDETERMINADO' | 'EN_CONFLICTO' | 'CERRADO_SIN_EMITIR'
  clase: 'A' | 'B' | 'C'
  puntoDeVenta: number
  numero: number | null
  cae: string | null
  caeVencimiento: string | null // YYYY-MM-DD
  qrUrl: string | null
  detalleError: string | null
}
export function numeroFiscal(puntoDeVenta: number, numero: number): string // '00001-00000012'
export function textoDelComprobante(c: ResumenComprobante): string
export function sePuedeReintentar(c: ResumenComprobante): boolean // PENDIENTE | INDETERMINADO
export function sePuedeVolverAFacturar(c: ResumenComprobante | null): boolean // null | RECHAZADO | CERRADO_SIN_EMITIR

// comprobantes.ts
export type ReceptorPedido = { condicion: CondicionDelReceptor; cuit?: string; dni?: string }
export async function facturarVenta(e: {
  tenantId: string; ventaId: string; usuarioId: string
  receptor: ReceptorPedido; arca: PuertoArca; ahora?: Date
}): Promise<ResumenComprobante>
export async function reintentarComprobante(e: {
  tenantId: string; comprobanteId: string; arca: PuertoArca
}): Promise<ResumenComprobante>
export async function facturaDeLaVenta(tenantId: string, ventaId: string): Promise<ResumenComprobante | null> // la viva, o la última
export async function hayFacturaQueBloquea(tx: ClienteTx, ventaId: string): Promise<boolean> // ver Task 5
```

Textos de `textoDelComprobante` (fijos):
- `AUTORIZADO` → `Factura C 00001-00000012 · CAE 7512… · vence 24/12/2026`
- `PENDIENTE` → `Factura pendiente: ARCA no respondió. Reintentala.`
- `INDETERMINADO` → `No sabemos si ARCA la emitió. Reintentá: primero se consulta, nunca se emite dos veces.` (con `INCOMPLETO` o `BLOQUEADO` el `detalleError` lo precisa)
- `RECHAZADO` → `ARCA la rechazó: <detalleError>. Corregí el dato y volvé a facturar.`
- `EN_CONFLICTO` → `Otro comprobante ocupa ese número en ARCA. Avisanos para revisarlo.`
- `CERRADO_SIN_EMITIR` → `ARCA confirmó que no se emitió y ya pasó el plazo para esa fecha. Volvé a facturar.`

`facturarVenta`, en orden:
1. **Transacción** (`enTransaccionDeTenant`): leer la configuración fiscal; si no existe o no está `VERIFICADA` → `ErrorFiscal('SIN_CONFIGURAR' | 'DELEGACION_FALTA', …)`. Leer la venta con ítems (+ `articulo.tipo`, `articulo.alicuotaIva`) y pagos; inexistente o anulada → `ErrorDeVenta('VENTA_INEXISTENTE' | 'VENTA_ANULADA')` (sumar `VENTA_ANULADA` a `lib/ventas/errores.ts` si no existe). Si ya hay una factura viva → devolverla (idempotente, sin llamar a ARCA). Validar el receptor: `cuit` con `normalizarCuit`; `dni` 7 u 8 dígitos (`ErrorFiscal('RECEPTOR_INVALIDO')`, código nuevo); condición distinta de consumidor final sin `cuit` → `RECEPTOR_INVALIDO`. `armarEntradaFiscal` con `fecha = fechaDeHoyEnBuenosAires(ahora)`. `arca.previsualizar` (un `ErrorDeInputFiscal` se relanza tal cual: no se crea fila). Si `previa.totalCentavos !== entrada.totalCentavos` → `ErrorFiscal('IMPORTE_NO_CIERRA')` y `log.error` con ids. `INSERT` del comprobante `PENDIENTE` con `entrada`, `cuit_emisor`, clase, tipo, fecha, importe, receptor. Si la venta tiene `clienteId` y el receptor vino identificado, `UPDATE clientes SET cuit, dni, condicion_iva`. Un `P2002` del índice parcial (carrera entre dos pedidos) → releer y devolver la viva.
2. **Después del commit**: `guardarResultado(await arca.emitir({ clave: id, entrada, cuitRepresentado: cuit_emisor }))`.
3. Errores en el paso 2: `ErrorDeArca('NO_AUTORIZADO')` → el local revocó la delegación (spec, decisión 5): la fila queda `PENDIENTE` con `detalle_error` "ARCA no nos deja facturar por este CUIT: revisá la delegación en /facturacion", y la configuración vuelve a `SIN_VERIFICAR` con ese `ultimo_error` (mismo `UPDATE` que usa `lib/facturacion/verificar.ts`). Otro `ErrorDeArca` → la fila queda `PENDIENTE` con `detalle_error` "ARCA no respondió"; `ErrorDeInputFiscal('FECHA_FUERA_DE_VENTANA')` no puede pasar con la fecha de hoy, así que se trata como `OTRO`; `ErrorDeInputFiscal('FALTA_IDENTIFICAR' | 'OTRO')` → fila `RECHAZADO` con el texto (ARCA no recibió nada, y otra factura de la misma venta necesita clave nueva). Nunca se relanza al llamador: la venta ya está cobrada.

`guardarResultado(tenantId, id, r)` (interna) — un `UPDATE` por resultado:
- `AUTORIZADO` → estado, `numero`, `cae`, `cae_vencimiento`, `qr_url`, `detalle_error = NULL`.
- `RECHAZADO` → estado, `numero`, `detalle_error = motivos.join(' · ')`.
- `INDETERMINADO` → estado, `numero`, `detalle_error` según la consulta (`INCOMPLETO`: "ARCA tiene un comprobante en ese número pero no alcanza para saber si es este"; `BLOQUEADO`: "Otra factura de este local espera resolverse; reintentá esa primero"; `VACIO` o `FALLO`: null). `SUPERADO` no se guarda como indeterminado: ver `reintentar`.
- `CONFLICTO` → `EN_CONFLICTO`, `numero`, y `log.error('[facturacion] comprobante en conflicto', { comprobante_id, tenant_id })`.

`reintentarComprobante` (fila leída en transacción del tenant; si no es `PENDIENTE` ni `INDETERMINADO`, devolverla sin tocar):
1. `arca.conciliar({ clave: id, cuitRepresentado: fila.cuitEmisor })`. `ErrorDeInputFiscal('SIN_RESERVA')` → nada se reservó: ir a 3.
2. Según el resultado: `AUTORIZADO`, `RECHAZADO`, `CONFLICTO` → guardar y terminar. `INDETERMINADO` con `VACIO` → ir a 3. `SUPERADO` → `CERRADO_SIN_EMITIR` (`recover` confirmó que esta clave ya no escribe). `FALLO`, `INCOMPLETO`, `BLOQUEADO` → guardar y terminar.
3. `arca.emitir({ clave: id, entrada: fila.entrada, cuitRepresentado: fila.cuitEmisor })` y guardar. `ErrorDeInputFiscal('FECHA_FUERA_DE_VENTANA')` acá sólo llega cuando ARCA ya confirmó que no hay comprobante (pasos 1–2) → `CERRADO_SIN_EMITIR`. `ErrorDeArca` → queda como estaba.

- [ ] **Step 1: Write the failing tests** — `test/facturacion-comprobantes.test.ts`, Postgres efímero, con un doble `PuertoArca` armado con `vi.fn()` (ningún test habla con ARCA). Datos: tenant con configuración `VERIFICADA` monotributo, PV 3, CUIT `20123456786`; una venta de ARS 1.500 cobrada en efectivo.
  - `factura y queda autorizada`: `emitir` → `AUTORIZADO {numero 12, cae '75123456789012', caeVencimiento '2026-12-24'}` → fila `AUTORIZADO`, `numero 12`; `emitir` llamado con `clave === fila.id`, `cuitRepresentado '20123456786'`, `entrada.items [{ centavos: 150_000, alicuota: null }]`.
  - `factura dos veces la misma venta: devuelve la misma fila`: dos `facturarVenta` en `Promise.all` → mismo `id`; una sola fila; `emitir` llamado a lo sumo una vez por fila.
  - `sin verificar no factura`: configuración `SIN_VERIFICAR` → `ErrorFiscal` `DELEGACION_FALTA`; ninguna fila.
  - `ARCA no responde: queda pendiente y no lanza`: `emitir` lanza `ErrorDeArca('NO_RESPONDE')` → resumen `PENDIENTE`.
  - `delegación revocada: pendiente y el local vuelve a sin verificar`: `emitir` lanza `ErrorDeArca('NO_AUTORIZADO')` → resumen `PENDIENTE`; `configuraciones_fiscales.estado = 'SIN_VERIFICAR'`, así que el siguiente cobro ya no ofrece "Facturar".
  - `rechazo: queda rechazada y se puede volver a facturar con otra clave`: `RECHAZADO` → fila `RECHAZADO`; un segundo `facturarVenta` crea otra fila con otro `id`.
  - `indeterminado se reintenta conciliando primero`: `emitir` → `INDETERMINADO {consulta 'FALLO'}`; `reintentarComprobante` con `conciliar` → `INDETERMINADO {consulta 'VACIO'}` y `emitir` → `AUTORIZADO` → `AUTORIZADO`; `conciliar` llamado antes que `emitir` (`mock.invocationCallOrder`).
  - `superseded cierra sin emitir`: `conciliar` → `INDETERMINADO {consulta 'SUPERADO'}` → `CERRADO_SIN_EMITIR`; `emitir` no llamado.
  - `pendiente sin reserva emite con la misma clave`: `conciliar` lanza `ErrorDeInputFiscal('SIN_RESERVA')` → `emitir` llamado con la misma `clave`.
  - `fuera de la ventana después de confirmar vacío: cerrada`: `conciliar` → `VACIO`, `emitir` lanza `ErrorDeInputFiscal('FECHA_FUERA_DE_VENTANA')` → `CERRADO_SIN_EMITIR`.
  - `conflicto queda en conflicto`: → `EN_CONFLICTO`.
  - `reintentar usa la entrada guardada aunque cambie la configuración`: facturar (pendiente), cambiar la configuración a CUIT `20111111112` y PV 7, reintentar → `emitir` recibe `cuitRepresentado '20123456786'` y la `entrada` idéntica (`toEqual`) a la de la fila.
  - `un tenant no reintenta el comprobante de otro`: `reintentarComprobante` con `tenantId` ajeno → `ErrorFiscal` o `ErrorDeVenta` de inexistente; `conciliar` no llamado.
  - `identificar al receptor lo guarda en el cliente`: venta con cliente, receptor `{ condicion: 'CONSUMIDOR_FINAL', dni: '30123456' }` → `clientes.dni = '30123456'` y `receptor_dni` en la fila.
  - `el importe que no cierra no emite`: doble con `previsualizar` que devuelve `totalCentavos` + 1 → `ErrorFiscal('IMPORTE_NO_CIERRA')`; ninguna fila.
- `lib/facturacion/formato.test.ts`: `numeroFiscal(1, 12) === '00001-00000012'`; un caso de `textoDelComprobante` por estado; `sePuedeReintentar` y `sePuedeVolverAFacturar` por estado.
- [ ] **Step 2:** `npx vitest run test/facturacion-comprobantes.test.ts lib/facturacion/formato.test.ts` → FAIL.
- [ ] **Step 3:** Implementar `formato.ts` y `comprobantes.ts` según lo de arriba; sumar `RECEPTOR_INVALIDO` e `IMPORTE_NO_CIERRA` a `CodigoErrorFiscal`.
- [ ] **Step 4:** `npx vitest run test/facturacion-comprobantes.test.ts lib/facturacion` → PASS.
- [ ] **Step 5: Commit** — `feat(facturacion): facturar una venta, reintentar y guardar lo que dijo ARCA`

### Task 5: Una venta facturada no se edita ni se anula (decisión 10)

`corregirPagos` se bloquea (decisión 10). `anularVenta` también, **sólo hasta el plan 3** *(llamada propia)*: anular una venta autorizada sin su nota de crédito dejaría un comprobante fiscal vivo por una venta que no existe. El plan 3 cambia este bloqueo por la emisión de la nota.

**Files:**
- Modify: `lib/ventas/editar.ts` (`reemplazarPagos`), `lib/ventas/anular.ts`, `lib/ventas/errores.ts`
- Test: `test/facturacion-bloqueos.test.ts`

**Interfaces:**
- Consumes: `hayFacturaQueBloquea(tx, ventaId)` (Task 4): `true` si existe una `FACTURA` en estado distinto de `RECHAZADO` y `CERRADO_SIN_EMITIR` (incluye `EN_CONFLICTO`: no se sabe qué hay en ARCA).
- Produces: `CodigoErrorDeVenta` suma `'VENTA_FACTURADA'`.

- [ ] **Step 1: Write the failing test** — `test/facturacion-bloqueos.test.ts`:
  - `no se corrigen los pagos de una venta facturada`: insertar un comprobante `AUTORIZADO` para la venta; `reemplazarPagos` → `ErrorDeVenta` `VENTA_FACTURADA` con mensaje `'Esta venta ya tiene factura: para cambiarla, anulala y cobrala de nuevo.'`; los pagos no cambian.
  - `ni con la factura pendiente`: igual con `PENDIENTE`.
  - `una rechazada no bloquea`: con `RECHAZADO`, `reemplazarPagos` funciona.
  - `no se anula una venta facturada todavía`: `anularVenta` → `VENTA_FACTURADA` con `'Esta venta tiene factura. Anular una venta facturada llega con la nota de crédito.'`; `anulada_en` sigue NULL y el stock no se mueve.
  - `guardarDetalle y asignarCliente siguen permitidos`: con `AUTORIZADO`, las dos funcionan.
- [ ] **Step 2:** `npx vitest run test/facturacion-bloqueos.test.ts` → FAIL.
- [ ] **Step 3:** Llamar a `hayFacturaQueBloquea` dentro de la transacción de cada función, **antes** de cualquier escritura (en `anularVenta`, antes del `UPDATE ventas`).
- [ ] **Step 4:** `npx vitest run test/facturacion-bloqueos.test.ts lib/ventas "app/(app)/ventas"` → PASS.
- [ ] **Step 5: Commit** — `feat(ventas): una venta facturada no se corrige ni se anula`

### Task 6: "Facturar" en el cobro de `/vender` (decisión 2)

**Files:**
- Modify: `app/(app)/vender/acciones.ts` (`cobrar`, `EstadoCobro`), `app/(app)/vender/page.tsx`, `app/(app)/vender/punto-de-venta.tsx` (form de cobro, `AvisosDelCobro`)
- Create: `app/(app)/vender/facturar.tsx` (el control, `'use client'`)
- Create: `lib/facturacion/disponible.ts`
- Test: `app/(app)/vender/acciones.test.ts`, `app/(app)/vender/facturar.test.tsx`

**Interfaces:**
- Consumes: `facturarVenta`, `ResumenComprobante`, `textoDelComprobante` (Task 4).
- Produces:
  - `disponible.ts`: `facturacionDisponible(sesion): Promise<{ disponible: false } | { disponible: true; condicionEmisor: CondicionEmisor }>` = `puertoArca() !== null && (await funcionesDelRequest(sesion.tenant)).tiene('arca') && configuración VERIFICADA`. Lo usan `/vender` y `/ventas/[id]`.
  - `EstadoCobro` suma `factura: ResumenComprobante | null` y `avisoFactura: string | null`.
  - Campos del `FormData`: `facturar` (`'1'` o ausente), `receptor_condicion` (`CondicionDelReceptor`, default `CONSUMIDOR_FINAL`), `receptor_documento` (texto: 11 dígitos → `cuit`, 7–8 → `dni`).

Comportamiento:
- `page.tsx` pasa `facturacion` (el resultado de `facturacionDisponible`) a `PuntoDeVenta`. Con `disponible: false` el cobro se renderiza **idéntico** a hoy (snapshot del test existente sin cambios).
- `FacturarEnElCobro`: un switch "Facturar" apagado por defecto; encendido, un selector "Consumidor final / Identificar" y, al identificar, condición (para emisor RI: las cinco; para el resto: consumidor final, monotributo, RI, exento, no alcanzado — `facturas` deriva la clase) y "CUIT o DNI". Seguir `docs/sistema-de-diseno.md` y los controles shadcn que ya usa el panel de cobro. Accesible por teclado (el cobro se opera sin mouse).
- `cobrar`: después de `crearVenta` (fuera de su transacción), si `facturar === '1'`: volver a verificar `facturacionDisponible` en el servidor (no confiar en el form), `facturarVenta`, y con su resultado `factura`; un `ErrorFiscal` o `ErrorDeInputFiscal` va a `avisoFactura` (la venta igual se devuelve). Cualquier otro error se loguea con `log.error` y va a `avisoFactura` = "La venta se cobró, pero no pudimos facturarla. Probá desde el detalle." — **nunca** a `error`: la venta ya está cobrada.
- `AvisosDelCobro` muestra, debajo de "Venta #N cobrada", `textoDelComprobante(factura)` o `avisoFactura`.

- [ ] **Step 0: El diseño del control** — antes de escribir UI, pedirle el diseño a Juice (skill `juice`; preferencia del dueño del 2026-12-14) para el control "Facturar" del panel de cobro y la fila "Comprobante" del detalle (Task 7). Cómo se baja ese resultado a los tokens de `docs/sistema-de-diseno.md` lo decide el dueño antes de ejecutar este plan (ver *Execution*, abajo). Sin el MCP de Juice conectado, frenar y pedir el login, no diseñar a mano.
- [ ] **Step 1: Write the failing tests** — en `app/(app)/vender/acciones.test.ts` (que ya mockea la sesión; mockear `@/lib/facturacion/arca` y `@/lib/facturacion/disponible`):
  - `cobrar sin facturar no llama a ARCA`: `facturarVenta` no llamado; `factura null`.
  - `cobrar con facturar emite después de crear la venta`: `factura.estado 'AUTORIZADO'`; la venta existe en la base antes de que corra el doble de `emitir` (el doble lo verifica con una consulta).
  - `si ARCA falla, la venta se cobra igual`: `emitir` lanza → `error null`, `venta` puesta, `factura.estado 'PENDIENTE'`.
  - `facturar sin facturación disponible se ignora`: `facturacionDisponible → { disponible: false }` con `facturar=1` → no llama, `avisoFactura` = "La facturación no está disponible para este local."
  - `cobrar dos veces con la misma clave factura una sola vez`: mismo `clave` y `facturar=1` dos veces → una sola fila en `comprobantes_fiscales`.
  - `un documento de 11 dígitos va como CUIT y uno de 8 como DNI`.
- `facturar.test.tsx`: apagado por defecto; encendido muestra el selector; "Identificar" muestra condición y documento; los nombres de los campos son los del `FormData` de arriba.
- [ ] **Step 2:** `npx vitest run "app/(app)/vender"` → FAIL.
- [ ] **Step 3:** Implementar.
- [ ] **Step 4:** `npx vitest run "app/(app)/vender" lib/facturacion` → PASS; `npx tsc --noEmit` limpio.
- [ ] **Step 5: Commit** — `feat(vender): facturar al cobrar`

### Task 7: El comprobante en el detalle y en el listado de ventas

**Files:**
- Modify: `app/(app)/ventas/[id]/page.tsx` (`filasDeResumen`, el panel Resumen), `app/(app)/ventas/acciones.ts`, `app/(app)/ventas/page.tsx`, `lib/ventas/buscar.ts`
- Create: `app/(app)/ventas/[id]/comprobante.tsx` (`'use client'`: botones Facturar / Reintentar y el formulario del receptor, reusando `FacturarEnElCobro` del Task 6 en su modo receptor)
- Test: `app/(app)/ventas/[id]/page.test.tsx`, `app/(app)/ventas/acciones.test.ts`, `app/(app)/ventas/page.test.tsx`

**Interfaces:**
- Consumes: `facturaDeLaVenta`, `facturarVenta`, `reintentarComprobante` (Task 4); `facturacionDisponible` (Task 6); `textoDelComprobante`, `sePuedeReintentar`, `sePuedeVolverAFacturar` (Task 4).
- Produces: actions `facturarDesdeElDetalle(ventaId: string, datos: FormData): Promise<{ error: string | null }>` y `reintentarFactura(comprobanteId: string): Promise<{ error: string | null }>`, ambas con `exigirSesion()` (factura quien puede cobrar: spec, decisión 16), ambas con `revalidatePath('/ventas/' + ventaId)`. `facturarDesdeElDetalle` exige `facturacionDisponible`; `reintentarFactura` sólo `puertoArca() !== null` (ver *Global Constraints*).

Comportamiento:
- `filasDeResumen` recibe `factura: ResumenComprobante | null`: `null` → `'Sin factura ARCA'` (el texto de hoy); si no, `textoDelComprobante`. Borrar el comentario que dice que el texto es fijo.
- Debajo de la fila: "Facturar" si `facturacionDisponible` y `sePuedeVolverAFacturar(factura)` y la venta no está anulada; "Reintentar" si `sePuedeReintentar(factura)`; un enlace "Ver QR" a `qrUrl` si está autorizada.
- Prefill del receptor desde `venta.cliente.{cuit,dni,condicionIva}` si existen (decisión 8).
- Listado: `lib/ventas/buscar.ts` trae la clase y el número de la factura viva (o `null`), y la tabla de `/ventas` muestra `C 00001-00000012` en la columna que hoy no dice nada fiscal, o `Pendiente` en ámbar si está `PENDIENTE`/`INDETERMINADO`. Sin columna nueva si el ancho no da: junto al chip de estado.
- Docs en el mismo commit: `docs/pantallas.md` — reemplazar *"'Comprobante' dice 'Sin factura ARCA', fijo"* por lo que muestra ahora, y sumar el control de `/vender`.

- [ ] **Step 1: Write the failing tests**:
  - `page.test.tsx`: `filasDeResumen` con `factura: null` → `'Sin factura ARCA'`; con una autorizada → `'Factura C 00001-00000012 · …'`; con `PENDIENTE` y facturación disponible → botón `Reintentar`, sin `Facturar`; con `RECHAZADO` → `Facturar`.
  - `acciones.test.ts`: `facturarDesdeElDetalle` sin sesión → redirige como el resto; con plan sin `arca` → `error` con el texto de `disponibleEn`; `reintentarFactura` de un comprobante de otro tenant → `error`, sin llamar al puerto.
  - `page.test.tsx` del listado: una venta con factura autorizada muestra `C 00001-00000012`.
- [ ] **Step 2:** `npx vitest run "app/(app)/ventas"` → FAIL.
- [ ] **Step 3:** Implementar.
- [ ] **Step 4:** `npx vitest run "app/(app)/ventas" lib/ventas` → PASS. El barrido de pantallas de `scripts/smoke.sh` ya cubre que `/ventas/[id]` abra.
- [ ] **Step 5: Commit** — `feat(ventas): el comprobante en el detalle y en el listado`

### Task 8: La alícuota por artículo (decisión 7)

**Files:**
- Modify: `lib/inventario/articulos.ts` (`EntradaCrearArticulo`, `crearArticulo`, `editarArticulo`), `app/(app)/inventario/acciones.ts`, `app/(app)/inventario/formularios.tsx`, `app/(app)/inventario/[id]/page.tsx`, `app/(app)/inventario/nuevo/*`
- Test: `test/inventario-alicuota.test.ts`, `app/(app)/inventario/formularios.test.tsx`

**Interfaces:**
- Produces: `crearArticulo` y `editarArticulo` aceptan `alicuotaIva: string | null` — **requerido** en `editarArticulo`, por la regla que ya documenta para `categoriaId` y `moneda` (omitirlo no puede borrar la alícuota en silencio); opcional en `crearArticulo` (default `null`). Valor fuera de `ALICUOTAS` → `ErrorDeInventario('ALICUOTA_INVALIDA')`.

- [ ] **Step 1: Write the failing tests**: crear con `'10.5'` → guarda `10.50`; editar con `null` → borra; editar con `'19'` → `ALICUOTA_INVALIDA`; el formulario muestra el campo "IVA" (select con `ALICUOTAS` + "La del local") **sólo** si la configuración fiscal del local es `RESPONSABLE_INSCRIPTO`, y no lo muestra para monotributo ni sin configuración.
- [ ] **Step 2:** `npx vitest run test/inventario-alicuota.test.ts "app/(app)/inventario"` → FAIL.
- [ ] **Step 3:** Implementar. Para un local no RI el form no manda el campo y la action pasa el valor actual del artículo, no `null` (que no se borre una alícuota cargada cuando era RI).
- [ ] **Step 4:** `npx vitest run test/inventario-alicuota.test.ts "app/(app)/inventario" lib/inventario` → PASS.
- [ ] **Step 5: Commit** — `feat(inventario): la alícuota de IVA de cada artículo`

### Task 9: Cierre — integración opcional, documentación y gate

**Files:**
- Modify: `lib/facturacion/arca.integracion.test.ts`, `docs/runbook-stacks.md` (*Facturación ARCA*), `docs/contexto/riesgos-y-decisiones-abiertas.md`, `docs/contexto/proximos-pasos.md`

- [ ] **Step 1:** En `arca.integracion.test.ts` (sigue apagado por defecto), un caso `emite una Factura C de ARS 1 y la reintenta sin duplicar`: `emitir` con clave `integracion:<fecha ISO>` y el CUIT propio → `AUTORIZADO`; `emitir` de nuevo con la misma clave y entrada → `AUTORIZADO` con el **mismo** número. Y, con `ARCA_CUIT_REPRESENTADO_DE_PRUEBA`, lo mismo representando a ese CUIT (cierra la mitad que el ensayo del 2026-12-14 dejó para este plan). Correrlo a mano una vez; anotar el resultado en el spec, *Lo primero que hay que verificar*.
- [ ] **Step 2:** Runbook: qué hacer con un comprobante `EN_CONFLICTO` o `INDETERMINADO` con `INCOMPLETO` (consulta en ARCA por punto de venta y número, con el CUIT del local; no se emite otro hasta saber), y que `comprobantes_fiscales` es dato fiscal: nunca se borra.
- [ ] **Step 3:** `riesgos-y-decisiones-abiertas.md`: cerrar la decisión abierta de numeración fiscal (la lleva ARCA y vive en `comprobantes_fiscales`, no en `Venta.numero`). `proximos-pasos.md`: marcar el plan 2 hecho, con decisiones, llamadas propias (el bloqueo de anular hasta el plan 3; reintentar sin exigir `arca` en el plan; los ítems de 0 omitidos) y lo pendiente (revisión del contador de `armar.ts`; plan 3).
- [ ] **Step 4:** `npm test` completo y `npx tsc --noEmit` → todo verde. `npm run lint` limpio.
- [ ] **Step 5: Commit** — `docs(facturacion): el cierre del plan 2`

Producción sigue apagada al terminar este plan (sin `ARCA_*` en `/srv/arandano/prod/.env`): deployarlo es seguro y no cambia nada para los locales. Encenderla es el paso aparte del spec, decisión 15.

## Execution

**Decidido (dueño, 2026-12-14; `docs/sistema-de-diseno.md`, "En la aplicación,
Juice da dirección y este sistema manda"):** el control "Facturar" del cobro y la
fila "Comprobante" del detalle se le piden a Juice con
`reference_ids: ["gen_GuF9ImNzSSKsLZdTtD0CRjqf"]`; de su página se toma
composición, jerarquía, ritmo y densidad, nunca colores, fuentes ni radios, que
salen de `app/globals.css`.

Por eso los Tasks 6 y 7 se parten en dos mitades: **6a/7a** (servidor: actions,
`disponible.ts`, `buscar.ts`, `filasDeResumen`, textos y sus tests), que no
dependen del diseño, y **6b/7b** (los componentes `'use client'` y su lugar en
la pantalla), que esperan la generación de Juice.
