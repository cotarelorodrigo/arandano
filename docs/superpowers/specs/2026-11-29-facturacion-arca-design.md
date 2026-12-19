# Spec: facturar a ARCA desde el cobro, a nombre de cada local

**Fecha**: 2026-11-29

**Origen**: pedido del dueño del producto, en conversación: *"la idea es que
cada cliente de nuestra saas pueda facturar a arca con su negocio"*.

**Cómo se decidió**: lo marcado **(dueño)** lo dijo el dueño del producto en la
conversación. Lo marcado **(llamada propia)** lo decidió quien escribió este
spec y el dueño lo revisa al leerlo.

## El problema

Arándano promete facturación ARCA en el núcleo y hoy no tiene nada fiscal:

- No existe ningún modelo de comprobante. La pantalla de detalle de venta
  muestra *"Sin factura ARCA"* fijo (`docs/pantallas.md`).
- `Tenant` no tiene CUIT, condición fiscal ni punto de venta. `Cliente` no
  tiene CUIT ni DNI. `Articulo` no tiene alícuota de IVA.
- `Venta.numero` es el correlativo interno y no sirve como número fiscal
  (decisión abierta en `docs/contexto/riesgos-y-decisiones-abiertas.md`, que
  este ciclo cierra: la numeración fiscal la lleva ARCA y vive en el
  comprobante, no en la venta).

Lo que sí existe y este ciclo aprovecha: `Venta.id` es estable, la venta
anulada no se borra (su comentario en el schema ya la nombra como el
comprobante que va a necesitar su nota de crédito), y `lib/ventas/cobrado.ts`
ya sabe cuánto se cobró de verdad en una venta.

## Lo que ya está probado

El 2026-11-29 se instaló `facturas` 0.28.0 y se emitió contra **homologación**
una Factura C `00001-00000001` de ARS 1,00 con el CUIT personal del dueño
(monotributo, punto de venta 1). El certificado de prueba y las variables
`ARCA_*` están en `.env.dev`. Eso prueba el circuito técnico con **un** emisor;
no prueba la representación de terceros, que es el corazón de este ciclo (ver
*Lo primero que hay que verificar*).

## Lo que cuenta como éxito

Un local carga sus datos fiscales, delega la facturación a Arándano en ARCA, y
desde ese momento el cajero puede marcar "Facturar" al cobrar: la venta queda
con su comprobante (tipo, número, CAE, vencimiento) a nombre del CUIT del
local. Si se anula una venta facturada, sale su nota de crédito. Si ARCA no
responde, la venta se cobra igual y la factura queda pendiente, visible y
reintentable, sin riesgo de emitir dos.

## Objetivos, no-objetivos y anti-objetivos

**Entra en este ciclo**

- Datos fiscales del local y alta guiada de la delegación, con verificación.
- Emisión de Factura C (monotributo, exento, no alcanzado) y B/A (responsable
  inscripto) desde el cobro y desde el detalle de una venta ya cobrada.
- Nota de crédito al anular una venta facturada.
- Estado del comprobante visible en el listado y el detalle de ventas.
- Reemplazar `afip.js` por `facturas` en la documentación de decisiones.

**No entra** (cada uno es su propio ciclo)

- PDF o impresión del comprobante, y envío por WhatsApp o mail.
- Reintentos automáticos en segundo plano (necesitan pg-boss, que no está
  instalado).
- Consulta al Padrón para autocompletar la condición fiscal de un cliente.
- Factura de exportación (E), FCE, WSMTXCA, tributos, notas de débito.
- Facturar una orden de trabajo sin venta (`crearVentaDesde` todavía no
  existe).
- Varios puntos de venta por local (no hay sucursales en el schema).
- Limitar ARCA por plan comercial (no existe ningún mecanismo de planes SaaS
  en el código; `lib/planes` son planes de pago).
- El paso a producción de ARCA (ver *Producción*).

**Anti-objetivos** — sería un fracaso aunque funcione:

- Que una falla o demora de ARCA impida cobrar.
- Que un reintento emita dos comprobantes por la misma venta.
- Que dev o stage puedan emitir contra producción de ARCA.
- Que Arándano guarde claves privadas de sus clientes.
- Que el comprobante de un local salga con el CUIT de otro.

