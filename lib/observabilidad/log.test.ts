import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { logs, SeverityNumber } from '@opentelemetry/api-logs'
import {
  InMemoryLogRecordExporter,
  LoggerProvider,
  SimpleLogRecordProcessor,
} from '@opentelemetry/sdk-logs'
import { atributosDeError, log } from './log'

let exportador: InMemoryLogRecordExporter

beforeEach(() => {
  logs.disable()
  exportador = new InMemoryLogRecordExporter()
  logs.setGlobalLoggerProvider(
    new LoggerProvider({ processors: [new SimpleLogRecordProcessor({ exporter: exportador })] }),
  )
  vi.spyOn(console, 'info').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

afterEach(() => {
  logs.disable()
  vi.restoreAllMocks()
})

describe('log', () => {
  it('emite el mensaje con su severidad y los atributos definidos', () => {
    log.warn('[bot] algo', { tenant_id: 't1', intentos: 2, vacio: undefined, nulo: null })

    const [registro] = exportador.getFinishedLogRecords()
    expect(registro.body).toBe('[bot] algo')
    expect(registro.severityNumber).toBe(SeverityNumber.WARN)
    expect(registro.severityText).toBe('WARN')
    expect(registro.attributes).toEqual({ tenant_id: 't1', intentos: 2 })
  })

  it('sigue escribiendo en consola, que es lo que lee docker logs', () => {
    const error = new Error('se cayó')
    log.error('[pg pool] error', { tenant_id: 't1' }, error)
    expect(console.error).toHaveBeenCalledWith('[pg pool] error', { tenant_id: 't1' }, error)

    log.info('hola')
    expect(console.info).toHaveBeenCalledWith('hola')
  })

  it('agrega el error con las convenciones exception.* de OpenTelemetry', () => {
    log.error('falló', {}, new TypeError('no es una función'))

    const [registro] = exportador.getFinishedLogRecords()
    expect(registro.severityNumber).toBe(SeverityNumber.ERROR)
    expect(registro.attributes['exception.type']).toBe('TypeError')
    expect(registro.attributes['exception.message']).toBe('no es una función')
    expect(registro.attributes['exception.stacktrace']).toMatch(/^\s+at /)
  })

  it('no tira aunque el logger falle: casi siempre se loguea desde un catch', () => {
    logs.disable()
    logs.setGlobalLoggerProvider({
      getLogger: () => ({
        enabled: () => true,
        emit: () => {
          throw new Error('exportador roto')
        },
      }),
    })
    expect(() => log.error('falló', {}, new Error('x'))).not.toThrow()
    expect(console.error).toHaveBeenCalled()
  })

  it('sin exportación arrancada no hace nada más que escribir en consola', () => {
    logs.disable()
    expect(() => log.warn('sin PostHog')).not.toThrow()
    expect(console.warn).toHaveBeenCalledWith('sin PostHog')
  })
})

describe('atributosDeError', () => {
  it('omite el mensaje de los errores de validación de Prisma, que copian los valores de la query', () => {
    class PrismaClientValidationError extends Error {}
    const error = new PrismaClientValidationError('Invalid `prisma.cliente.create()`: { dni: "30111222" }')

    const atributos = atributosDeError(error)
    expect(atributos['exception.type']).toBe('PrismaClientValidationError')
    expect(atributos['exception.message']).not.toContain('30111222')
    // El stack de V8 repite el mensaje en su primera línea: tampoco puede estar ahí.
    expect(atributos['exception.stacktrace'] ?? '').not.toContain('30111222')
  })

  it('mantiene el mensaje del resto de los errores, recortado', () => {
    const atributos = atributosDeError(new Error('x'.repeat(5000)))
    expect(atributos['exception.type']).toBe('Error')
    expect(atributos['exception.message']).toHaveLength(2000)
  })

  it('acepta cualquier cosa que se haya tirado, no sólo un Error', () => {
    expect(atributosDeError('texto')).toEqual({ 'exception.type': 'string', 'exception.message': 'texto' })
  })
})
