import { Router } from 'express'
import { z } from 'zod'
import { registrar } from '../eventos'
import { prisma } from '../db'
import { relogio } from '../relogio'
import { hojeAs } from '../util'
import { filaDoTerminal } from '../services/agenda'
import { exige } from './auth'

// Tela do motorista: só a viagem do caminhão atribuído a ele, o código da guarita e os avisos dela.
export const motorista = Router()

// Ordem no terminal: quem ainda vai descarregar hoje, pela janela e pela saída sugerida.
const ATIVOS = ['liberado', 'a_caminho', 'atrasado', 'no_patio', 'em_triagem', 'triado', 'chamado']
const NO_PATIO = ['no_patio', 'em_triagem']
async function filaDo(c: { id: number; terminalId: number; status: string }) {
  if (!ATIVOS.includes(c.status)) return null
  const todos = await prisma.caminhao.findMany({
    where: { terminalId: c.terminalId, status: { in: ATIVOS } },
    select: { id: true, status: true, horaChegadaPatio: true, cotas: { orderBy: { id: 'desc' }, take: 1, select: { janelaInicio: true, horaSaidaSugerida: true } } },
  })
  const t = (d?: Date | null) => (d ? +d : Infinity)
  const ordem = todos.sort(
    (a, b) => t(a.cotas[0]?.janelaInicio) - t(b.cotas[0]?.janelaInicio) || t(a.cotas[0]?.horaSaidaSugerida) - t(b.cotas[0]?.horaSaidaSugerida) || a.id - b.id,
  )
  const posicao = ordem.findIndex((x) => x.id === c.id) + 1
  // na triagem: quantos chegaram antes e ainda esperam ser chamados
  const patio = todos.filter((x) => NO_PATIO.includes(x.status)).sort((a, b) => t(a.horaChegadaPatio) - t(b.horaChegadaPatio) || a.id - b.id)
  const naTriagem = NO_PATIO.includes(c.status) ? patio.findIndex((x) => x.id === c.id) + 1 : null
  return { posicao, total: ordem.length, naFrente: posicao - 1, naTriagem, esperandoNaTriagem: patio.length }
}

motorista.get('/motorista/viagem', exige('motorista'), async (req, res) => {
  const u = await prisma.usuario.findUniqueOrThrow({ where: { id: req.usuario!.id }, include: { organizacao: true } })
  const c = await prisma.caminhao.findFirst({
    where: { motoristaId: u.id },
    orderBy: { id: 'desc' },
    include: { rota: true, empresa: true, terminal: true, cotas: { orderBy: { id: 'desc' }, take: 1, include: { navio: true } } },
  })
  const eu = {
    nome: u.nome,
    email: u.email,
    dados: JSON.parse(u.dados) as Record<string, string>,
    transportadora: u.organizacao ? { nome: u.organizacao.nome, telefone: u.organizacao.telefone, email: u.organizacao.email } : null,
  }
  if (!c) {
    res.json({ agora: relogio.agora(), eu, viagem: null, avisos: [] })
    return
  }
  const cota = c.cotas[0]
  const [fila, pedido] = await Promise.all([filaDo(c), cota ? prisma.participacao.findUnique({ where: { navioId_empresaId: { navioId: cota.navioId, empresaId: c.empresaId } } }) : null])
  const eventos = await prisma.evento.findMany({ where: { hora: { gte: hojeAs(0) }, tipo: { not: 'plano' } }, orderBy: { id: 'desc' }, take: 300 })
  const avisos = eventos
    .filter((e) => {
      const refs = JSON.parse(e.refs) as { caminhaoId?: number; placas?: string[]; terminalId?: number }
      return refs.caminhaoId === c.id || refs.placas?.includes(c.placa) || ((e.tipo === 'pausa' || e.tipo === 'retomada') && refs.terminalId === c.terminalId)
    })
    .slice(0, 20)
    .map((e) => ({ id: e.id, hora: e.hora, tipo: e.tipo, descricao: e.descricao }))
  res.json({
    agora: relogio.agora(),
    eu,
    viagem: {
      id: c.id,
      placa: c.placa,
      pedidoCodigo: pedido?.codigo ?? null,
      fila,
      status: c.status,
      statusDesde: c.statusDesde,
      origem: c.origemNome,
      cliente: c.empresa.nome,
      terminal: { nome: c.terminal.nome, status: c.terminal.status, motivoPausa: c.terminal.motivoPausa, pausaAte: c.terminal.pausaAte },
      navio: cota?.navio ? { nome: cota.navio.nome, tipoOperacao: cota.navio.tipoOperacao, produto: cota.navio.produto } : null,
      toneladas: c.capacidadeToneladas,
      janelaInicio: cota?.janelaInicio ?? null,
      janelaFim: cota?.janelaFim ?? null,
      saidaSugerida: cota?.horaSaidaSugerida ?? null,
      codigoAcesso: cota && cota.status !== 'expirada' ? cota.codigoAcesso : null,
      saidaReal: c.horaSaidaReal,
      chegadaPatio: c.horaChegadaPatio,
      chegadaPrevista: c.rota?.chegadaPrevista ?? null,
      distanciaKm: c.rota?.distanciaKm ?? null,
      tempoComTransitoMin: c.rota?.tempoComTransitoMin ?? null,
      atrasoTransitoMin: c.rota?.atrasoTransitoMin ?? null,
      progresso: c.progressoRota,
      rota: c.rota ? { polyline: JSON.parse(c.rota.polyline), trechos: JSON.parse(c.rota.trechos), posicao: [c.posLat, c.posLng] } : null,
    },
    avisos,
  })
})