## Las decisiones

### 1. Arándano es representante: un solo certificado **(dueño)**

Arándano tiene un único certificado, con su CUIT. Cada local delega el
servicio de Facturación Electrónica a ese CUIT desde el Administrador de
Relaciones de ARCA. Se emite con la opción `representedTaxId` de `facturas`,
que es el CUIT del local. Cada comprobante sale a nombre del local, con su
punto de venta y su numeración.

Se descartó un certificado por local: obliga a cada comerciante a generar un
CSR y a Arándano a custodiar una clave privada fiscal por tenant, lo que además
complica la exportación y la migración a VPC dedicada.

Consecuencia que se acepta: el certificado es un punto único de falla. Su
vencimiento tiene que estar vigilado (ver *Lo que queda para quien construye*).

### 2. El cajero decide en cada cobro **(dueño)**

En el paso de cobro de `/vender` hay un control "Facturar", apagado por
defecto **(llamada propia)**: muchos locales no facturan todo, y un default
encendido emitiría documentos fiscales por descuido. Una venta cobrada sin
factura se puede facturar después desde su detalle en `/ventas/[id]`.

El control sólo aparece si el local tiene la facturación **verificada**
(decisión 5). Si no, el cobro se ve exactamente como hoy.

Se descartaron "todo se factura solo" (no deja elegir) y "sólo después desde el
listado" (agrega un paso en el mostrador con el cliente esperando).

### 3. La venta se cobra primero; la factura nunca la frena **(dueño)**

`cobrar` crea la venta como hoy, en su transacción. La emisión ocurre
**después de ese commit**, nunca adentro: una llamada de red a ARCA dentro de
la transacción del cobro tendría abierta la fila del correlativo del tenant
durante segundos, y un rollback no puede deshacer un comprobante ya emitido.

### 4. Emisión en el momento, con límite de tiempo **(llamada propia)**

Tres caminos considerados:

| Camino | Qué da | Qué cuesta |
|---|---|---|
| **En el momento, con tope (elegido)** | El cajero ve el CAE enseguida. Sin infraestructura nueva | Si ARCA no responde, queda pendiente y alguien tiene que reintentar a mano |
| En segundo plano con pg-boss | El cajero no espera; reintentos solos | pg-boss no está instalado: montarlo (y su check de health, hoy pendiente) es un ciclo propio |
| Mixto | Lo mejor de los dos | Lo mismo que el anterior. Es el destino, y se suma sin rehacer nada |

Se emite en el mismo pedido, después del commit de la venta, con
`AbortSignal.timeout(20_000)`. El resultado se guarda en el comprobante. Lo que
no quede autorizado queda visible y con un botón "Reintentar".

No se usa `after()` de Next para emitir: el cajero necesita ver el resultado, y
un trabajo que sobrevive al pedido sin cola durable es justo lo que el ciclo
del bot ya anotó como "una cola, mal hecha".

### 5. Datos fiscales del local y la delegación

Pantalla nueva de configuración fiscal, sólo para el dueño del local
**(llamada propia)**: es una declaración legal, misma regla por la que
`/usuarios` no se delega.

Datos que carga el local:

- CUIT (11 dígitos, con validación de dígito verificador).
- Condición fiscal: monotributo, responsable inscripto, exento o no alcanzado.
  Se pregunta, nunca se infiere.
- Punto de venta habilitado para web services.
- Para responsable inscripto: alícuota de IVA por defecto (decisión 7).
- Razón social y domicilio fiscal: **no entran** en este ciclo; los necesita el
  comprobante impreso, que es otro ciclo.

La pantalla muestra los pasos de la delegación en ARCA con el CUIT de Arándano
para copiar, y un botón **"Verificar"** que hace una consulta de sólo lectura a
ARCA representando al local: el último comprobante autorizado del punto de
venta cargado (`lastAuthorized`). No se usa el listado de puntos de venta,
porque homologación suele no informarlos. Nunca emite. Estados:

| Estado | Significa | El cobro muestra "Facturar" |
|---|---|---|
| Sin configurar | Faltan datos | No |
| Sin verificar | Datos cargados, la verificación no pasó o no se corrió | No |
| Verificada | ARCA respondió representando a ese CUIT con ese punto de venta | Sí |

