# Riesgos conocidos y decisiones abiertas del modelo de datos

> Separado de `CLAUDE.md` el 2026-10-18.

## Riesgos conocidos

- **`facturas`, la librería de ARCA, está antes de la 1.0** y su API cambia entre versiones menores. Mitigación: versión exacta en `package.json`, un único archivo que la importa (`lib/facturacion/arca.ts`, vigilado por `test/limite-de-facturas.test.ts`) y cada método verificado contra los tipos instalados, no contra la memoria (`AGENTS.md`).
- **El certificado de ARCA de Arándano es un punto único de falla**: con él se emite por todos los locales. Si vence o se compromete, nadie factura. El de homologación vence el 2028-11-28; el de producción todavía no existe. Falta decidir cómo se vigila el vencimiento.
- **El alta de facturación de cada local tiene un paso manual de Arándano**: aceptar la designación en el Administrador de Relaciones, con clave fiscal. No se puede automatizar. `npm run delegaciones` lista a los que esperan.
- **"Verificada" no prueba que el punto de venta exista.** Medido en homologación (2026-11-30): ARCA contesta 0 como último comprobante tanto para un punto de venta nuevo como para uno inexistente. Un punto de venta mal cargado recién falla al emitir; el plan de emisión tiene que tratar ese rechazo con un mensaje que lo diga.
- **Nada ata un CUIT a un tenant salvo "el primero que lo carga"** (hallazgo de la review final del plan 1, 2026-11-30; **decisión abierta del dueño, a cerrar antes del plan 2**). La delegación en ARCA es de un CUIT hacia Arándano, no hacia un tenant. Si un local borra su tenant o cambia de CUIT, la delegación sigue viva en ARCA: otro tenant que cargue ese CUIT queda "verificado" al primer intento y, cuando exista la emisión, podría facturar a nombre de ese contribuyente. Al revés, cualquiera puede cargar un CUIT ajeno y bloquear a su dueño con "ya está en uso", y ese mensaje revela si un CUIT es cliente de Arándano. Hoy no hay daño posible porque no se emite nada. Opciones a decidir: que la primera verificación de un CUIT la confirme Arándano (ya hay un paso manual por alta), o guardar una lápida del CUIT liberado.
- **Borrar un tenant se lleva sus comprobantes fiscales** (review final del plan 2 de facturación, 2026-12-14). `comprobantes_fiscales.tenant_id` es `ON DELETE CASCADE`, como toda tabla por tenant, y esa tabla es dato fiscal: el único rastro del número, el CAE y la clave de idempotencia de cada comprobante que ARCA autorizó. Hoy no hay daño posible: dar de baja un local no existe como camino en la app, y producción no emite. El día que se construya la baja (o la migración de un tenant a VPC dedicada, que también "lo saca" de la base compartida), tiene que **exportar y conservar los comprobantes antes de borrar nada**, y conviene decidir entonces si la FK pasa a `RESTRICT` para que un `DELETE` del tenant falle en vez de llevárselos. Procedimiento a mano para un comprobante trabado: `docs/runbook-stacks.md`, *Un comprobante que no se resolvió*.
- **Un comprobante puede quedar `PENDIENTE` para siempre** (review final del plan 2, 2026-12-14). Si al reintentar la librería rechaza la entrada guardada por un error de input permanente —por ejemplo, una actualización de `facturas` que endurece una validación—, el reintento no cierra la fila a propósito (puede quedar una reserva abierta en `arca_store` que bloquearía el punto de venta) y la deja `PENDIENTE`, con un `log.error`. Hoy se resuelve a mano con el procedimiento del runbook. **Deuda antes de encender producción:** un script de conciliación que consulte ARCA por punto de venta y número con el CUIT del local y haga el `UPDATE` de la fila sin `psql` a mano. Nunca tocando `arca_store`.
- **Sigue abierto con qué CUIT opera Arándano en producción.** Si arranca con un CUIT personal y después pasa a una sociedad, cada local tiene que rehacer su delegación. Es del dueño y bloquea encender la facturación en producción, no el desarrollo.
- **El cobro del plan sale de la cuenta personal de Mercado Pago del dueño** (decisión del dueño, 2026-12-02: *"por el momento ya que estamos arrancando"*). Una suscripción pertenece a la cuenta que cobra, así que pasar a una cuenta del negocio no es cambiar `MP_ACCESS_TOKEN` y `MP_WEBHOOK_SECRET`: **cada local suscripto tiene que volver a autorizar en Mercado Pago contra la cuenta nueva**, y hasta que lo haga no cobra. El diseño no lo impide (el historial de `Suscripcion` y la cancelación previa al suscribirse ya cubren tener una vieja y una nueva), pero es un paso de cada local, no nuestro. Por eso conviene hacer el cambio **mientras los suscriptos sean pocos**: el costo crece con cada local. El ciclo no construyó una migración de cuenta; se diseña cuando haga falta. Además la cuenta personal es un punto único de falla (una restricción de la cuenta frena todos los cobros) y mezcla las finanzas personales con las del negocio. Spec: *La cuenta que cobra*.
- Al no correr Redis, cualquier feature futura que lo necesite (rate limiting distribuido, cache compartido entre instancias) es una decisión consciente de sumar una pieza nueva, no un default.
- El servidor único es punto único de falla. Aceptable mientras se valida el producto; pasar a alta disponibilidad quedará motivado por necesidad real, no por adelantado.
- **El núcleo puede quedar con forma de servicio técnico.** Se implementa un solo módulo primero (órdenes de trabajo), así que existe el riesgo de que el núcleo absorba supuestos de ese rubro y después no aguante turnos ni gastronomía. Mitigación: los puntos de extensión se diseñan mirando los tres módulos desde el inicio, aunque dos todavía no se escriban. Cuando se implemente Turnos, cualquier cosa que obligue a modificar el núcleo es una señal de que la abstracción falló ahí.
- **Gastronomía es el módulo con más competencia instalada** (Fudo, Maxirest) y el más pesado de construir. Conviene tratarlo como el último de los tres y sólo si hay demanda concreta, no por completar la grilla.
- **Los presets se multiplican.** Cada rubro nuevo agrega datos demo y nomenclatura que hay que mantener. Si crecen sin control, se vuelven una carga silenciosa: conviene que un preset sea chico por definición y que ningún preset pueda introducir lógica.
- **Dev y producción comparten kernel, disco y CPU de forma permanente.** Es una decisión tomada, no un estado transitorio: no hay una segunda máquina prevista. Los límites de recursos, la rotación de logs y la swap son la única defensa entre un build y un cliente caído. Que sigan puestos es parte del checklist de deploy, no algo que se configura una vez y se olvida. El día que el ruido de desarrollo se note en el servicio, la salida es mover dev a un VPS chico — no aflojar los límites.
- **Sin feature flags, cada deploy alcanza a todos los clientes a la vez.** El healthcheck, los smoke tests y el rollback automático son la única red, así que su calidad no es negociable: un healthcheck superficial deja el rollback automático sin criterio para dispararse. Vale revisar esta decisión cuando la base de clientes crezca lo bastante como para que una hora de servicio degradado cueste más que mantener flags.
- **La ventana de montar todo esto se cierra con el primer cliente.** La separación de entornos, los backups, el gate de `deploy.sh` y el cutover del DNS ya están: desde el 2026-08-10 `arandano.app` y `*.arandano.app` resuelven al servidor y se sirven con un certificado que un navegador acepta. Lo que queda es más chico pero no menos filoso: el healthcheck completo (falta el check de pg-boss; el de tenant ya está). Cuanto menos quede, más vale cerrarlo ahora: después del primer tenant real, cada cambio se hace con datos de alguien encima.

