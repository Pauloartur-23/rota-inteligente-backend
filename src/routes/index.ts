import { type Request, type Response, Router } from 'express'
import { z } from 'zod'
import { prisma } from '../db'
import { registrar } from '../eventos'
import { emitirEstado, emSerie } from '../loop'
import { relogio } from '../relogio'
import { estadoDoMapa } from '../services/mapa'
import { pausarTerminal, retomarTerminal } from '../services/plano'
import { incidentes, tileTransito } from '../services/transito'
import { erroHttp } from '../util'

// O relógio roda sozinho (1 s = 1 min) e o dia recomeça sozinho; os controles manuais saíram com a barra superior.
export const api = Router()

/** Ações que mudam o estado: rodam em série com o laço e, no fim, avisam todos os clientes. */
const acao = (fn: (corpo: unknown, req: Request) => Promise<unknown>) => async (req: Request, res: Response) => {
  const r = await emSerie(() => fn(req.body, req))
  await emitirEstado()
  res.json(r ?? { ok: true })
}

const idDe = (req: Request) => z.coerce.number().int().positive().parse(req.params.id)

// Mapa da operação
api.get('/mapa/estado', async (_req, res) => {
  res.json(await estadoDoMapa())
})

// Imprevistos (vão para a interface do porto)
api.post(
  '/terminais/:id/pausar',
  acao(async (corpo, req) => {
    const { motivo } = z.object({ motivo: z.string().trim().min(1).max(120) }).parse(corpo)
    return pausarTerminal(idDe(req), motivo)
  }),
)
api.post('/terminais/:id/retomar', acao(async (_corpo, req) => retomarTerminal(idDe(req))))

// Triagem: o operador libera o caminhão atendido; a vaga é preenchida pelo próximo da fila no tique seguinte
api.post(
  '/triagens/:id/liberar/:caminhaoId',
  acao(async (_corpo, req) => {
    const triagemId = idDe(req)
    const caminhaoId = z.coerce.number().int().positive().parse(req.params.caminhaoId)
    const c = await prisma.caminhao.findUnique({ where: { id: caminhaoId } })
    if (!c || c.triagemId !== triagemId) throw erroHttp(404, 'Este caminhão não está nesta triagem')
    if (c.status !== 'em_triagem') throw erroHttp(409, `${c.placa} não está em atendimento`)
    await prisma.caminhao.update({ where: { id: c.id }, data: { status: 'triado', statusDesde: relogio.agora() } })
    await registrar('triagem_liberou', `${c.placa} liberado pela triagem para o terminal.`, { caminhaoId: c.id, triagemId })
  }),
)

// Trânsito
api.get('/transito/incidentes', async (_req, res) => {
  res.json(await incidentes())
})
api.get('/transito/tiles/:z/:x/:y', async (req, res) => {
  const [z, x, y] = [req.params.z, req.params.x, req.params.y].map(Number)
  if (![z, x, y].every((n) => Number.isInteger(n) && n >= 0) || z > 22) {
    res.status(400).end()
    return
  }
  const r = await tileTransito(z, x, y)
  if (!r?.ok) {
    res.status(r ? r.status : 404).end()
    return
  }
  res.set('Content-Type', 'image/png').set('Cache-Control', 'public, max-age=60').send(Buffer.from(await r.arrayBuffer()))
})