**Lo que "Verificada" no prueba** (medido contra homologación el 2026-11-30):
que el punto de venta exista. ARCA contesta 0 como último comprobante tanto
para un punto de venta recién dado de alta como para uno inexistente, así que
un punto de venta mal cargado recién falla al emitir. El plan de emisión tiene
que tratar ese rechazo con un mensaje que lo diga y mande a corregirlo acá.

**La delegación tiene un paso del lado de Arándano por cada local**
(confirmado el 2026-11-30 leyendo el instructivo oficial *Delegación de
Webservices ARCA con el Administrador de Relaciones*, sección 2.3
"Tercerización del servicio"):

1. El local entra al Administrador de Relaciones, elige el servicio
   Facturación Electrónica (agrupación Webservices) y como representante carga
   **el CUIT de Arándano**. ARCA le advierte que el autorizado también tiene
   que hacer una operación, y emite la constancia F3283/E.
2. Arándano entra a su propio Administrador de Relaciones, **acepta la
   designación** pendiente de ese local y **autoriza a su computador fiscal**
   (el alias del certificado) para operar ese servicio en nombre del local.
   Recién ahí se puede emitir.

O sea: el alta **no es autoservicio**. Entre que el local delega y que puede
facturar hay una tarea manual del dueño de Arándano, con su clave fiscal, y
"Verificar" falla hasta que la haga. El local revoca la delegación cuando
quiere desde el mismo Administrador de Relaciones.

El mismo instructivo aclara que un certificado no puede pedir dos tickets de
acceso vigentes a la vez para el mismo servicio: todo proceso que emita con el
certificado de Arándano tiene que compartir el ticket (decisión 13), y ningún
otro entorno puede usar ese mismo certificado.

Por eso **(llamada propia)**:


- **Arándano confirma cada CUIT para cada local** *(dueño, 2026-12-19, plan 2)*.
  Que ARCA conteste no alcanza para "Verificada": Arándano tiene que haber
  confirmado con `npm run delegaciones -- --aceptar` que ese CUIT es de ese
  local (queda en `delegacion_aceptada_en`), y `puedeFacturar` pide las dos
  cosas. Sin la confirmación el estado queda "sin verificar" con el código
  `CONFIRMACION_FALTA`. Cierra que un CUIT cuyo local fue borrado lo cargue otro
  y quede verificado solo; no cierra que alguien cargue un CUIT ajeno primero
  y bloquee a su dueño con "ya está en uso".
- "Sin verificar" distingue en su mensaje dos situaciones: el local todavía no
  delegó, o delegó y falta que Arándano lo habilite. Como ARCA no deja
  distinguirlas con certeza, el local marca "Ya delegué" y eso deja un aviso
  para Arándano.
- Arándano necesita ver la lista de locales que esperan su parte. En este
  ciclo alcanza con un script de consola (como `scripts/leads.mts`); no hay
  panel interno.

**En homologación el local no puede delegar nada**: WSASS no es delegable, y es
el dueño del certificado de prueba quien crea ahí la autorización con el "CUIT
representado". Por eso en dev los pasos en pantalla no se pueden ejercitar de
punta a punta: "Verificada" en dev significa que esa autorización de WSASS
existe para el CUIT cargado.

Cambiar el CUIT o el punto de venta vuelve el estado a "sin verificar". Si una
emisión falla porque la delegación ya no existe (el local la revocó), el estado
vuelve a "sin verificar" y el mensaje lo dice. Cuando la verificación falla, el
mensaje nombra el paso que falta y dónde se corrige en ARCA.

Un CUIT no puede estar configurado en dos tenants a la vez **(llamada
propia)**: dos locales escribiendo sobre la misma numeración es el caso que el
store de `facturas` coordina, pero sería casi siempre un error de carga.

### 6. Qué importe se factura **(llamada propia)**

Lo que el local **cobró**, en pesos, y el comprobante se emite en ARS. No se
factura en moneda extranjera en este ciclo.