## Decisiones abiertas del modelo de datos

Las levantó el review final del motor de stock y ventas (2026-08-09). Ninguna es
un defecto de lo construido: son decisiones que hoy están tomadas **por omisión**.
Dos ya se cerraron (el costo del movimiento y los huecos de SKU); las dos que
quedan abiertas se siguen encareciendo con cada mes que pasa.

- ~~**El costo del movimiento no se puede backfillear.**~~ **Cerrada**
  (2026-08-11, ciclo de inventario). `MovimientoStock.costoUnitario
  Decimal(12,2)?` existe y el ingreso de mercadería lo captura, opcional. Se
  cerró en el ciclo que construyó la pantalla que conoce ese número —el
  momento en que alguien tiene la factura del proveedor en la mano— y no
  después, que es lo que la volvía una puerta de una sola dirección.
  **Ya no es una puerta de una sola dirección** (2026-11-30, ciclo del costo
  tardío): `cargarCosto` agrega un movimiento de motivo `COSTO` y delta 0 que
  completa o corrige el costo sin tocar el stock ni romper el append-only. Un
  producto sin costo **se sigue vendiendo** (y congela `NULL`): el bloqueo de
  esa venta se construyó y se sacó antes del primer deploy, y vuelve después de
  una carga masiva de costos (ver el ciclo en `proximos-pasos.md`). **Sigue siendo un solo costo por
  artículo, el último** (el más reciente con `costoUnitario`, sea `INGRESO` o
  `COSTO`): cargarlo revalúa todo el stock, y el costo por tanda o promedio
  ponderado es otro ciclo. Las ventas viejas que ya congelaron `NULL` siguen
  fuera del margen.
  ~~**Nadie la lee todavía.**~~ **Cerrada** (2026-08-22, ciclo del rediseño de
  inventario). El tile "Último costo" de `/inventario/[id]` es su primer
  lector: busca el ingreso con costo cargado más reciente —no el ingreso más
  reciente a secas, que puede no tenerlo— y calcula el margen contra el
  precio de venta actual. Sigue sin haber reportes de margen ni costo
  promedio agregados sobre todo el catálogo; eso sigue siendo su propio
  ciclo, si alguna vez hace falta.
