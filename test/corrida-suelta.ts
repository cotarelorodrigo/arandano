/**
 * Una "segunda corrida" de mentira, para `postgres-efimero.test.ts`: levanta
 * su propio Postgres, avisa cuál es y se queda viva hasta que la maten (corrida
 * interrumpida) o hasta que le llegue SIGTERM (corrida que termina bien).
 */
import { levantar, bajar, contenedor, urlSuperusuario } from './postgres-efimero'

async function main() {
  await levantar()
  process.on('SIGTERM', () => void bajar().then(() => process.exit(0)))
  setInterval(() => {}, 1_000)
  console.log(JSON.stringify({ contenedor: contenedor(), url: urlSuperusuario() }))
}

void main().catch((e) => {
  console.error(e)
  process.exit(1)
})