Ese número no existe hoy como tal: `cobradoDePagos` devuelve dos pilas (pesos y
dólares) sin convertir, a propósito. El total en pesos se arma sumando
`pesosEntregados` (`lib/ventas/totales.ts`) de cada pago, **no** `montoEnPesos`,
que da mal para un pago en pesos que cubre mercadería en dólares (el comentario
de `pesosEntregados` cuenta ese bug).

Los ítems del comprobante son los ítems de la venta, y cada uno recibe su parte
de lo cobrado así:

- Los pagos con `cubre = ARS` se reparten entre los ítems con precio en pesos,
  en proporción a su importe de lista.
- Los pagos con `cubre = USD` se reparten entre los ítems con precio en
  dólares, en proporción a su importe de lista. Así cada ítem en dólares queda
  valuado a la cotización a la que efectivamente se cobró.
- El recargo ya viene dentro del monto de cada pago, así que se reparte solo
  con la misma regla.
- Los centavos que sobren del redondeo van al ítem de mayor importe, de modo
  que la suma dé exactamente lo cobrado.

Es una cifra fiscal: para un responsable inscripto que mezcla alícuotas, esta
regla decide cuánto IVA se declara a cada tasa. **El dueño la revisa con su
contador antes de pasar a producción.**

Los importes van a `facturas` como enteros en centavos. Antes de emitir se
compara `preview(input).amounts.sentTotal` contra lo cobrado; si difieren, no
se emite y se informa el error.

**Productos o servicios.** El concepto del comprobante se deriva de los ítems:
sólo artículos `PRODUCTO` → productos; sólo `SERVICIO` → servicios; mezcla →
productos y servicios. Cuando hay servicios, ARCA pide un período y un
vencimiento de pago: los tres son la fecha de la venta, porque en el mostrador
el servicio ya se prestó y ya se cobró. Como el input fiscal se arma una sola
vez y se guarda en el comprobante (decisión 9), no hace falta congelar el tipo
de artículo en `VentaItem`.

### 7. IVA para responsables inscriptos **(llamada propia)**

Los precios del catálogo son finales (IVA incluido), así que los ítems van como
`{ gross, vat }`. La alícuota sale del artículo si la tiene, y si no, de la
alícuota por defecto del local (21 % al configurar). Columna nueva y nullable
en `Articulo`; se edita desde el formulario del artículo y sólo se muestra a
locales responsables inscriptos. Hace falta por artículo porque un local de
tecnología mezcla 21 % y 10,5 %, y una alícuota única emitiría comprobantes
mal.

Para monotributo, exento y no alcanzado no hay IVA: ítems `{ amount }`,
Factura C.

Quedan afuera los responsables inscriptos que sólo pueden emitir **Factura A
con leyenda** o **Factura M**: `facturas` emite A y B ordinarias salvo que se
le pida otra familia, y a esos locales ARCA les rechazaría cada Factura A. La
pantalla de configuración lo pregunta al elegir "responsable inscripto" y, si
es el caso, avisa que todavía no está soportado y no deja verificar.

### 8. A quién se factura **(llamada propia)**

Por defecto, consumidor final sin identificar. Al marcar "Facturar" el cajero
puede elegir identificar al receptor: CUIT o DNI y condición frente al IVA.
Esos datos se guardan en el `Cliente` de la venta si tiene uno (columnas
nuevas y nullables) y siempre como copia en el comprobante, que es un documento
fiscal y no puede cambiar si después se edita el cliente.

La clase (A, B o C) **no se elige**: la deriva `facturas` de la condición del
emisor y del receptor. Si el importe llega al umbral a partir del cual ARCA
exige identificar al consumidor final, el formulario lo pide antes de emitir;
el umbral lo informa la librería como error de input, no se copia a mano.

### 9. El comprobante es un registro propio

Tabla nueva, con `tenant_id` y RLS como todas. Una venta puede tener varios
comprobantes: su factura, los intentos rechazados y su nota de crédito. Guarda
como mínimo: venta, tipo (factura o nota de crédito), estado, CUIT emisor,
punto de venta, clase y tipo de comprobante, número, CAE y su vencimiento,
fecha, importe, copia del receptor, la URL del QR, el comprobante original (en
la nota de crédito), el detalle del error o rechazo, y quién lo pidió.

