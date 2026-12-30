# Funciones por plan — diseño

> Ciclo "límites por plan" de `docs/contexto/proximos-pasos.md` (pendiente 3).
> Conversado con el dueño el 2026-12-03.

## Intención

Hoy el plan de un local sólo define cuánto se le cobra: todo local ve y usa
todo. La página de precios promete otra cosa —ARCA sólo en Profesional, el bot
desde Negocio, 3/5/15 usuarios— y nada lo hace cumplir.

Este ciclo hace que **cada local vea y use lo que incluye su plan**, y lo arma
para **N funciones**, no para ARCA: mover una función de plan o cambiar un
límite tiene que ser cambiar un dato **en la base, sin deploy** (pedido
explícito del dueño). También tiene que admitir **casos a medida**: un cliente
con una configuración propia, por ejemplo 20 usuarios.

## Objetivos

- Un catálogo de funciones conocido por el código, con dos tipos:
  - **interruptor** (sí/no): `arca`, `bot`, `reportes`, y las que vengan
    (reseñas, ventas frías, turnos…);
  - **cantidad** (entero o ilimitado): `usuarios`; después `sucursales`.
- En la base, **qué incluye cada plan** (una fila por plan y función) y
  **excepciones por local** que le ganan al plan.
- Una sola pregunta para todo el código: *"¿este local tiene X?"* /
  *"¿cuánto X puede tener?"*. Quien pregunta no sabe si la respuesta salió del
  plan, de una excepción o de una regla de abajo.
- Comandos para cambiarlo sin deploy, como `planes:precio`:
  `planes:funcion <PLAN> <función> <valor>` y
  `planes:excepcion <subdominio> <función> <valor>` (más la forma de quitar
  una excepción).
- **La página de precios sale de la misma fuente**: lo que lista cada plan
  deja de ser texto suelto en `app/sitio/datos.ts` y se deriva de la base,
  así no puede prometer algo que la app no da.
- Hacerlo cumplir en lo que hoy existe: usuarios, bot, facturación ARCA y
  reportes.

## No-objetivos

- **El precio a medida.** Va en su propio ciclo, después de éste (decisión del
  dueño): toca el cobro recién encendido —monto propio en Mercado Pago, la
  pasada de precios salteándolo, el aviso de una suba negociada—.
- Sucursales, seguimiento de ventas frías y pedido de reseñas: **no existen
  todavía**, así que no hay nada que bloquear. Cada una, cuando se construya,
  declara su función en el catálogo y su bloqueo.
- Una pantalla de administración para el dueño de Arándano: los comandos
  alcanzan.
- Cobrar los módulos (órdenes de trabajo, turnos, gastronomía): sigue
  vigente que **los módulos no se cobran aparte ni se atan al plan**
  (CLAUDE.md). El catálogo de funciones es para capacidad y features
  transversales, no para módulos.

## Anti-objetivos (sería un fracaso aunque funcione)

- **Sacarle algo a un cliente que ya lo usa sin que nadie lo decida.**
  MundoPCell y Waffles Pro son exentos y siguen con todo.
- **Cortarle el acceso a un empleado en medio del turno** porque el local
  quedó por encima de su límite.
- **Un error de tipeo que apaga una función en silencio**: un nombre de
  función o un valor inválido tiene que rechazarse, no guardarse.
- Que la página de precios y la app vuelvan a ser dos listas.
- Fallar abierto por accidente (la lección de `BOT_HABILITADO_EN`): si falta
  la fila de una función para un plan, la regla tiene que ser explícita y
  testeada, no un `undefined` que se lee como "sí".

## Decisiones tomadas