// Próximas viagens do motorista: as cargas de pedidos em que o operador o designou
type Agenda = { id: number; volta: number; terminalId: number; janelaInicio: Date; janelaFim: Date; chegadaPrevista: Date; saidaSugerida: Date; distanciaKm: number; tempoMin: number; atrasoTransitoMin: number; provedor: string; codigoAcesso: string; polyline?: string }
type CargaDoPedido = {
  id: number
  placa: string
  toneladas: number
  voltas: number
  data: Date | null
  agendamentos: Agenda[]
  pedido: {
    codigo: string | null
    cliente: string
    tipoOperacao: string
    produto: string
    origem: string
    navio: string | null
    prazo: Date | null
    horasPorVolta: number | null
    terminal: { nome: string } | null
    cargas: { id: number }[]
  }
}
// Horário de cada volta (a cada horasPorVolta) e o lugar na fila do pedido: por enquanto, a ordem de saída
// dos caminhões do pedido. shortcut: a fila real (com as outras transportadoras e o terminal) entra depois.
const cargaPublica = async ({ pedido: { cargas, terminal, horasPorVolta, ...pedido }, agendamentos, ...c }: CargaDoPedido, comRota = false) => ({
  // cada volta com a rota calculada, a janela, a saída, o código da guarita e o lugar exato na fila do terminal
  agenda: await Promise.all(
    agendamentos.map(async ({ polyline, ...a }) => ({ ...a, fila: await filaDoTerminal(a), ...(comRota && polyline ? { rota: JSON.parse(polyline) as [number, number][] } : {}) })),
  ),
  id: c.id,
  placa: c.placa,
  toneladas: c.toneladas,
  voltas: c.voltas,
  data: c.data,
  horarios: c.data ? Array.from({ length: c.voltas }, (_, k) => new Date(c.data!.getTime() + k * (horasPorVolta ?? 0) * 3_600_000)) : [],
  fila: { posicao: cargas.findIndex((x) => x.id === c.id) + 1, total: cargas.length },
  pedido: { ...pedido, terminal: terminal?.nome ?? null, horasPorVolta },
})
const incluirPedido = {
  pedido: {
    select: {
      codigo: true,
      cliente: true,
      tipoOperacao: true,
      produto: true,
      origem: true,
      navio: true,
      prazo: true,
      horasPorVolta: true,
      terminal: { select: { nome: true } },
      cargas: { select: { id: true }, orderBy: [{ data: 'asc' as const }, { id: 'asc' as const }] },
    },
  },
  agendamentos: { orderBy: { volta: 'asc' as const } },
}

motorista.get('/motorista/cargas', exige('motorista'), async (req, res) => {
  const cargas = await prisma.carga.findMany({ where: { motoristaId: req.usuario!.id }, orderBy: [{ data: 'asc' }, { id: 'asc' }], include: incluirPedido })
  res.json(await Promise.all(cargas.map((c) => cargaPublica(c))))
})

motorista.get('/motorista/cargas/:id', exige('motorista'), async (req, res) => {
  const c = await prisma.carga.findFirst({ where: { id: Number(req.params.id) || 0, motoristaId: req.usuario!.id }, include: incluirPedido })
  if (!c) {
    res.status(404).json({ erro: 'Viagem não encontrada' })
    return
  }
  res.json(await cargaPublica(c, true))
})

// ---------- Avisos na estrada (estilo Waze) ----------
const TIPOS_VIA = { transito: 'Trânsito', acidente: 'Acidente', perigo: 'Perigo na pista' } as const
const DURACAO_ALERTA_MS = 2 * 60 * 60_000

// Qualquer pessoa logada vê os avisos das últimas 2 horas
motorista.get('/alertas-via', exige(), async (_req, res) => {
  const desde = new Date(Date.now() - DURACAO_ALERTA_MS)
  const lista = await prisma.alertaVia.findMany({ where: { criadoEm: { gte: desde } }, orderBy: { id: 'desc' }, take: 200 })
  res.json(lista.map((a) => ({ id: a.id, tipo: a.tipo, lat: a.lat, lng: a.lng, criadoEm: a.criadoEm, meu: a.usuarioId === _req.usuario!.id })))
})

// O motorista marca o ponto onde está; vira aviso para a transportadora dele também
motorista.post('/motorista/alertas', exige('motorista'), async (req, res) => {
  const { tipo, lat, lng } = z
    .object({ tipo: z.enum(['transito', 'acidente', 'perigo']), lat: z.number().min(-34).max(6), lng: z.number().min(-74).max(-28) })
    .parse(req.body)
  const c = await prisma.caminhao.findFirst({ where: { motoristaId: req.usuario!.id }, orderBy: { id: 'desc' }, select: { id: true, placa: true } })
  const a = await prisma.alertaVia.create({ data: { tipo, lat, lng, usuarioId: req.usuario!.id, caminhaoId: c?.id ?? null } })
  await registrar('via', `${TIPOS_VIA[tipo]} avisado por ${req.usuario!.nome}${c ? ` (${c.placa})` : ''}.`, { caminhaoId: c?.id, alertaViaId: a.id })
  res.status(201).json({ id: a.id })
})

// Tirar o próprio aviso (marcou errado ou já passou)
motorista.delete('/motorista/alertas/:id', exige('motorista'), async (req, res) => {
  const r = await prisma.alertaVia.deleteMany({ where: { id: Number(req.params.id) || 0, usuarioId: req.usuario!.id } })
  if (!r.count) {
    res.status(404).json({ erro: 'Aviso não encontrado' })
    return
  }
  res.json({ ok: true })
})