- **La secuencia de SKU puede tener huecos, y es a propósito.** Decidido en el
  mismo ciclo (2026-08-11). `Tenant.proximoSkuArticulo` se incrementa en **su
  propia transacción comiteada**, separada de la que inserta el artículo, y no
  es una prolijidad: con el `UPDATE` adentro de la transacción del alta, un
  choque de unicidad la rollbackeaba entera —contador incluido—, así que cada
  reintento volvía a pedir el mismo número y el bucle no convergía nunca. Al
  comitear aparte, toda alta que falle después quema un número.

  **Es exactamente la decisión inversa a la de `Venta.numero`, y las dos están
  bien.** Un SKU es un código opaco que nadie recita: un hueco no se ve. El
  número de venta se dice por teléfono, así que ahí el hueco es el problema y el
  rollback del contador es lo que se quiere — por eso `proximoNumero` en
  `lib/ventas/crear.ts` **no** cambia y **no** hay que armonizarlo con éste. No
  tiene el defecto, justamente porque no reintenta.
- **Stock por sucursal: hoy el default es "un tenant por local", sin que esté
  escrito.** Este documento vende sucursales como límite de plan, pero
  `Articulo.stock` es un escalar: no hay dónde poner la sucursal. Multi-sucursal
  no es una columna más — es mover el stock a una tabla `(articulo, sucursal)` y
  arrastrar con él `MovimientoStock`, `Venta` y todas las consultas. Es la
  migración más cara que tiene este schema por delante. Las dos respuestas son
  legítimas: "un tenant por local" (barata, y coherente con que el alta de tenant
  sea instantánea) o "va a haber `sucursalId` y sabemos lo que cuesta". Hoy rige
  la primera por omisión.
- **`MovimientoStock` sólo sabe nacer de una venta**, y eso choca con lo que este
  documento le promete a los módulos. El origen del movimiento es `ventaId`, una
  FK concreta. Cuando lleguen órdenes de trabajo descontando repuestos y
  gastronomía descontando insumos por receta, cada módulo va a querer **su propia
  columna nullable en una tabla del núcleo** (`orden_de_trabajo_id`,
  `comanda_id`), y la lógica que filtra por origen se duplica por módulo. Es
  exactamente el riesgo que la sección anterior nombra: que el núcleo quede con
  forma de servicio técnico. Las dos salidas conocidas —columna por módulo, o el
  par `(origenTipo, origenId)` sin FK— tienen costos distintos. El cambio en sí
  es aditivo; lo caro es elegir mal y descubrirlo con tres módulos escritos.

  **El módulo de Órdenes de Trabajo ya existe** (2026-08-15, recepción y
  seguimiento del equipo —
  `docs/superpowers/specs/2026-08-15-servicio-tecnico-design.md`), y la
  decisión **sigue abierta a propósito**: ese ciclo se cortó antes de
  repuestos, así que no toca `MovimientoStock` ni ningún punto de extensión del
  núcleo — el propio spec lo dice como mitigación del riesgo de arriba. "Elegir
  con el módulo en la mano" pedía un módulo que ya esté descontando stock de
  verdad, no uno que todavía manda a `/vender` a mano al entregar. La decisión
  pasa entonces al **ciclo de repuestos**, que es el próximo de la lista de
  "Lo que sigue" de ese spec y el que puede elegir bien, porque es el que va a
  sentir el costo de elegir mal.

Y una que era de ese mismo review quedó cerrada: **`crearVenta` ya es
idempotente** (2026-08-11, ciclo de la UI de ventas). `Venta.claveIdempotencia`
con `@@unique([tenantId, claveIdempotencia])`: el punto de venta genera una
clave por venta, y si el mismo submit llega dos veces —doble click, F5 sobre el
POST, reintento de red— la segunda devuelve la venta que ya existe en vez de
cobrar dos veces y descontar el stock dos veces. Se cerró en el ciclo que
construyó el botón, y con la tabla todavía vacía, que es cuando la migración
era más barata.

~~Sigue abierta la otra: **`Venta.numero` es el correlativo interno y no sirve
como número fiscal**.~~ **Cerrada** (2026-12-14, plan 2 de facturación): la
numeración fiscal la lleva ARCA y vive en `comprobantes_fiscales` (punto de
venta, tipo y número, con su CAE), no en `Venta.numero`, que sigue siendo el
correlativo interno. Una venta tiene a lo sumo un comprobante vivo (índice único
parcial) y esa tabla no se borra nunca.

