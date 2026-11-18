import { type Request, type Response, Router } from 'express'
import { z } from 'zod'
import { prisma } from '../db'
import { registrar } from '../eventos'
import { emitirEstado, emSerie } from '../loop'
import { relogio } from '../relogio'
import { estadoDoMapa } from '../services/mapa'
import { pausarTerminal, retomarTerminal } from '../services/plano'
import { incidentes, tileTransito } from '../services/transito'
import { ESTADOS_VAGA, lerVagas } from '../sim/motor'
import { erroHttp } from '../util'
import { exige } from './auth'
import { confereTerminal, porto, terminalOuAdmin } from './porto'

// O relógio roda sozinho (2 s = 1 min, MS_POR_MINUTO) e o dia recomeça sozinho; os controles manuais saíram com a barra superior.
export const api = Router()
api.use(porto) // porto e terminal: transportadoras, cotas, pedidos e navios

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
  terminalOuAdmin,
  acao(async (corpo, req) => {
    await confereTerminal(req, idDe(req))
    const { motivo } = z.object({ motivo: z.string().trim().min(1).max(120) }).parse(corpo)
    return pausarTerminal(idDe(req), motivo)
  }),
)
api.post(
  '/terminais/:id/retomar',
  terminalOuAdmin,
  acao(async (_corpo, req) => {
    await confereTerminal(req, idDe(req))
    return retomarTerminal(idDe(req))
  }),
)

// ---------- Triagem: entrada pelo QR, liberação para o terminal e estado das vagas ----------
// Acesso: perfil triagem (só a própria triagem, a da organização aprovada) ou admin do porto.
const triagemOuAdmin = exige('triagem', 'admin')
async function triagemDaRota(req: Request) {
  const t = await prisma.triagem.findUnique({ where: { id: idDe(req) } })
  if (!t) throw erroHttp(404, 'Triagem não encontrada')
  if (req.usuario?.perfil === 'triagem' && t.organizacaoId !== req.usuario.organizacaoId) throw erroHttp(403, 'Esta triagem não é a sua')
  return t
}
/** Caminhão desta triagem: a triagem é a do terminal de destino dele. */
const daTriagem = (triagemId: number) => ({ terminal: { triagemId } })

// O QR do motorista (código de acesso da cota) é lido e o caminhão vai para a primeira vaga livre.
// Vale também para quem o GPS ainda mostra na estrada: se o QR foi lido, o caminhão está na triagem.
const PODE_ENTRAR = ['liberado', 'a_caminho', 'atrasado', 'no_patio']
api.post(
  '/triagens/:id/ler',
  triagemOuAdmin,
  acao(async (corpo, req) => {
    const t = await triagemDaRota(req)
    const { codigo } = z.object({ codigo: z.string().trim().toUpperCase().length(6, 'O código tem 6 caracteres') }).parse(corpo)
    const cota = await prisma.cota.findUnique({ where: { codigoAcesso: codigo }, include: { caminhao: { include: { terminal: true } } } })
    const c = cota?.caminhao
    if (!cota || !c) throw erroHttp(404, `Código ${codigo} não encontrado`)
    if (c.terminal.triagemId !== t.id) throw erroHttp(409, `${c.placa} é de outra triagem`)
    if (cota.status === 'expirada' || c.status === 'perdeu_vaga') throw erroHttp(409, `${c.placa} perdeu a vaga da janela`)
    if (c.status === 'em_triagem') throw erroHttp(409, `${c.placa} já está na vaga ${(c.vagaTriagem ?? 0) + 1}`)
    if (!PODE_ENTRAR.includes(c.status)) throw erroHttp(409, `${c.placa} já passou pela triagem`)

    const ocupadas = new Set((await prisma.caminhao.findMany({ where: { ...daTriagem(t.id), status: 'em_triagem' } })).map((o) => o.vagaTriagem))
    const vaga = lerVagas(t.estadoVagas, t.atendimentosSimultaneos).findIndex((e, i) => e === 'disponivel' && !ocupadas.has(i))
    if (vaga < 0) throw erroHttp(409, `Nenhuma vaga livre agora: ${c.placa} aguarda`)

    const agora = relogio.agora()
    await prisma.caminhao.update({
      where: { id: c.id },
      data: { status: 'em_triagem', statusDesde: agora, vagaTriagem: vaga, horaChegadaPatio: c.horaChegadaPatio ?? agora, progressoRota: 1 },
    })
    const motorista = c.motoristaId ? (await prisma.usuario.findUnique({ where: { id: c.motoristaId }, select: { nome: true } }))?.nome : null
    await registrar('triagem_entrada', `${t.nome}: ${c.placa}${motorista ? ` (${motorista})` : ''} entrou na vaga ${vaga + 1} (QR lido).`, { caminhaoId: c.id, triagemId: t.id, vaga }, false)
    return { placa: c.placa, vaga }
  }),
)

