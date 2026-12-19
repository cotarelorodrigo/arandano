# Resumen diario de ventas por mail — diseño

> 2026-12-19. Primer uso de **Knock** en el producto. El setup de Knock (cuenta,
> canales, claves de Development) se hizo en la misma sesión y está descrito en
> *Contexto* más abajo.

## Qué y por qué

Al terminar el día, cada dueño de un local recibe un mail con lo que vendió:

```
Asunto: Tus ventas del viernes 25/12

  viernes 25/12

  $ 1.284.500        US$ 320
  23 ventas

  Ver el día en Arándano →
```

Es la primera notificación de Arándano y la excusa para dejar Knock conectado
de punta a punta en producción. El dueño pidió "un workflow que mande un mail
con las ventas totales al final del día" y aprobó el contenido de arriba tal
cual: fecha, total en pesos, total en dólares, cantidad de ventas y un link.

Se eligió esto antes que el aviso de traspaso del bot (que quedó para después):
no toca el camino del bot ni la pantalla de venta, así que es casi inerte para
lo que ya está en uso — la forma barata de estrenar una pieza nueva del stack.

## Objetivos

- Un mail por local y por día, a cada usuario activo con rol `DUENO`, a las
  **21:00 hora Argentina**.
- Los números son **los mismos que muestra el tablero en "Hoy"**: salen de
  `metricasDelPeriodo` (`lib/dashboard/metricas.ts`) con el período
  `{ desde: dia, hasta: dia }`. Nunca un segundo cálculo.
- El mail lo arma y lo manda Knock (workflow `resumen-diario`, canal `resend`,
  remitente `avisos@arandano.app`). Arándano sólo calcula y dispara.

## No objetivos

- No hay campanita in-app ni token firmado en este ciclo: el workflow es sólo
  email. La campanita llega con el aviso de traspaso del bot.
- No hay preferencias ni baja del mail desde la app.
- No hay comparación con la semana anterior, medios de pago ni lo más vendido
  (el dueño eligió la versión corta).
- No se configura pg-boss.

## Anti-objetivos

- **Un mail con un número distinto del tablero.** Peor que no mandar nada: el
  dueño deja de confiar en los dos.
- **Dos mails el mismo día** porque el timer se reintentó o se corrió a mano.
- **Datos de los clientes de un local en Knock.** Al tercero viajan sólo
  totales, la fecha y el nombre/mail del dueño (que es usuario de Arándano,
  no cliente del local).
- **Que un local que falla frene a los demás.**

## Contexto (lo que ya existe)

- **Knock**, configurado el 2026-12-19 fuera del repo:
  - Canales: `in-app` (feed) y `resend` (email_resend, from
    `avisos@arandano.app`, configurado en Development y Production con una key
    de Resend distinta por entorno). `knock-email` es el sandbox de Knock: no
    se usa.
  - `.env.dev` tiene `KNOCK_API_KEY`, `KNOCK_PUBLIC_API_KEY` y
    `KNOCK_SIGNING_KEY` de Development. Este ciclo sólo usa `KNOCK_API_KEY`.
  - La `KNOCK_API_KEY` de Production la tiene el dueño; va a
    `/srv/arandano/prod/.env` (no al compose, mismo criterio que
    `RESEND_API_KEY`).
  - Los **canales** sólo se crean desde el dashboard de Knock; los
    **workflows** sí por Management API / CLI, con un service token.
- `arandano.app` verificado en Resend (envío sí, recepción no).
- Tareas diarias: timers de systemd en el host que corren un `.mts` en la
  imagen `arandano-migrate:<sha>` de prod sobre la red del stack
  (`scripts/aplicar-precios.sh`, con `flock`, `--env-file` del `.env` de prod,
  `--memory=512m --cpus=0.5`). Unidades en `/etc/systemd/system/arandano-*`.
- Fechas: `lib/formato/fechas.ts` ancla todo a Buenos Aires
  (`hoyEnArgentina`, `diaEnArgentina`, `inicioDelDia`).

## Enfoques considerados

1. **Timer de systemd + script que calcula y dispara (elegido).** Calza en el
   patrón que ya existe (`aplicar-precios`), los números salen del mismo código
   que el tablero, y no abre nada hacia afuera.
2. **Schedule de Knock + paso *fetch* contra un endpoint de Arándano.** Knock
   dispara a la hora y le pide los números a la app. Descartado: obliga a
   exponer un endpoint nuevo con autenticación propia para un tercero, y la
   programación quedaría fuera del repo.
3. **Cron de pg-boss.** Descartado por ahora: pg-boss no está configurado y
   sería su propio ciclo.

## Diseño

### El puerto

`lib/notificaciones/knock.ts` es el único archivo que conoce Knock — mismo
criterio que `PuertoArca` y `lib/leads/notificar.ts`: HTTP directo con `fetch`,
sin SDK, timeout corto. Expone una función para disparar un workflow con
destinatarios inline (`id` = `User.id`, `email`, `name`), `tenant` = `tenantId`,
`data` y una clave de idempotencia. La clave la recibe como parámetro
obligatorio: el puerto no lee el entorno, y quien lo llama decide qué hacer si
falta (el script nocturno falla fuerte y sale ≠ 0). Stage y el ensayo no
disparan porque no tienen la clave.

### El cálculo y el disparo

`lib/notificaciones/resumen-diario.ts`:

- `resumenDelDia(prisma, dia)` → `{ dia, ars, usd, ventas }` desde
  `metricasDelPeriodo` (`cobrado.ars`, `cobrado.usd`, `cobradas`).