Estados, uno por cada resultado que devuelve `facturas`:

| Estado | Cuándo | Qué puede hacer el usuario |
|---|---|---|
| Pendiente | Se pidió y todavía no hay respuesta, o la llamada falló antes de llegar a ARCA | Reintentar |
| Autorizado | ARCA devolvió CAE | — |
| Rechazado | ARCA lo rechazó | Corregir el dato y volver a facturar (crea otro comprobante) |
| Indeterminado | No se sabe si ARCA lo emitió | Reintentar (que primero concilia, nunca emite a ciegas) |
| En conflicto | Otro comprobante ocupa ese número | Nada; se avisa que lo revise soporte |
| Cerrado sin emitir | Se confirmó que ARCA no lo emitió y esa clave ya no puede emitir | Volver a facturar (crea otro comprobante) |

"Cerrado sin emitir" existe por la ventana de fechas de ARCA (5 días para
productos, 10 para servicios) y porque no hay reintentos automáticos: un
pendiente que alguien reintenta dos semanas después reusa su input guardado,
con la fecha vieja, y ya no puede salir. En ese caso —y cuando el reintento
devuelve `superseded`— el comprobante se cierra **sólo después** de que
`recover()` confirme que el número está vacío, y deja de contar como factura
viva. El comprobante nuevo lleva la fecha del día.

**La clave de idempotencia es el id del comprobante, no el de la venta.**
`facturas` exige una clave nueva después de un rechazo con el input corregido,
y el mismo input en cada reintento con la misma clave. Por eso el input fiscal
se arma **una vez**, al crear la fila, y se guarda en ella; los reintentos
reusan ese input guardado y no lo recalculan desde la venta.

Reintentar sigue la tabla de `lookup.kind` de la skill de `facturas`
(`recover()` primero ante un indeterminado). Una venta no puede tener dos
facturas vivas (pendiente, indeterminada o autorizada) a la vez: eso se
garantiza en la base, no sólo en la UI.

### 10. Una venta facturada no se edita **(llamada propia)**

Con una factura viva, queda bloqueada la única edición que cambia plata sobre
una venta ya cobrada: `corregirPagos` (no existe edición de ítems).
`guardarDetalle` (la nota de texto) y
`asignarCliente` siguen permitidas, porque no tocan ningún importe y el
receptor ya quedó copiado en el comprobante. Para cambiar una venta facturada
se la anula (sale la nota de crédito) y se cobra de nuevo. El mensaje de
bloqueo lo dice así.

### 11. Anular una venta facturada emite la nota de crédito

`anularVenta` anula como hoy, en su transacción. Después del commit, si la
venta tiene una factura autorizada, se emite una nota de crédito total
(`issueCreditNote` con `for` apuntando a la factura y `all: true`), con las
mismas reglas que la factura: tope de tiempo, estado visible, reintentable. Si
falla, la venta queda anulada con la nota de crédito pendiente y la pantalla lo
marca como algo a resolver. Lo emite quien tiene `VENTAS_ANULAR`.

Si la factura está pendiente o indeterminada al anular, primero hay que
resolverla (reintentar): no se puede acreditar un comprobante que no se sabe si
existe. La anulación se bloquea con ese mensaje **(llamada propia)**.

No hay notas de crédito parciales en este ciclo: Arándano no tiene
devoluciones parciales.

### 12. El módulo: `lib/facturacion/` detrás de una interfaz propia

`CLAUDE.md` ya pedía aislar la librería de ARCA detrás de una interfaz propia
para poder reemplazarla; eso se mantiene, cambia la librería. Todo `import` de
`facturas` vive en un solo módulo de `lib/facturacion/`. El resto de la app
habla con funciones propias (emitir factura de una venta, emitir nota de
crédito, reintentar, verificar delegación) que devuelven tipos propios.

El cliente de ARCA se crea con la identidad de **Arándano** (variables
`ARCA_*`) y recibe el CUIT del local por parámetro en cada llamada. El CUIT
del local sale siempre de la configuración fiscal del tenant de la sesión,
nunca de un dato que mande el navegador.

### 13. El store de `facturas`

