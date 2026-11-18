import { Router } from 'express'
import { prisma } from '../db'
import { relogio } from '../relogio'
import { hojeAs } from '../util'
import { exige } from './auth'

// Tela do motorista: só a viagem do caminhão atribuído a ele, o código da guarita e os avisos dela.
export const motorista = Router()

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
      placa: c.placa,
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
