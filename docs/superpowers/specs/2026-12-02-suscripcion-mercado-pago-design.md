# Spec: cobrarle el plan a cada local con una suscripción de Mercado Pago

**Fecha**: 2026-12-02

**Origen**: conversación con el dueño del producto a partir del tutorial
<https://github.com/goncy/next-mercadopago> (carpeta
`integraciones/suscripciones`). De los dos usos posibles de Mercado Pago
—cobrarle el plan a cada local, o que cada local le cobre a sus clientes— el
dueño eligió el primero: *"el caso 1"*.

**Cómo se decidió**: lo marcado **(dueño)** lo dijo el dueño del producto en la
conversación. Lo marcado **(llamada propia)** lo decidió quien escribió este
spec y el dueño lo revisa al leerlo.

## Por qué y para cuándo

**(dueño)** El objetivo es tener el cobro listo **antes de abrir el registro
público**, no cobrarle a un local puntual. Hoy el alta es manual
(`npm run tenant:crear`) y el registro está apagado a propósito
(`app/api/auth/registro-publico.test.ts`); cuando se abra, un local que se da de
alta solo tiene que poder probar, elegir un plan, pagar, y —si deja de pagar—
que el sistema reaccione sin que nadie intervenga.

Este ciclo **no abre el registro**: deja el cobro funcionando para los locales
que existan, de forma que abrirlo después no requiera tocar el cobro.

## Lo que existe hoy

- `Tenant.estado` es `TRIAL | ACTIVO | SUSPENDIDO`, con `TRIAL` por defecto.
  `SUSPENDIDO` bloquea todo: `lib/auth/sesion.ts:37` no devuelve sesión,
  `app/login/page.tsx:21` y `app/page.tsx:111` llaman a `forbidden()`, el
  manifest, el ícono y el webhook de WhatsApp responden 404.
- No hay plan por tenant, ni fecha de fin de trial, ni nada de cobro.
- Los precios existen sólo como texto de la landing, en `app/sitio/datos.ts`
  (`PLANES`): Básico $24.900, Negocio $44.900, Profesional $79.900, Premium a
  medida; todos "por mes, IVA incluido", con la acción "Probar 5 días".
- pg-boss **no está configurado** (pendiente en `docs/contexto/proximos-pasos.md`
  y en `lib/health/checks.ts:194`).
- La facturación ARCA **no emite todavía**: el plan 1 del ciclo de ARCA está
  cerrado, la emisión es el plan 2.
- No hay infraestructura de mail.

## Lo que cuenta como éxito

1. El dueño de un local en trial entra a `/suscripcion`, elige Básico, Negocio
   o Profesional, paga en Mercado Pago y vuelve con el local activo, sin que
   nadie de Arándano toque nada.
2. Todos los meses Mercado Pago le cobra solo, y cada cobro aprobado extiende
   el acceso del local y queda registrado en la base.
3. Un local que deja de pagar ve un aviso durante 10 días y después queda
   suspendido. Al pagar, vuelve a estar activo solo.
4. Una suba de precio se anuncia con 30 días y después se aplica a todas las
   suscripciones del plan sin intervención manual.
5. El canario y los locales que ya existen no se ven afectados.

## Fuera de alcance

- **Facturar los cobros** **(dueño)**: *"no facturemos por ahora las
  suscripciones a la app"*. El ciclo deja cada cobro aprobado guardado con lo
  necesario para facturarlo después (ver *Modelo de datos*).
- **Límites por plan** (usuarios, sucursales, bot, reportes) **(llamada
  propia)**: hoy nada los controla y es su propio ciclo. Acá el plan sólo
  define cuánto se cobra.
- **Premium** **(llamada propia)**: es a medida y va por provisioning.
- Abrir el registro público, prorrateo al cambiar de plan, pago anual, cupones
  y mails.

## Decisiones

1. **(dueño)** Cobrar el plan con **Suscripciones de Mercado Pago**.
2. **(dueño)** **Cuando no hay pago, 10 días de gracia y después suspensión.**
   Primero se eligieron 7; al saberse que Mercado Pago reintenta un cobro
   fallido durante 10 días, el dueño la llevó a 10: *"10 días"*. Así la
   suspensión llega recién cuando Mercado Pago dejó de intentar.
   Vale para el trial que vence sin suscripción y para el cobro mensual que no
   entra. Durante la gracia el local funciona normal, con un aviso fijo y el
   botón para pagar.
