import { type Request, type Response, Router } from 'express'
import { z } from 'zod'
import { prisma } from '../db'
import { registrar } from '../eventos'
import { emitirEstado, emSerie } from '../loop'
import { relogio } from '../relogio'
import { estadoDoMapa } from '../services/mapa'
import { pausarTerminal, retomarTerminal } from '../services/plano'
import { ESTADOS_VAGA, lerVagas } from '../sim/motor'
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
    await prisma.caminhao.update({ where: { id: c.id }, data: { status: 'triado', statusDesde: relogio.agora(), vagaTriagem: null } })
    await registrar('triagem_liberou', `${c.placa} liberado pela triagem para o terminal.`, { caminhaoId: c.id, triagemId })
  }),
)

// O operador chama o primeiro da fila (ordem de chegada ao pátio) para uma vaga disponível e livre
api.post(
  '/triagens/:id/vagas/:vaga/chamar',
  acao(async (_corpo, req) => {
    const t = await prisma.triagem.findUnique({ where: { id: idDe(req) } })
    if (!t) throw erroHttp(404, 'Triagem não encontrada')
    const vaga = z.coerce.number().int().min(0).max(t.atendimentosSimultaneos - 1).parse(req.params.vaga)
    if (lerVagas(t.estadoVagas, t.atendimentosSimultaneos)[vaga] !== 'disponivel') throw erroHttp(409, 'Esta vaga está pausada ou indisponível')
    if (await prisma.caminhao.count({ where: { triagemId: t.id, status: 'em_triagem', vagaTriagem: vaga } })) throw erroHttp(409, 'Esta vaga já está ocupada')
    const c = await prisma.caminhao.findFirst({
      where: { triagemId: t.id, status: 'no_patio', progressoRota: { gte: 1 } },
      orderBy: [{ horaChegadaPatio: 'asc' }, { id: 'asc' }],
    })
    if (!c) throw erroHttp(409, 'Ninguém na fila do pátio')
    await prisma.caminhao.update({ where: { id: c.id }, data: { status: 'em_triagem', statusDesde: relogio.agora(), vagaTriagem: vaga } })
    await registrar('triagem_chamou', `${t.nome}: ${c.placa} chamado para a vaga ${vaga + 1}.`, { caminhaoId: c.id, triagemId: t.id, vaga }, false)
  }),
)

// Vaga de atendimento: disponível, pausada (intervalo) ou indisponível (problema, equipamento quebrado)
api.post(
  '/triagens/:id/vagas/:vaga',
  acao(async (corpo, req) => {
    const t = await prisma.triagem.findUnique({ where: { id: idDe(req) } })
    if (!t) throw erroHttp(404, 'Triagem não encontrada')
    const vaga = z.coerce.number().int().min(0).max(t.atendimentosSimultaneos - 1).parse(req.params.vaga)
    const { estado } = z.object({ estado: z.enum(ESTADOS_VAGA) }).parse(corpo)
    if (estado !== 'disponivel' && (await prisma.caminhao.count({ where: { triagemId: t.id, status: 'em_triagem', vagaTriagem: vaga } }))) {
      throw erroHttp(409, 'Libere o caminhão desta vaga antes de pausar ou marcar indisponível')
    }
    const vagas = lerVagas(t.estadoVagas, t.atendimentosSimultaneos)
    vagas[vaga] = estado
    await prisma.triagem.update({ where: { id: t.id }, data: { estadoVagas: JSON.stringify(vagas) } })
    const texto = { disponivel: 'voltou a atender', pausada: 'está em pausa', indisponivel: 'está indisponível' }[estado]
    await registrar('triagem_vaga', `${t.nome}: vaga ${vaga + 1} ${texto}.`, { triagemId: t.id, vaga })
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