// O operador libera o caminhão atendido para o terminal; a vaga fica livre para o próximo QR
api.post(
  '/triagens/:id/liberar/:caminhaoId',
  triagemOuAdmin,
  acao(async (_corpo, req) => {
    const t = await triagemDaRota(req)
    const caminhaoId = z.coerce.number().int().positive().parse(req.params.caminhaoId)
    const c = await prisma.caminhao.findFirst({ where: { id: caminhaoId, ...daTriagem(t.id) } })
    if (!c) throw erroHttp(404, 'Este caminhão não está nesta triagem')
    if (c.status !== 'em_triagem') throw erroHttp(409, `${c.placa} não está em atendimento`)
    await prisma.caminhao.update({ where: { id: c.id }, data: { status: 'triado', statusDesde: relogio.agora(), vagaTriagem: null } })
    await registrar('triagem_liberou', `${c.placa} liberado pela triagem para o terminal.`, { caminhaoId: c.id, triagemId: t.id })
  }),
)

// Vaga de atendimento: disponível, pausada (intervalo) ou indisponível (problema, equipamento quebrado)
api.post(
  '/triagens/:id/vagas/:vaga',
  triagemOuAdmin,
  acao(async (corpo, req) => {
    const t = await triagemDaRota(req)
    const vaga = z.coerce.number().int().min(0).max(t.atendimentosSimultaneos - 1).parse(req.params.vaga)
    const { estado } = z.object({ estado: z.enum(ESTADOS_VAGA) }).parse(corpo)
    if (estado !== 'disponivel' && (await prisma.caminhao.count({ where: { ...daTriagem(t.id), status: 'em_triagem', vagaTriagem: vaga } }))) {
      throw erroHttp(409, 'Libere o caminhão desta vaga antes de pausar ou marcar indisponível')
    }
    const vagas = lerVagas(t.estadoVagas, t.atendimentosSimultaneos)
    vagas[vaga] = estado
    await prisma.triagem.update({ where: { id: t.id }, data: { estadoVagas: JSON.stringify(vagas) } })
    const texto = { disponivel: 'voltou a atender', pausada: 'está em pausa', indisponivel: 'está indisponível' }[estado]
    await registrar('triagem_vaga', `${t.nome}: vaga ${vaga + 1} ${texto}.`, { triagemId: t.id, vaga })
  }),
)

// Cliente: acompanha o pedido (a carga dele num navio) pelo código, sem login, como um código de rastreio.
// Devolve as viagens (cotas) dos caminhões desse pedido; posição e status ao vivo vêm do estado do mapa.
api.get('/pedidos/:codigo', async (req, res) => {
  const codigo = z.string().trim().toUpperCase().min(5).max(12).parse(req.params.codigo)
  const p = await prisma.participacao.findUnique({ where: { codigo }, include: { empresa: true, navio: { include: { terminal: true } } } })
  if (!p) throw erroHttp(404, `Pedido ${codigo} não encontrado`)
  const cotas = await prisma.cota.findMany({
    where: { navioId: p.navioId, empresaId: p.empresaId, caminhaoId: { not: null }, status: { in: ['atribuida', 'usada', 'expirada'] } },
    orderBy: [{ janelaInicio: 'asc' }, { id: 'asc' }],
    include: { caminhao: { select: { id: true, placa: true } } },
  })
  res.json({
    codigo,
    empresa: p.empresa.nome,
    terminal: p.navio.terminal.nome,
    navio: { nome: p.navio.nome, produto: p.navio.produto, tipoOperacao: p.navio.tipoOperacao, status: p.navio.status, previsaoAtracacao: p.navio.previsaoAtracacao },
    toneladasNoNavio: p.toneladasNoNavio,
    toneladasFeitas: p.toneladasJaNoArmazem,
    viagens: cotas.map((c) => ({ caminhaoId: c.caminhao!.id, placa: c.caminhao!.placa, janelaInicio: c.janelaInicio, janelaFim: c.janelaFim, status: c.status })),
  })
})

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
