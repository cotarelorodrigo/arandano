import { afterEach, describe, expect, it, vi } from 'vitest'
import { logs } from '@opentelemetry/api-logs'
import { InMemoryLogRecordExporter } from '@opentelemetry/sdk-logs'
import { iniciarExportacionDeLogs } from './iniciar'
import { log } from './log'

afterEach(() => {
  logs.disable()
  vi.restoreAllMocks()
})

describe('iniciarExportacionDeLogs', () => {
  it('sin POSTHOG_PROJECT_KEY no arranca nada: así dev, stage y los tests no mandan', () => {
    expect(iniciarExportacionDeLogs({})).toBeNull()
    expect(iniciarExportacionDeLogs({ POSTHOG_PROJECT_KEY: '   ' })).toBeNull()
  })

  it('con la clave, los logs de la app salen por el exportador con el SHA de la imagen', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const exportador = new InMemoryLogRecordExporter()
    const provider = iniciarExportacionDeLogs(
      { POSTHOG_PROJECT_KEY: 'phc_prueba', GIT_SHA: 'abc1234' },
      exportador,
    )
    expect(provider).not.toBeNull()

    log.error('[mercadopago] webhook', { tenant_id: 't1' })
    await provider!.forceFlush()

    const [registro] = exportador.getFinishedLogRecords()
    expect(registro.body).toBe('[mercadopago] webhook')
    expect(registro.resource.attributes['service.name']).toBe('arandano')
    expect(registro.resource.attributes['service.version']).toBe('abc1234')
    await provider!.shutdown()
  })
})