3. **(dueño)** **Las subas de precio alcanzan a los ya suscriptos, con aviso
   previo.** **(llamada propia)** El aviso es de **30 días**, como parámetro.
4. **(dueño)** **Una suscripción sin plan asociado por local** (approach 1,
   abajo). Los planes viven en la base de Arándano; Mercado Pago sólo ve un
   monto mensual por local.
5. **(dueño)** **No se factura en este ciclo.**
6. **El primer cobro depende de si al local le quedan días pagos.**
   - **(llamada propia)** **Desde el trial, se cobra en el momento** y el trial
     termina ahí. Los días de trial que quedaban no se acreditan: son prueba,
     no pago.
   - **(dueño)** **Si le quedan días pagos** (se dio de baja y se arrepiente,
     o se resuscribe después de que Mercado Pago cancelara la anterior), **el
     primer cobro arranca cuando se le terminan**: *"la A"*. No se le cobra dos
     veces el mismo período. Se construye con `auto_recurring.start_date =
     accesoHasta`. Mercado Pago sólo reconoce `start_date` junto con
     `end_date`, así que **(llamada propia)** `end_date` va a 10 años: es un
     horizonte, no un vencimiento que se espere alcanzar, y el builder
     confirma en las cuentas de prueba que no hay un máximo menor. En este caso
     la suscripción queda `authorized` sin cobros hasta esa fecha, y la
     extensión de 48 h de *El acceso es una fecha* no aplica: el local ya tiene
     acceso.
7. **(llamada propia)** **Cambiar de plan** modifica el monto de la misma
   suscripción, sin prorrateo: rige desde el próximo débito.
8. **(llamada propia)** **Darse de baja** cancela la suscripción en Mercado
   Pago. El local sigue activo hasta el fin del período pagado y después entra
   en la gracia como cualquier otro.
9. **(llamada propia)** **La suspensión por falta de pago no es un job: es una
   fecha.** Ver *El acceso es una fecha*.
10. **(llamada propia)** **Los locales que ya existen quedan exentos de cobro**,
    canario incluido. Sin esto, el gate suspendería a su propio canario a los 5
    días y el healthcheck se caería.
11. **(llamada propia)** **Un local suspendido por falta de pago deja entrar al
    dueño, y sólo a `/suscripcion`.** Los empleados ven que el local está
    suspendido y que tiene que resolverlo el dueño. La suspensión manual
    (`estado = SUSPENDIDO`) sigue siendo un bloqueo total, como hoy.
12. **(llamada propia)** **HTTP directo contra la API de Mercado Pago, sin el
    SDK `mercadopago`**, aislado detrás de un puerto propio. Ver *Integración*.

## Approaches considerados

| | Cómo cobra | Suba de precio | Cambio de plan | Veredicto |
|---|---|---|---|---|
| **1. Suscripción sin plan por local** (`PreApproval`, `status: pending`) | Débito automático; el local autoriza en Mercado Pago | Un `PUT /preapproval/{id}` por suscripción (documentado) | El mismo `PUT` | **Elegido (dueño)**: es el único que cumple sin dudas las decisiones 3 y 7, y es el que prueba el tutorial |
| **2. Planes de Mercado Pago** (`preapproval_plan`) | Débito automático, adhiriendo al plan | No está documentado que cambiar el monto del plan alcance a los ya adheridos: si no lo hace, la decisión 3 se cae | Cancelar y volver a suscribir | Descartado. Además, adherir a un plan pide tarjeta tokenizada (Bricks), no la redirección |
| **3. Un link de pago por mes** (Checkout Pro) | El local paga a mano cada mes | Trivial: cada link lleva el monto del día | Trivial | Descartado: sin débito automático, cada mes es una ocasión de caer en gracia |

## Lo que se verificó en la documentación de Mercado Pago

Leído el 2026-12-02 en `mercadopago.com.ar/developers` y en el código de
`mercadopago/sdk-nodejs`. Lo marcado *inferencia* no está documentado y hay que
confirmarlo contra las cuentas de prueba (ver *Lo primero que hay que
verificar*).

- **Monto**: `PUT /preapproval/{id}` acepta `auto_recurring.transaction_amount`
  y `currency_id` (frecuencia y fechas son inmutables). **No está documentado**
  si Mercado Pago le avisa al pagador, si hay tope, ni desde qué débito rige.
  Por eso el aviso de 30 días lo da Arándano: es el único aviso que sabemos que
  existe.