`facturas` necesita un store persistente con bloqueo para no duplicar: guarda
las reservas de número y los tickets de acceso. Se usa el de Postgres sobre la
misma base. Su tabla no tiene `tenant_id` (las claves llevan entorno y CUIT),
así que es una excepción explícita a la regla de RLS por tenant: sólo la toca
el módulo de facturación. La aplicación nunca borra ni hace vencer sus filas
por su cuenta: las reservas guardan el número que un reintento tiene que
consultar. La librería sí reescribe y borra filas propias (el bloqueo de
secuencia se toma con un `INSERT` y se libera con un `DELETE`; los tickets y la
secuencia se actualizan), así que el rol de la app necesita `INSERT`, `UPDATE`
y `DELETE` sobre esa tabla: **no** es una tabla de sólo agregar, y tratarla
como tal en `setup-db-roles.sh` rompería la numeración. La tabla entra por una
migración de Prisma como cualquier otra.

### 14. Entornos: falla cerrado

- Sin las cuatro variables `ARCA_*`, la facturación está **apagada**: la
  pantalla de configuración lo dice y el cobro no muestra "Facturar". Nunca
  al revés (la lección de `BOT_HABILITADO_EN`, que fallaba abierto).
- Dev y stage sólo aceptan `ARCA_ENVIRONMENT=test`. Si `ARANDANO_STACK` no es
  producción y el entorno de ARCA es `production`, el módulo se niega a crear
  el cliente. Con test en las dos direcciones.
- La clave privada no se loguea nunca y los logs de `facturas` quedan en
  `warn` (en `debug` vuelca pedidos con datos de clientes).

### 15. Producción

Este ciclo termina **probado contra homologación** y con la facturación
apagada en producción (sin variables `ARCA_*` en `/srv/arandano/prod/.env`).
Encenderla es un paso aparte porque depende de una decisión que el dueño
todavía no tomó: **con qué CUIT opera Arándano en producción**. Si arranca con
el CUIT personal y después pasa a una sociedad, cada local tiene que rehacer
su delegación. El certificado de producción se genera con ese CUIT y su clave
fiscal.

### 16. Permisos

- Configurar los datos fiscales y verificar: sólo el dueño del local.
- Facturar una venta: quien puede cobrar. No hay permiso nuevo.
- Nota de crédito: va con `VENTAS_ANULAR`, que ya existe.

### 17. Documentación de decisiones

Al cerrar el ciclo: la fila "Facturación ARCA" del stack en `CLAUDE.md` pasa
de `afip.js` a `facturas`, con el motivo (emisión probada en homologación,
representación de terceros y store de idempotencia incluidos) y `afip.js` va a
`docs/contexto/opciones-descartadas.md` con su disparador para reconsiderarla.
Se cierra la decisión abierta de numeración fiscal en
`riesgos-y-decisiones-abiertas.md`, y la entrada del ciclo va en
`proximos-pasos.md`.

## Lo primero que hay que verificar

Antes de construir la emisión. La primera necesita al dueño, porque usa su
clave fiscal.

1. **Ensayo de representación en homologación.** El dueño entra a WSASS y crea
   una autorización de `wsfe` para el certificado `facturasTest` con **otro
   CUIT representado** (uno de confianza). Después se emite una factura de
   prueba con `representedTaxId`. No está verificado que WSASS acepte un CUIT
   ajeno sin intervención de su titular. Si no lo acepta, la representación no
   tiene prueba real en este ciclo y sus tests corren sólo contra un doble de
   la interfaz, lo que es un riesgo que el dueño tiene que conocer antes de
   seguir.
2. ~~El trámite de delegación en producción~~ — resuelto el 2026-11-30:
   Arándano tiene que aceptar y asociar cada delegación (decisión 5).

**Medido el 2026-11-30**, sólo lectura, con el certificado de prueba: pedir el
último comprobante representando a un CUIT que NO autorizó devuelve un rechazo
de autenticación (código 600 de ARCA), que es lo que la verificación lee como
"falta delegar". La mitad positiva —representar a un CUIT ajeno que SÍ
autorizó— sigue pendiente del punto 1.