- **Días sin ventas no mandan mail.** *(llamada propia: un domingo cerrado no
  merece un mail que diga cero; reversible con una línea)*
- `data` del trigger, ya formateada en castellano para que el template no
  formatee nada: `fecha` (`viernes 25/12`), `ars` (`$ 1.284.500`), `usd`
  (`US$ 320`, o vacío si es cero, y el template lo omite), `ventas` (número),
  `url` (ver abajo). El formato usa los helpers de `lib/formato/`.
- Idempotencia: `Idempotency-Key` = `resumen-diario:<tenantId>:<dia>`. Un
  reintento del timer o una corrida a mano el mismo día no duplica.

### El script y el timer

- `scripts/resumen-diario.mts`: recorre los tenants activos (como owner),
  calcula cada uno con el cliente de la app (RLS incluido, como
  `reconciliar-cobros`), dispara, y sigue aunque uno falle. Sale con código
  distinto de cero si alguno falló.
- **El día es "el que acaba de cerrar" en Buenos Aires**, no "hoy".
  *(llamada propia, por la revisión)* El timer corre a las 21:00 ART (00:00 UTC
  del día siguiente) y lleva `Persistent=true` como los otros timers, así que
  una corrida atrasada puede caer de madrugada. Regla: el día es
  `diaEnArgentina(ahora − 6 h)`, y si en Buenos Aires son entre las 06:00 y las
  21:00 el día todavía no cerró: sin `--dia`, el script lo dice en el log y no
  manda nada. Así una corrida atrasada hasta las 06:00 ART reporta el día
  correcto, y ninguna corrida manda un día a medias. Nunca la fecha del
  servidor.
- **Flags para correrlo a mano** *(llamada propia, por la revisión)*:
  `--dia=YYYY-MM-DD` (un día ya cerrado), `--subdominio=<x>` (un solo local),
  `--a=<mail>` (manda sólo a esa casilla en vez de a los dueños, con la clave de
  idempotencia sufijada `:prueba` para no gastar la real) y `--aunque-sea-cero`
  (manda aunque no haya ventas). Sin flags, corre como el timer: todos los
  locales, a sus dueños.
- **Sin `KNOCK_API_KEY` en prod falla, no calla.** *(llamada propia, por la
  revisión: es el patrón que ya mordió con `BOT_HABILITADO_EN`)*
  `resumen-diario.sh` la exige con `variable_usable`, como `MP_ACCESS_TOKEN`, y
  el `.mts` sale con error si le falta. El "sin clave no manda" del puerto queda
  para stage y el ensayo, que no corren este script.
- `scripts/resumen-diario.sh` + `arandano-resumen-diario.{service,timer}`
  (`OnCalendar=*-*-* 00:00:00 UTC`), con la misma estructura que
  `aplicar-precios.sh` (lock, imagen de prod, `--env-file`).

### El workflow en Knock

`resumen-diario`, un solo paso de email por el canal `resend`. Se versiona en el
repo (`knock/workflows/resumen-diario/`, formato de la CLI de Knock) y se sube
con el service token, que vive en `.env.dev` como `KNOCK_SERVICE_TOKEN`
(decisión del dueño, 2026-12-19; da acceso a toda la cuenta, así que desde dev
sólo se publica en `development`); en Production se promueve desde el dashboard o la CLI
como paso manual del deploy que estrena el timer. Un test ata las claves de
`data` que manda el script con las variables que usa el template.

### El link

`url` apunta a `https://<subdominio>.arandano.app/ventas` filtrado a ese día
(`/ventas` ya acepta un rango por query string). Llevar al dashboard dejaría
afuera a un plan sin `reportes`; `/ventas` lo ve cualquier dueño.

## Lo que queda al builder

- La forma exacta de los parámetros de fecha de `/ventas`.
- Si conviene filtrar tenants suspendidos por la suscripción (probable: sí, con
  el mismo criterio que usa el resto de la app para un tenant inactivo).
- El HTML del mail dentro del layout por defecto de Knock: sobrio, sin
  imágenes.
- El dead man's switch del timer, si los otros timers lo tienen.
- El helper de formato para `viernes 25/12` (no existe: `fechaLarga` da
  "25 de diciembre de 2026") y el de pesos sin centavos (probablemente
  `formatearPesosRedondos`), contra el ejemplo aprobado.

## Verificación

- Tests: el resumen da los mismos números que el tablero para el mismo día
  (anuladas afuera); sin ventas no dispara; la clave de idempotencia es la
  misma para el mismo tenant y día; el día es el de Buenos Aires a las 00:00
  UTC; las claves de `data` coinciden con el template.
- Dev: correr el script contra `arandano-dev` con la clave de Development y ver
  el mail en una casilla real.
- Prod: después del deploy, una corrida a mano que no toca a ningún cliente:
  `--subdominio=<canario> --dia=<ayer> --a=<mail del dueño de Arándano>
  --aunque-sea-cero`. El canario no tiene ventas y su usuario
  (`canario@arandano.app`) no recibe mail, por eso los dos flags. Recién con
  ese mail en la bandeja se instala el timer.

## Orden del rollout *(llamada propia, por la revisión)*

1. Workflow `resumen-diario` subido y commiteado en Development; script y tests
   verdes contra dev.
2. Deploy del código (el timer todavía no existe: el deploy no lo instala).
3. `KNOCK_API_KEY` de Production en `/srv/arandano/prod/.env`, y el workflow
   promovido a Production.
4. Corrida a mano de verificación (arriba).
5. Recién entonces, el timer vía `scripts/setup-host.sh`. Si el timer existiera
   antes que el workflow en Production, cada noche daría 404.