- **`payer_email`**: obligatorio. *"Validamos durante el pago que el email
  coincida con el del pagador; si no coincide, el pago se rechaza."* El mail
  tiene que ser el de la **cuenta de Mercado Pago con la que el dueño va a
  pagar**, que no tiene por qué ser el de su usuario de Arándano.
- **Cobros fallidos**: la cuota rechazada pasa a `recycling` y Mercado Pago la
  reintenta **hasta 4 veces dentro de 10 días**. Con **3 cuotas rechazadas**
  cancela la suscripción solo. Estados de la suscripción: `pending`,
  `authorized`, `paused`, `canceled` (irreversible; el SDK lo escribe
  `cancelled`, aceptar los dos).
- **Primer cobro**: *"aproximadamente una hora"* después de la autorización
  (documentado para otro flujo; para `pending`, *inferencia*).
- **Webhooks**: `subscription_preapproval` (la suscripción cambió;
  `GET /preapproval/{id}`) y `subscription_authorized_payment` (una cuota se
  creó o cambió; `GET /authorized_payments/{id}`, que trae `preapproval_id`,
  `external_reference`, `transaction_amount`, `debit_date` y
  `payment.status` — `approved` es el que cuenta). El SDK de Node **no tiene
  cliente** para `authorized_payments`. Hay que contestar en menos de 22 s; si
  no, reintenta.
- **Firma `x-signature`**: `ts=…,v1=…`; manifiesto
  `id:<data.id del query>;request-id:<header x-request-id>;ts:<ts>;` (omitiendo
  la parte que falte), HMAC-SHA256 en hex con el secreto del webhook de la
  aplicación. `data.id` va en minúsculas (el SDK no lo hace).
- **`external_reference`**: se acepta al crear y vuelve en cada cuota. Largo
  máximo no documentado.
- **El webhook se configura por aplicación**, no por suscripción: es **una sola
  URL** para todos los locales.

## El acceso es una fecha

**(llamada propia)** En vez de un job que cambie `estado` cuando vence algo, el
tenant guarda **hasta cuándo tiene acceso pago** y el resto se deriva:

- `Tenant.accesoHasta timestamptz NULL`. `NULL` = exento de cobro.
- Con `ahora < accesoHasta` el local funciona normal.
- Con `accesoHasta ≤ ahora < accesoHasta + 10 días` el local está **en
  gracia**: funciona normal y muestra el aviso.
- Con `ahora ≥ accesoHasta + 10 días` el local está **suspendido por falta de
  pago** (decisión 11).

Cómo se mueve:

- **Alta de un local nuevo**: `accesoHasta = alta + 5 días`. El trial *es* la
  primera ventana de acceso.
- **Cobro aprobado**: `accesoHasta` pasa a la `next_payment_date` que informa
  la suscripción, o a `fecha del cobro + 1 mes` si no viene, y nunca
  retrocede. `estado` pasa de `TRIAL` a `ACTIVO`.
- **Cobro rechazado, baja o suscripción cancelada por Mercado Pago**: no se
  toca nada. La fecha vence sola y la gracia arranca sola.
- **Suscripción autorizada sin cobro todavía** (la hora entre autorizar y el
  primer débito): `accesoHasta` pasa a por lo menos `ahora + 48 h`, para que un
  local suspendido que acaba de pagar no siga bloqueado esa hora. Si el cobro
  falla, la fecha vence y vuelve a la gracia.

Por qué no un job: no hay pg-boss, y un job que no corre deja locales entrando
gratis o suspendidos de más. La fecha no tiene esa ventana, se prueba con una
función pura de `(accesoHasta, ahora)`, y la evalúa la misma resolución de
tenant que ya aplica `SUSPENDIDO`.

**La gracia (10 días) coincide con la ventana de reintentos de Mercado Pago
(4 reintentos en 10 días)**. Un local recién queda suspendido cuando Mercado
Pago ya dejó de intentar cobrarle. Si el cobro entra en el último reintento, el
local nunca llega a verse suspendido.

`estado` sigue existiendo: `SUSPENDIDO` es la suspensión manual y gana sobre
todo lo demás, y `TRIAL`/`ACTIVO` quedan como dato para reportes.

**Dónde se evalúa** (llamada propia): `resolver_tenant` devuelve también
`acceso_hasta`, y una función pura en `lib/suscripcion/` calcula el acceso
efectivo (`normal | gracia | suspendido_por_pago | suspendido`). Las guardas
que hoy miran `estado === 'SUSPENDIDO'` pasan a mirar ese resultado, con dos
comportamientos distintos según la decisión 11. El builder enumera todas las
guardas: no alcanza con las tres pantallas, también el manifest, el ícono y el
webhook de WhatsApp.