**Medido el 2026-12-14**, sólo lectura, la mitad positiva: el dueño creó en
WSASS la autorización de `wsfe` para `facturasTest` con un CUIT representado
ajeno (persona jurídica, …3001, tomado de una fuente pública: el dueño no
tenía otro a mano). **WSASS la aceptó sin ninguna intervención del titular**, y
`ultimoAutorizado` representando a ese CUIT (punto de venta 1, Factura C)
devolvió `0`, sin error de autenticación; el CUIT propio, por el mismo camino,
devolvió `1`. O sea: la representación con un solo certificado funciona contra
ARCA de verdad, y el riesgo del punto 1 queda cerrado. **Lo que no se probó**:
emitir representando —el punto 1 pedía una factura de prueba—, porque es lo
que construye el plan 2 y su test de integración lo cubre ahí. Que WSASS acepte
un CUIT ajeno sin su titular es propio de homologación; en producción la
delegación la inicia el local (decisión 5).

**Pendiente (2026-12-19): emitir representando, contra homologación.** El test
de integración `lib/facturacion/arca.integracion.test.ts` ("emite una Factura
C…") no se corrió: lo corre el dueño, porque necesita su certificado y un CUIT
representado. Comando (el de la cabecera del test, con las credenciales de `.env.dev`):

```
ARCA_CUIT_REPRESENTADO_DE_PRUEBA=<cuit> ARCA_INTEGRACION=1 \
  node --env-file=/root/arandano/.env.dev node_modules/.bin/vitest run lib/facturacion/arca.integracion.test.ts
```

`DATABASE_URL` tiene que apuntar a `@100.64.81.63:5433`: la de `.env.dev` dice `@postgres:5432`, que desde el host no resuelve y falla como "WSAA session store get failed". Como `--env-file` no pisa lo ya presente en el entorno, se antepone `DATABASE_URL=<la de .env.dev con @100.64.81.63:5433>`. Hasta que corra,
emitir representando no tiene prueba real; no es un resultado.

El resultado se anota en el plan, y si contradice lo que este spec
asume, el spec se corrige antes de planear.

## Migraciones y deploy

Todo es aditivo (tablas nuevas, columnas nullables), así que cumple
expand/contract sin deploys intermedios obligatorios. Aun así conviene partirlo
en deploys chicos: primero el schema y la configuración fiscal (pantalla nueva,
casi inerte), después la emisión desde el cobro, después la nota de crédito.

El `environment:` de `docker/compose.*.yml` es configuración versionada que el
gate compara contra el objetivo: si las variables `ARCA_*` se declaran ahí,
hay que copiarlo a `/srv/arandano/prod/` como dice `entorno-y-deploy.md`.

## Tests

- Unitarios sobre el armado del input fiscal (reparto del recargo, centavos,
  alícuotas, receptor) y sobre la máquina de estados del comprobante, contra un
  doble de la interfaz de `lib/facturacion/`.
- Los cuatro resultados de emisión y cada `lookup.kind` del reintento.
- Aislamiento: un tenant no ve ni reintenta comprobantes de otro, y el CUIT
  emisor sale del tenant de la sesión.
- Un test de integración contra homologación, **opcional y apagado por
  defecto** (se corre a mano con las variables de `.env.dev`): no puede vivir
  en el gate, porque homologación de ARCA se cae seguido y trabaría deploys.
- `scripts/smoke.sh` no emite en este ciclo **(llamada propia)**: stage lleva
  sus secretos inline en un compose versionado, y la clave privada no puede ir
  ahí. El barrido de pantallas ya cubre que la configuración fiscal abra.

## Lo que queda para quien construye

- Nombres de tablas, columnas, enums y rutas, siguiendo `docs/schema.md`.
- Dónde vive la pantalla de configuración fiscal en la navegación.
- El diseño de las pantallas (control "Facturar", estado del comprobante,
  pasos de la delegación), siguiendo `docs/sistema-de-diseno.md`.
- Cómo se conecta el store de Postgres (pool propio o el de Prisma) y con qué
  rol.
- La consulta exacta que usa "Verificar".
- Cómo se vigila el vencimiento del certificado de Arándano.
- Verificar cada método contra los tipos de `node_modules/facturas/dist/`: la
  librería está antes de la 1.0 y su API cambia entre versiones menores.