1. **La lista vive en la base**, no en el código (dueño: "quiero cambiarlo sin
   deploy"). Límite que no se puede saltear: **una función nueva siempre
   necesita un deploy**, porque alguien escribe su bloqueo; lo que queda sin
   deploy es moverla de plan, prenderla/apagarla y cambiar un límite.
2. **Enfoque A: tabla plan × función, más tabla de excepciones por local**
   (ver *Enfoques*).
3. **Cómo se resuelve una función para un local**, en este orden:
   1. local **exento** (`acceso_hasta` NULL) → tiene todo, ilimitado;
   2. **excepción** del local para esa función → gana;
   3. **plan** del local (`tenants.plan_id`) → su fila;
   4. local **sin plan y no exento** (la prueba de 7 días) → lo que tenga
      **Profesional**, el plan que se quiere vender. Hoy no existe elegir plan
      al registrarse (el registro público no está abierto); cuando exista, la
      prueba usa el plan elegido.
4. **Lo que el local no tiene lo ve bloqueado, no escondido**: la entrada
   aparece con "Disponible en <plan más barato que la incluye>" y lleva a
   `/suscripcion` para cambiar de plan. La función también vende.
5. **Por encima del límite (bajó de plan, o se cambió el plan):**
   - **cantidades**: lo que ya existe sigue funcionando —los 10 usuarios
     siguen entrando—, pero no se puede crear uno más hasta quedar por debajo.
     No se borra ni se desactiva a nadie solo.
   - **interruptores**: se bloquea crear cosas nuevas (no emite más
     facturas, el bot deja de responder), pero lo ya hecho se sigue viendo:
     las facturas emitidas son del local y siguen consultándose.
6. **Casos a medida** = un plan cualquiera (o un plan "A medida" sin
   funciones propias) más sus excepciones. Sin deploy.
7. **Quitar algo de un plan va con aviso; dar algo, en el momento** (dueño,
   2026-12-03). Bajar un límite o apagar una función en un plan que ya se
   paga es, para el que paga, una suba de precio, y las subas llevan aviso
   (`precios_de_plan`, 30 días). Por eso los valores de un plan son **filas
   con `vigente_desde`**, como los precios: la consulta toma la vigente hoy, el
   comando pide fecha y rechaza un recorte con menos aviso que el de los
   precios; subir un límite o prender una función puede regir desde ya. Avisar
   del recorte a los locales afectados reusa el mecanismo de avisos de la
   suscripción (`lib/suscripcion/avisos.ts`) — el builder decide cómo.
8. **La página de precios sale entera de la base** (dueño, 2026-12-03). Lo que
   la app no hace no se promete: "3 sucursales", "Seguimiento de ventas frías"
   y "Pedido de reseñas" **salen de la página** hasta que existan (misma regla
   con la que se sacó Instagram). Las líneas que todo plan tiene ("Ventas,
   stock y caja", "Catálogo público") se cargan como funciones interruptor
   prendidas en todos los planes, así no queda ninguna línea a mano. Siguen a
   mano sólo lo que no es una función: "Todo lo del <plan anterior>", el
   detalle de cada tarjeta y la tarjeta de Premium.
9. **Usuarios: el dueño cuenta** (dueño, 2026-12-03). "3 usuarios" son 3
   personas que pueden entrar, dueño incluido. Los desactivados no cuentan.
   **Reactivar** a uno con el local en el límite se bloquea igual que crear
   uno nuevo.
10. **Bot apagado** (decisión del diseñador): deja de responder y de mandar
    mensajes; las conversaciones anteriores se siguen viendo. Los mensajes
    entrantes se siguen guardando, para que el local no pierda lo que le
    escribieron si vuelve a prenderlo.
11. **ARCA apagado** (decisión del diseñador): no emite comprobantes nuevos; lo
    emitido se sigue consultando. La configuración (delegación del CUIT) se ve
    pero no se puede iniciar ni cambiar.
12. **Excepciones** (decisión del diseñador): pueden quedar **por debajo** del
    plan (un Profesional sin ARCA) y **sobreviven a un cambio de plan** — los
    casos a medida se manejan a mano. Una excepción rige en el momento, sin
    aviso: es un acuerdo con ese cliente.

## Enfoques considerados

- **A. Tabla plan × función + excepciones por local** — elegido. La base
  valida (función conocida, valor del tipo correcto), cada cambio queda con su
  fecha, y "¿qué planes tienen ARCA?" es una consulta. Es la misma forma que ya
  usan los precios (`precios_de_plan`). Cuesta dos tablas y dos comandos.
- **B. Columna JSON en cada plan** (`{"arca": true, "usuarios": 5}`) —
  descartado: la base acepta cualquier cosa, un `"arka"` mal escrito pasa sin
  aviso y le apaga la función al local sin que nadie se entere; no hay
  historial.
- **Funciones guardadas por local, sin plan** — descartado: cada cambio de
  plan copia la lista entera, y "Negocio tiene 5 usuarios" deja de ser cierto
  en un solo lugar.

## Restricciones del proyecto que aplican

- Migración **aditiva** (expand/contract) y deployable con el gate de siempre.
- Las tablas nuevas son **catálogo global**, no datos de un tenant: siguen el
  patrón de `planes_comerciales` y `precios_de_plan` respecto de RLS y de qué
  rol las escribe (los comandos corren como owner, igual que `planes:precio`).
  La tabla de excepciones sí nombra un tenant: el builder decide si va con RLS
  de tenant o como catálogo de owner, con el criterio de que **un local no
  puede escribirse su propia excepción**.
- La resolución corre en cada request que necesita saberlo: tiene que poder
  leerse junto con lo que ya se lee del tenant (hoy `resolver_tenant_acceso`
  devuelve `acceso_hasta` y `plan_id`) sin sumar una consulta por función.
- El bloqueo vale **en el servidor** (acciones, rutas del bot, emisión), no
  sólo en la UI: esconder un botón no impide un POST.
- Interacción con lo existente:
  - el bot ya tiene `BOT_HABILITADO_EN` (lista por subdominio, sólo para el
    rollout): la función `bot` se suma, no lo reemplaza;
  - la facturación ya tiene `FACTURACION_APAGADA` en `lib/facturacion/entorno.ts`
    (interruptor de entorno): misma relación.

## Valores iniciales (los de la página de precios hoy)

| Función | Básico | Negocio | Profesional |
|---|---|---|---|
| `usuarios` | 3 | 5 | 15 |
| `bot` | no | sí | sí |
| `reportes` | no | sí | sí |
| `arca` | no | no | sí |

Premium no tiene clave ni filas: es a medida.

> **Cambió el 2026-12-30 (ARA-4):** `arca` está desde Negocio. Lo que rige se lee
> de `funciones_de_plan`; esta tabla es la carga inicial.

## Lo que queda al builder

- Nombres de tablas, columnas y de la función de resolución; cómo se
  representa "ilimitado".
- Qué cuenta exactamente como "reportes" en la app actual (hoy: el gráfico de
  ventas y lo que se le parezca) y dónde va cada bloqueo de las cuatro
  funciones.
- Cómo se ve el estado bloqueado, dentro del sistema de diseño
  (`docs/sistema-de-diseno.md`).
- Si los comandos piden confirmación mostrando cuántos locales afecta el
  cambio (recomendado: sí, igual que un cambio de precio).
- Un local que dio de baja pero todavía tiene acceso pago sigue viendo lo del
  último plan que pagó: ya funciona, porque `tenants.plan_id` se conserva tras
  la baja (`COALESCE` en `lib/suscripcion/notificacion.ts`).