## Modelo de datos

Todo aditivo, como pide expand/contract.

- **`PlanComercial`**, global (sin `tenant_id`): `clave` (`BASICO | NEGOCIO |
  PROFESIONAL`), `nombre`, `orden`, `activo`. El nombre evita chocar con
  `PlanDePago`, que es otra cosa.
- **`PrecioDePlan`**, global: `planId`, `monto` (`Decimal`, ARS, IVA
  incluido), `anunciadoEn`, `vigenteDesde`. El precio vigente de un plan es la
  fila con el `vigenteDesde` más reciente que no sea futuro. Una suba es una
  fila con `vigenteDesde` futuro, y la base exige `vigenteDesde ≥ anunciadoEn +
  30 días`, salvo la carga inicial. Las filas no se editan ni se borran: son el
  historial de precios.
- **`Tenant`** suma `accesoHasta` (ver arriba) y `planId` (nullable).
- **`Suscripcion`**, por tenant y con RLS: **una fila por `PreApproval`
  creado**, no una por local (llamada propia, a partir de la revisión). Lleva
  `tenantId`, `planId`, `mpPreapprovalId` (único), `estadoMp`, `montoEnMp` (lo
  que Mercado Pago tiene hoy, para saber si falta aplicar una suba),
  `payerEmail`, `creadaEn` y `canceladaEn`. Un índice único parcial asegura **a
  lo sumo una no cancelada por tenant**. La razón: un `init_point` abandonado
  sigue siendo válido. Si se pisara la referencia, un dueño que autoriza el
  viejo y el nuevo pagaría dos veces, y los cobros del viejo no encontrarían
  local. Con el historial, todo `PreApproval` que Arándano creó sigue
  resolviendo a su local.
- **`CobroDeSuscripcion`**, por tenant y con RLS: `mpAuthorizedPaymentId`
  (único: es la idempotencia del webhook), `mpPaymentId`, `suscripcionId`,
  `monto`, `estado`, `fechaDebito`, `planId` al momento del cobro, `creadoEn`.
  Es la tabla de la que va a leer la facturación cuando exista; **(llamada
  propia)** no lleva todavía ninguna columna de factura, la suma el ciclo que
  la use.

**La migración que lo introduce** carga los tres planes con los precios de
`datos.ts` y deja **`accesoHasta = NULL` (exento) a todo tenant existente**
(decisión 10).

**`npm run tenant:crear`** crea locales en trial por defecto (es lo que va a
hacer el registro) y suma `--exento`. El alta del canario de `deploy.sh` y el
de stage usan `--exento`, o el equivalente que corresponda.

## Flujos

### Suscribirse

`/suscripcion`, pantalla del grupo `(app)`, **sólo dueño** (`exigirDuenio`).

1. Muestra el estado del local (trial hasta X / activo, próximo débito / en
   gracia hasta X / suspendido), el plan actual si hay, y los tres planes con
   su precio vigente. Si hay una suba anunciada para un plan, se ve en ese
   plan.
2. El dueño elige un plan y escribe **el mail de su cuenta de Mercado Pago**,
   precargado con el de su usuario y con una línea que explica que tiene que
   coincidir.
3. Si el local tiene una `Suscripcion` no cancelada (una `pending` abandonada,
   o la anterior en un cambio de opinión), el servidor **la cancela primero en
   Mercado Pago** y la marca cancelada. Si esa cancelación falla, no crea la
   nueva (llamada propia: dos débitos vivos es el peor resultado posible).
   Después crea el `PreApproval`: `status: pending`, `reason: "Arándano
   <Plan>"`, `auto_recurring` mensual en ARS con el precio vigente,
   `payer_email`, `external_reference` = id de la suscripción en Arándano y
   `back_url` = `https://<sub>.arandano.app/suscripcion`. Guarda la fila de
   `Suscripcion` y redirige al `init_point`.
