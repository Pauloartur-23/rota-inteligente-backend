import { randomInt } from 'node:crypto'
import { type Request, Router } from 'express'
import { z } from 'zod'
import { enviarEmail } from '../auth/email'
import { prisma } from '../db'
import { diaDe, filaDoTerminal } from '../services/agenda'
import { triagemDo } from '../services/routing'
import { erro, exige, idDe, texto } from './auth'

// Começo do pedido: o cliente cadastra com o código que já tem; o terminal valida e gera o PED-XXXXX,
// que vai por email ao cliente. Daí o cliente passa o PED para a transportadora que contratar.
export const pedidos = Router()

const LETRAS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789' // sem 0/O/1/I para não confundir
const codigoPed = () => `PED-${Array.from({ length: 5 }, () => LETRAS[randomInt(LETRAS.length)]).join('')}`
async function codigoLivre() {
  for (;;) {
    const c = codigoPed()
    const usado = (await prisma.pedido.findUnique({ where: { codigo: c } })) || (await prisma.participacao.findUnique({ where: { codigo: c } }))
    if (!usado) return c
  }
}
const data = (d: Date | null) => (d ? d.toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' }) : '—')
const publico = (p: { terminal?: { nome: string } | null; transportadora?: { nome: string } | null } & Record<string, unknown>) => ({
  ...p,
  terminal: p.terminal?.nome ?? null,
  transportadora: p.transportadora?.nome ?? null,
})
const incluir = { terminal: { select: { nome: true } }, transportadora: { select: { nome: true } }, cargas: { select: { toneladas: true, voltas: true, agendamentos: { select: { chegadaPrevista: true } } } } } as const

// Terminais para o cliente escolher
pedidos.get('/pedidos/terminais', exige(), async (_req, res) => {
  res.json(await prisma.terminal.findMany({ select: { id: true, nome: true }, orderBy: { nome: 'asc' } }))
})

// ---------- Cliente ----------
const orgDe = (req: Request) => req.usuario!.organizacaoId!

pedidos.get('/cliente/pedidos', exige('cliente'), async (req, res) => {
  const lista = await prisma.pedido.findMany({ where: { clienteOrgId: orgDe(req) }, orderBy: { criadoEm: 'desc' }, include: incluir })
  res.json(lista.map(publico))
})

pedidos.post('/cliente/pedidos', exige('cliente'), async (req, res) => {
  const d = z
    .object({
      codigoCliente: texto(40),
      tipoOperacao: z.enum(['exportacao', 'importacao']),
      produto: texto(80),
      toneladas: z.coerce.number().positive().max(500_000),
      navio: z.string().trim().max(80).default(''),
      terminalId: z.coerce.number().int().positive(),
      origem: texto(120),
      prazo: z.iso.date().optional().or(z.literal('').transform(() => undefined)),
    })
    .parse(req.body)
  const org = await prisma.organizacao.findUniqueOrThrow({ where: { id: orgDe(req) } })
  if (!(await prisma.terminal.findUnique({ where: { id: d.terminalId } }))) throw erro(404, 'Terminal não encontrado')
  if (await prisma.pedido.findFirst({ where: { clienteOrgId: org.id, codigoCliente: d.codigoCliente, status: { not: 'recusado' } } }))
    throw erro(409, 'Você já mandou um pedido com este código')
  const p = await prisma.pedido.create({
    data: {
      status: 'aguardando',
      codigoCliente: d.codigoCliente,
      clienteOrgId: org.id,
      cliente: org.nome,
      terminalId: d.terminalId,
      tipoOperacao: d.tipoOperacao,
      produto: d.produto,
      toneladas: d.toneladas,
      navio: d.navio || null,
      origem: d.origem,
      prazo: d.prazo ? new Date(d.prazo + 'T12:00:00') : null,
    },
  })
  res.status(201).json(p)
})

// ---------- Terminal ----------
async function terminalDo(req: Request) {
  const t = await prisma.terminal.findUnique({ where: { organizacaoId: orgDe(req) } })
  if (!t) throw erro(403, 'Sua conta não está ligada a um terminal')
  return t
}

pedidos.get('/terminal/pedidos-cliente', exige('terminal'), async (req, res) => {
  const t = await terminalDo(req)
  const lista = await prisma.pedido.findMany({
    where: { terminalId: t.id, clienteOrgId: { not: null } },
    orderBy: [{ status: 'asc' }, { criadoEm: 'desc' }],
    include: incluir,
  })
  res.json(lista.map(publico))
})

async function pedidoAguardando(req: Request) {
  const t = await terminalDo(req)
  const p = await prisma.pedido.findFirst({ where: { id: idDe(req), terminalId: t.id }, include: { clienteOrg: true } })
  if (!p) throw erro(404, 'Pedido não encontrado')
  if (p.status !== 'aguardando') throw erro(409, `Este pedido já foi ${p.status}`)
  return { p, t }
}

// Libera: gera o PED-XXXXX e avisa o cliente por email (se o email falhar, nada muda)
pedidos.post('/terminal/pedidos-cliente/:id/liberar', exige('terminal'), async (req, res) => {
  const { p, t } = await pedidoAguardando(req)
  const codigo = await codigoLivre()
  const atualizado = await prisma.$transaction(
    async (tx) => {
      const r = await tx.pedido.updateMany({ where: { id: p.id, status: 'aguardando' }, data: { status: 'liberado', codigo, liberadoEm: new Date() } })
      if (!r.count) throw erro(409, 'Este pedido já foi tratado')
      if (p.clienteOrg)
        await enviarEmail(
          p.clienteOrg.email,
          `Pedido ${codigo} liberado pelo ${t.nome}`,
          `Olá, ${p.clienteOrg.nome}!\n\nSeu pedido foi validado e liberado pelo ${t.nome}.\n\n` +
            `Código do pedido: ${codigo}\nSeu código: ${p.codigoCliente ?? '—'}\n` +
            `Operação: ${p.tipoOperacao === 'exportacao' ? 'Exportação' : 'Importação'} de ${p.produto}\n` +
            `Toneladas: ${p.toneladas.toLocaleString('pt-BR')} t\nNavio: ${p.navio ?? '—'}\nOrigem: ${p.origem}\nPrazo: ${data(p.prazo)}\n\n` +
            `Passe o código ${codigo} para a transportadora que vai levar a carga: com ele ela entra no pedido.`,
        )
      return tx.pedido.findUniqueOrThrow({ where: { id: p.id } })
    },
    { timeout: 30_000 },
  )
  res.json(atualizado)
})

pedidos.post('/terminal/pedidos-cliente/:id/recusar', exige('terminal'), async (req, res) => {
  const { motivo } = z.object({ motivo: texto(300) }).parse(req.body)
  const { p, t } = await pedidoAguardando(req)
  await prisma.$transaction(
    async (tx) => {
      await tx.pedido.update({ where: { id: p.id }, data: { status: 'recusado', motivoRecusa: motivo } })
      if (p.clienteOrg)
        await enviarEmail(
          p.clienteOrg.email,
          `Pedido ${p.codigoCliente ?? ''} recusado pelo ${t.nome}`,
          `Olá, ${p.clienteOrg.nome}!\n\nO ${t.nome} não liberou o pedido ${p.codigoCliente ?? ''} (${p.produto}, ${p.toneladas.toLocaleString('pt-BR')} t).\n\nMotivo: ${motivo}\n\nVocê pode corrigir e mandar de novo.`,
        )
    },
    { timeout: 30_000 },
  )
  res.json({ ok: true })
})

// Agenda do terminal: as voltas agendadas num dia, na ordem de chegada (a fila do dia)
pedidos.get('/terminal/agenda', exige('terminal'), async (req, res) => {
  const t = await terminalDo(req)
  const { dia } = z.object({ dia: z.iso.date().optional() }).parse(req.query)
  const ini = dia ? new Date(dia + 'T00:00:00') : diaDe(new Date())
  const fim = new Date(+ini + 86_400_000)
  const lista = await prisma.agendamento.findMany({
    where: { terminalId: t.id, chegadaPrevista: { gte: ini, lt: fim } },
    orderBy: [{ chegadaPrevista: 'asc' }, { id: 'asc' }],
    omit: { polyline: true },
    include: { carga: { include: { motorista: { select: { nome: true } }, pedido: { select: { codigo: true, cliente: true, produto: true, transportadora: { select: { nome: true } } } } } } },
  })
  // próximos dias com caminhões agendados, para o terminal navegar
  const proximos = await prisma.agendamento.findMany({ where: { terminalId: t.id, chegadaPrevista: { gte: diaDe(new Date()) } }, select: { chegadaPrevista: true } })
  const dias = [...new Set(proximos.map((a) => diaDe(a.chegadaPrevista).toISOString()))].sort()
  res.json({
    terminal: { nome: t.nome, porHora: t.capacidadeDescargaPorHora, triagem: triagemDo({ ...t, triagem: null }).triagem },
    dia: ini,
    dias,
    fila: lista.map(({ carga, ...a }, i) => ({
      ...a,
      posicao: i + 1,
      placa: carga.placa,
      motorista: carga.motorista?.nome ?? null,
      pedido: carga.pedido.codigo,
      cliente: carga.pedido.cliente,
      produto: carga.pedido.produto,
      transportadora: carga.pedido.transportadora?.nome ?? null,
      toneladas: carga.toneladas,
    })),
  })
})

// O cliente acompanha as viagens agendadas do pedido dele
pedidos.get('/cliente/pedidos/:id/agenda', exige('cliente'), async (req, res) => {
  const p = await prisma.pedido.findFirst({ where: { id: idDe(req), clienteOrgId: orgDe(req) } })
  if (!p) throw erro(404, 'Pedido não encontrado')
  const lista = await prisma.agendamento.findMany({
    where: { carga: { pedidoId: p.id } },
    orderBy: [{ chegadaPrevista: 'asc' }],
    select: { id: true, volta: true, terminalId: true, saidaSugerida: true, chegadaPrevista: true, janelaInicio: true, janelaFim: true, distanciaKm: true, carga: { select: { placa: true, toneladas: true } } },
  })
  res.json(await Promise.all(lista.map(async ({ carga, ...a }) => ({ ...a, placa: carga.placa, toneladas: carga.toneladas, fila: await filaDoTerminal(a) }))))
})
