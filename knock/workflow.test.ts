import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { Prisma } from '@/generated/prisma/client'
import { datosDelMail, WORKFLOW_RESUMEN } from '@/lib/notificaciones/resumen-diario'

/**
 * El workflow vive en Knock, no en nuestro código: si el template interpola una
 * variable que `datosDelMail` no manda, el mail sale con un hueco y nadie se
 * entera (Liquid no falla ante una variable inexistente). Este test ata las dos
 * puntas: el conjunto de `data.*` del template es exactamente el que manda el
 * código, ni una de más (hueco) ni una de menos (dato que se calcula en vano).
 */
const dir = path.join(__dirname, 'workflows', WORKFLOW_RESUMEN)
const workflow = JSON.parse(readFileSync(path.join(dir, 'workflow.json'), 'utf8'))
const paso = workflow.steps.find((s: { channel_type: string }) => s.channel_type === 'email')
const html = readFileSync(path.join(dir, 'email_1', 'html_body.html'), 'utf8')

describe('workflow resumen-diario de Knock', () => {
  it('las variables data.* del template son exactamente las claves de datosDelMail', () => {
    const texto = `${paso.template.subject}\n${html}`
    const usadas = new Set([...texto.matchAll(/data\.(\w+)/g)].map((m) => m[1]))
    const resumen = { dia: '2026-12-18', ars: new Prisma.Decimal('1000'), usd: new Prisma.Decimal('0'), ventas: 1 }
    expect(usadas).toEqual(new Set(Object.keys(datosDelMail(resumen, 'x'))))
  })

  it('el paso de email usa el canal resend', () => {
    expect(paso.channel_key).toBe('resend')
  })
})