4. Al volver, la pantalla **no confía en el query string**: consulta la
   suscripción en Mercado Pago y muestra lo que diga (autorizada → "listo, el
   primer cobro entra en unos minutos").

Un local con una suscripción `authorized` no ve el botón de suscribirse, sino
el cambio de plan y la baja.

### El webhook

`POST https://arandano.app/api/mercadopago`, en el ápex. Es **una sola URL**
para todos los locales porque Mercado Pago la configura por aplicación.

1. Lee el cuerpo crudo y verifica `x-signature`. Si falla, responde 404
   genérico, con el mismo criterio que `app/api/whatsapp/webhook/route.ts`.
2. **Nunca usa el cuerpo como dato**: con `type` y `data.id`, vuelve a pedir el
   recurso a Mercado Pago con el token de Arándano.
3. `subscription_preapproval`: actualiza `estadoMp` y, si pasó a `authorized`
   sin cobros, aplica la extensión de 48 h.
4. `subscription_authorized_payment`: si `payment.status = approved`, inserta el
   `CobroDeSuscripcion` (si ya existe, no hace nada) y extiende `accesoHasta`,
   en la misma transacción.
5. Responde 200 para todo tipo que no le interese, y para todo lo que ya
   procesó.

**El tenant se resuelve por el id de la suscripción, no por el `Host`.** Hace
falta una función `SECURITY DEFINER` que, dado un `mpPreapprovalId`, devuelva
el `tenantId` buscando en todo el historial de `Suscripcion`, canceladas
incluidas: un cobro tardío de una suscripción ya reemplazada también se
registra y se acredita. Un `PreApproval` que Arándano no creó no resuelve y se
ignora con 200, con el mismo cuidado que `resolver_tenant` (`search_path`
fijado, `REVOKE` a `PUBLIC`, `EXECUTE` otorgado por `setup-db-roles.sh`). El
repo descartó este patrón para el webhook de WhatsApp porque obligaba a
repartir un secreto de firma por local a partir de un dato del request. Acá
esa objeción no aplica: el secreto es uno solo, el de Arándano.

El builder confirma que el ápex llega a la app sin pasar por la resolución de
tenant que hoy lo trata como landing.

### Cambiar de plan y darse de baja

- **Cambio**: `PUT /preapproval/{id}` con el precio vigente del plan nuevo;
  después actualiza `Suscripcion.planId`, `montoEnMp` y `Tenant.planId`.
- **Baja**: `PUT` con `status: canceled`, previa confirmación en pantalla de
  que es irreversible y de hasta cuándo sigue activo.

Si Mercado Pago falla, no se toca la base y se muestra el error.

### Subir un precio

1. `npm run planes:precio -- --plan PROFESIONAL --monto 89900` inserta un
   `PrecioDePlan` con `vigenteDesde = ahora + 30 días`. Rechaza menos de 30
   días.
2. Desde ese momento, el dueño de cada local con ese plan ve un aviso fijo en
   la app: *"Desde el <fecha>, tu plan Profesional pasa a $89.900 por mes."*
   El aviso también aparece en `/suscripcion` para quien esté por suscribirse.
3. Un comando diario, `npm run planes:aplicar-precios`, recorre las
   suscripciones `authorized` cuyo `montoEnMp` difiere del precio vigente de su
   plan, hace el `PUT` y actualiza `montoEnMp`. Es idempotente: si Mercado Pago
   falla, lo reintenta al día siguiente.
4. **(llamada propia)** Corre con un timer de systemd en el host contra el
   contenedor de prod, igual que `backup.sh`, hasta que exista pg-boss.
   Necesita su propio dead man's switch, con el criterio de los backups: un
   timer que deja de correr no avisa.

**La landing lee los precios de `PrecioDePlan`** (llamada propia): si no, el
precio vive en dos lugares y se desincroniza. Los textos de cada plan
(`incluye`, `detalle`) se quedan en `datos.ts`. El builder decide cómo se
cachea la landing.

## Integración

**(llamada propia)** `lib/suscripcion/`, como plataforma del núcleo, no como
módulo de rubro:

- `puerto.ts` — `PuertoMercadoPago`: `crearSuscripcion`, `leerSuscripcion`,
  `leerCobro` (authorized payment), `cambiarMonto`, `cancelar`. No importa
  nada.
- `mercadopago.ts` — la única implementación, con `fetch` contra
  `api.mercadopago.com`. Es el único archivo que conoce Mercado Pago, con un
  test de límite igual a `test/limite-de-facturas.test.ts`.
- `firma.ts` — verificación de `x-signature`, función pura, con
  `timingSafeEqual`, el caso de las minúsculas y la tolerancia de `ts`.
- `acceso.ts` — la función pura del acceso efectivo.

**Sin el SDK** porque no cubre `authorized_payments`, que es justo el recurso
que dice si se cobró, y lo que sí cubre son cuatro requests. Es el mismo
criterio que la integración con Meta en `CLAUDE.md` ("llamada HTTP directa").

**Configuración**: `MP_ACCESS_TOKEN` y `MP_WEBHOOK_SECRET` por entorno.
**(llamada propia)** Son **dos aplicaciones de Mercado Pago distintas**: dev
usa una aplicación de la cuenta vendedora de prueba, con su propio webhook
apuntando al túnel de dev y su propio secreto; prod usa la aplicación real de
Arándano, con el webhook en `https://arandano.app/api/mercadopago`. Así la
prueba manual nunca puede desviar notificaciones de producción. Stage y ensayo
corren **sin credenciales**.

**(llamada propia)** **Sin credenciales, el cobro falla cerrado, y eso no
frena el deploy mientras no haya a quién cobrarle**:

- `/suscripcion` dice que el cobro no está disponible.
- El healthcheck falla **sólo si faltan credenciales y existe algún local no
  exento**. Ese local podría quedar suspendido sin forma de pagar, y eso sí
  amerita el rollback. Con todos exentos, como queda prod tras la migración,
  pasa.
- `deploy.sh` no exige las variables. El healthcheck ya cubre el caso que
  importa, y exigirlas ataría el deploy de este ciclo a tener la cuenta
  productiva de Mercado Pago lista.

Así el ciclo se puede deployar antes de tener las credenciales productivas, y
el cobro se enciende cargándolas en `/srv/arandano/prod/.env` antes del primer
local no exento.

## Pruebas

- **Unitarias**: la función de acceso (bordes exactos de la gracia, `NULL`,
  manual gana), la firma (vectores del ejemplo de la documentación más
  minúsculas y manifiesto parcial), el armado del `PreApproval`, la
  idempotencia del cobro y la regla de los 30 días.
- **Contra la base efímera**: la función `SECURITY DEFINER` (sólo devuelve
  tenant para un id existente; `EXECUTE` sólo para `arandano_app`), el webhook
  completo con un doble del puerto, y que un suspendido por pago entra a
  `/suscripcion` siendo dueño y a nada más.
- **Smoke**: `scripts/smoke.sh` suma que `/suscripcion` abra para el dueño del
  canario de stage. El canario es exento y stage no tiene credenciales: lo que
  tiene que mostrar es "sin cobro".
- **Manual en dev, contra las cuentas de prueba** (ver abajo). Dev escucha
  sólo por Tailscale, así que para recibir el webhook hace falta exponer el
  puerto mientras se prueba (**llamada propia**: Tailscale Funnel, encendido
  sólo durante la prueba).

## Lo primero que hay que verificar

Antes de construir sobre ello, contra las cuentas de prueba de Mercado Pago:

1. Que el `PUT` de `transaction_amount` sobre una suscripción `authorized` no
   le pida al pagador volver a autorizar, y desde qué débito rige.
2. Cuándo llega el primer cobro de una suscripción `pending` recién
   autorizada, y qué webhooks llegan en qué orden.
3. Qué trae `data.id` en cada tipo de notificación, y si `x-signature` viene en
   las de suscripción.
4. Qué pasa al pagar con un mail distinto al `payer_email`: el error que ve el
   pagador.

Si (1) resulta en que el pagador tiene que volver a autorizar, la decisión 3
deja de ser automática y hay que volver al dueño antes de seguir.

## La cuenta que cobra

**(dueño)** Por ahora se cobra con **la cuenta personal de Mercado Pago del
dueño**: *"voy a usar mi cuenta personal para cobrar por el momento ya que
estamos arrancando"*. La aplicación productiva se crea en esa cuenta, y
`MP_ACCESS_TOKEN` y `MP_WEBHOOK_SECRET` de prod salen de ahí.

**Lo que cuesta cambiarla después**: una suscripción pertenece a la cuenta que
cobra. Pasar a una cuenta del negocio no es cambiar dos variables: cada local
suscripto tiene que volver a autorizar en Mercado Pago contra la cuenta nueva.
El diseño no lo impide, porque el historial de `Suscripcion` y la cancelación
previa del flujo de suscribirse ya cubren tener una suscripción vieja y una
nueva. Pero es un paso que hace cada local, así que conviene cambiar de cuenta
mientras sean pocos. **(llamada propia)** El ciclo no construye una migración
de cuenta; se diseña cuando haga falta.
