import { type Request, Router } from 'express'
import { z } from 'zod'
import { membro } from '../auth/documentos'
import { enviarEmail } from '../auth/email'
import { prisma } from '../db'
import { relogio } from '../relogio'
import { agendarCarga, filaDoTerminal } from '../services/agenda'
import { alertasDa, comparacaoSemSistema, pontual, rotaDa, situacaoDoMotorista, transportadoraDaOrg, viagensDa } from '../services/transportadoras'
import { criarUsuarioComEmail, email, emailLivre, erro, exige, idDe, reenviarAcesso, texto } from './auth'

// Área da transportadora. Permissões: a transportadora faz tudo. O operador só adiciona: abre pedidos,
// inclui caminhões, cadastra motoristas e põe motorista onde ainda não tem. Não apaga, não edita e não troca.
export const transportadora = Router()

const equipe = exige('transportadora', 'operador')
const dona = exige('transportadora')
const orgDe = (req: Request) => req.usuario!.organizacaoId!
const ehOperador = (req: Request) => req.usuario!.perfil === 'operador'
/** Com placa e motorista, o caminhão ganha rota, janela e fila de cada volta. Se o cálculo falhar, a carga fica salva e o aviso volta. */
async function agendar(cargaId: number) {
  try {
    return { agendadas: await agendarCarga(cargaId) }
  } catch (e) {
    return { agendadas: 0, aviso: (e as Error).message }
  }
}
const SO_ADICIONA = 'O operador só adiciona: não apaga, não edita e não troca o que já foi atribuído'
const anotar = (req: Request, descricao: string) =>
  prisma.atividade.create({ data: { organizacaoId: orgDe(req), usuarioNome: req.usuario!.nome, descricao } })


// ---------- Equipe ----------

transportadora.get('/transportadora/equipe', equipe, async (req, res) => {
  const lista = await prisma.usuario.findMany({
    where: { organizacaoId: orgDe(req), perfil: { in: ['operador', 'motorista'] } },
    orderBy: { nome: 'asc' },
    include: { caminhoes: { include: { cotas: { orderBy: { id: 'desc' }, take: 1 } } } },
  })
  res.json(
    lista.map((u) => {
      const atual = u.caminhoes.find((c) => c.status !== 'concluido') ?? u.caminhoes[0]
      const situacao = situacaoDoMotorista(atual?.status)
      const chegaram = u.caminhoes.filter((c) => c.horaChegadaPatio)
      return {
        id: u.id,
        nome: u.nome,
        email: u.email,
        perfil: u.perfil,
        dados: JSON.parse(u.dados),
        criadoEm: u.criadoEm,
        situacao,
        caminhao: atual ? { id: atual.id, placa: atual.placa, status: atual.status } : null,
        viagens: u.caminhoes.length,
        concluidas: u.caminhoes.filter((c) => c.status === 'concluido').length,
        pontuais: chegaram.filter(pontual).length,
        chegaram: chegaram.length,
      }
    }),
  )
})

transportadora.post('/transportadora/equipe', equipe, async (req, res) => {
  const { perfil, nome, email: e, ...resto } = membro.parse(req.body)
  if (ehOperador(req) && perfil !== 'motorista') throw erro(403, 'O operador só cadastra motoristas')
  await emailLivre(e)
  const usuario = await criarUsuarioComEmail({ email: e, nome, perfil, organizacaoId: orgDe(req), dados: JSON.stringify(resto) })
  await anotar(req, `Cadastrou o ${perfil} ${nome}`)
  res.status(201).json(usuario)
})

const membroDaOrg = async (req: Request) => {
  const u = await prisma.usuario.findFirst({ where: { id: idDe(req), organizacaoId: orgDe(req), perfil: { in: ['operador', 'motorista'] } } })
  if (!u) throw erro(404, 'Membro da equipe não encontrado')
  return u
}

transportadora.delete('/transportadora/equipe/:id', dona, async (req, res) => {
  const u = await membroDaOrg(req)
  await prisma.usuario.delete({ where: { id: u.id } }) // sessões caem junto; caminhões ficam sem motorista
  await anotar(req, `Apagou o ${u.perfil} ${u.nome}`)
  res.json({ ok: true })
})

transportadora.post('/transportadora/equipe/:id/reenviar', dona, async (req, res) => {
  const u = await membroDaOrg(req)
  await reenviarAcesso(u)
  await anotar(req, `Reenviou o acesso de ${u.nome}`)
  res.json({ ok: true })
})

// Importação em lote (planilha CSV ou Excel lida no navegador): cada linha válida vira um acesso por email.
// Linhas com erro voltam com o motivo e não impedem as outras.
transportadora.post('/transportadora/equipe/importar', equipe, async (req, res) => {
  const { perfil, linhas } = z
    .object({ perfil: z.enum(['motorista', 'operador']), linhas: z.array(z.record(z.string(), z.unknown())).min(1).max(200) })
    .parse(req.body)
  if (ehOperador(req) && perfil !== 'motorista') throw erro(403, 'O operador só cadastra motoristas')
  const criados: string[] = []
  const erros: { linha: number; erro: string }[] = []
  for (const [i, linha] of linhas.entries()) {
    const r = membro.safeParse({ ...linha, perfil })
    if (!r.success) {
      erros.push({ linha: i + 2, erro: r.error.issues.map((x) => `${x.path.join('.')}: ${x.message}`).join('; ') })
      continue
    }
    const { perfil: p, nome, email: e, ...resto } = r.data
    try {
      await emailLivre(e)
      await criarUsuarioComEmail({ email: e, nome, perfil: p, organizacaoId: orgDe(req), dados: JSON.stringify(resto) })
      criados.push(nome)
    } catch (err) {
      erros.push({ linha: i + 2, erro: (err as Error).message })
    }
  }
  if (criados.length) await anotar(req, `Importou ${criados.length} ${perfil}${criados.length === 1 ? '' : 'es'} por planilha`)
  res.json({ criados: criados.length, erros })
})

// ---------- Viagens ----------
transportadora.get('/transportadora/viagens', equipe, async (req, res) => {
  res.json({ agora: relogio.agora(), viagens: await viagensDa(orgDe(req)) })
})

transportadora.get('/transportadora/viagens/:id/rota', equipe, async (req, res) => {
  const r = await rotaDa(orgDe(req), idDe(req))
  if (!r) throw erro(404, 'Viagem não encontrada')
  res.json(r)
})

transportadora.post('/transportadora/viagens/:id/motorista', equipe, async (req, res) => {
  const { motoristaId } = z.object({ motoristaId: z.number().int().positive().nullable() }).parse(req.body)
  const c = await prisma.caminhao.findFirst({ where: { id: idDe(req), transportadoraId: (await transportadoraDaOrg(orgDe(req))) ?? -1 } })
  if (!c) throw erro(404, 'Viagem não encontrada')
  if (ehOperador(req) && (c.motoristaId || !motoristaId)) throw erro(403, SO_ADICIONA)
  const m = motoristaId ? await prisma.usuario.findFirst({ where: { id: motoristaId, organizacaoId: orgDe(req), perfil: 'motorista' } }) : null
  if (motoristaId && !m) throw erro(404, 'Motorista não encontrado')
  await prisma.$transaction([
    // um motorista fica em um caminhão por vez
    ...(m ? [prisma.caminhao.updateMany({ where: { motoristaId: m.id, id: { not: c.id } }, data: { motoristaId: null } })] : []),
    prisma.caminhao.update({ where: { id: c.id }, data: { motoristaId: m?.id ?? null, ...(m ? { motorista: m.nome } : {}) } }),
  ])
  await anotar(req, m ? `Atribuiu ${m.nome} ao caminhão ${c.placa}` : `Tirou o motorista do caminhão ${c.placa}`)
  res.json({ ok: true })
})

// ---------- Início ----------
transportadora.get('/transportadora/alertas', equipe, async (req, res) => {
  const limite = z.coerce.number().int().min(1).max(200).default(20).parse(req.query.limite)
  res.json(await alertasDa(orgDe(req), limite))
})

// Aviso por email para motoristas da própria transportadora (todos ou os escolhidos)
transportadora.post('/transportadora/avisos', equipe, async (req, res) => {
  const { motoristaIds, assunto, mensagem } = z
    .object({ motoristaIds: z.array(z.number().int().positive()).min(1).max(200), assunto: texto(120), mensagem: texto(2000) })
    .parse(req.body)
  const destinos = await prisma.usuario.findMany({ where: { id: { in: motoristaIds }, organizacaoId: orgDe(req), perfil: 'motorista' } })
  if (!destinos.length) throw erro(404, 'Nenhum motorista encontrado')
  const org = await prisma.organizacao.findUniqueOrThrow({ where: { id: orgDe(req) } })
  const falharam: string[] = []
  for (const m of destinos) {
    try {
      await enviarEmail(m.email, `${org.nome}: ${assunto}`, `Olá, ${m.nome}!

${mensagem}

Enviado por ${req.usuario!.nome} pela Rota Inteligente.`)
    } catch {
      falharam.push(m.nome)
    }
  }
  const enviados = destinos.length - falharam.length
  await anotar(req, `Mandou o aviso "${assunto}" para ${enviados} motorista${enviados === 1 ? '' : 's'}`)
  res.json({ enviados, falharam })
})

transportadora.get('/transportadora/comparacao', equipe, async (_req, res) => {
  res.json(await comparacaoSemSistema())
})

// ---------- Frota e atividades ----------
transportadora.get('/transportadora/frota', equipe, async (req, res) => {
  res.json(await prisma.veiculo.findMany({ where: { organizacaoId: orgDe(req) }, orderBy: { placa: 'asc' } }))
})

transportadora.post('/transportadora/frota', dona, async (req, res) => {
  const v = z
    .object({
      placa: z.string().trim().toUpperCase().regex(/^[A-Z]{3}-?\d[A-Z0-9]\d{2}$/, 'Placa inválida (ex.: ABC1D23)').transform((p) => p.replace('-', '')),
      tipo: texto(60),
      capacidadeToneladas: z.coerce.number().positive().max(100),
    })
    .parse(req.body)
  if (await prisma.veiculo.findUnique({ where: { placa: v.placa } })) throw erro(409, 'Esta placa já está cadastrada')
  const criado = await prisma.veiculo.create({ data: { ...v, organizacaoId: orgDe(req) } })
  await anotar(req, `Cadastrou o veículo ${v.placa}`)
  res.status(201).json(criado)
})

transportadora.delete('/transportadora/frota/:id', dona, async (req, res) => {
  const v = await prisma.veiculo.findFirst({ where: { id: idDe(req), organizacaoId: orgDe(req) } })
  if (!v) throw erro(404, 'Veículo não encontrado')
  await prisma.veiculo.delete({ where: { id: v.id } })
  await anotar(req, `Apagou o veículo ${v.placa}`)
  res.json({ ok: true })
})

transportadora.get('/transportadora/atividades', equipe, async (req, res) => {
  res.json(await prisma.atividade.findMany({ where: { organizacaoId: orgDe(req) }, orderBy: { id: 'desc' }, take: 50 }))
})

// ---------- Pedidos (o operador divide a carga em caminhões e motoristas) ----------
// cada caminhão leva `toneladas` por volta e faz `voltas` viagens (rodízio)
const resumoPedido = (p: { toneladas: number; cargas: { toneladas: number; voltas: number }[] }) => {
  const dividido = Math.round(p.cargas.reduce((t, c) => t + c.toneladas * c.voltas, 0) * 100) / 100
  return { dividido, falta: Math.max(0, p.toneladas - dividido), status: dividido <= 0 ? 'aberto' : dividido >= p.toneladas ? 'planejado' : 'em_planejamento' }
}
/** Cria o pedido a partir do código que o cliente acompanha (empresa num navio); null se o código não existe. */
async function pedidoDoCliente(codigo: string) {
  const part = await prisma.participacao.findUnique({ where: { codigo }, include: { empresa: true, navio: true } })
  if (!part) return null
  return prisma.pedido.create({
    data: {
      codigo,
      cliente: part.empresa.nome,
      tipoOperacao: part.navio.tipoOperacao,
      produto: part.navio.produto,
      // na exportação o que falta levar ao porto; na importação o que falta retirar
      toneladas: Math.max(1, part.toneladasNoNavio - part.toneladasJaNoArmazem),
      origem: part.empresa.cidade,
      navio: part.navio.nome,
      prazo: part.navio.previsaoAtracacao,
    },
  })
}
// o operador só vê os pedidos em que a transportadora o designou
const doOperador = (req: Request) => (ehOperador(req) ? { operadorId: req.usuario!.id } : {})
const pedidoDaOrg = async (req: Request) => {
  const p = await prisma.pedido.findFirst({
    where: { id: idDe(req), transportadoraId: orgDe(req), ...doOperador(req) },
    include: {
      cargas: {
        orderBy: [{ data: 'asc' }, { id: 'asc' }],
        include: { motorista: { select: { id: true, nome: true } }, agendamentos: { orderBy: { volta: 'asc' }, omit: { polyline: true } } },
      },
      operador: { select: { id: true, nome: true } },
      terminal: { select: { nome: true } },
    },
  })
  if (!p) throw erro(404, 'Pedido não encontrado')
  return p
}

transportadora.get('/transportadora/pedidos', equipe, async (req, res) => {
  const lista = await prisma.pedido.findMany({
    where: { transportadoraId: orgDe(req), ...doOperador(req) },
    orderBy: { criadoEm: 'desc' },
    include: { cargas: true, operador: { select: { id: true, nome: true } } },
  })
  res.json(lista.map(({ cargas, ...p }) => ({ ...p, caminhoes: cargas.length, viagens: cargas.reduce((s, c) => s + c.voltas, 0), ...resumoPedido({ ...p, cargas }) })))
})

// Abre o pedido do cliente pelo código; a partir daí ele fica com esta transportadora
transportadora.post('/transportadora/pedidos/abrir', equipe, async (req, res) => {
  const { codigo } = z.object({ codigo: z.string().trim().toUpperCase().min(3).max(30) }).parse(req.body)
  // O código é o do cliente (Participacao.codigo, PED-XXXXX): na primeira vez vira um pedido desta transportadora
  const p = (await prisma.pedido.findUnique({ where: { codigo } })) ?? (await pedidoDoCliente(codigo))
  if (!p) throw erro(404, 'Nenhum pedido com este código. Confira com o cliente.')
  if (p.status !== 'liberado') throw erro(409, 'Este pedido ainda não foi liberado pelo terminal')
  if (p.transportadoraId && p.transportadoraId !== orgDe(req)) throw erro(409, 'Este pedido já está com outra transportadora')
  if (ehOperador(req) && p.transportadoraId && p.operadorId !== req.usuario!.id) throw erro(403, 'Este pedido foi designado a outro operador')
  if (!p.transportadoraId) {
    // se quem abriu foi um operador, o pedido já fica com ele
    await prisma.pedido.update({ where: { id: p.id }, data: { transportadoraId: orgDe(req), ...(ehOperador(req) ? { operadorId: req.usuario!.id } : {}) } })
    await anotar(req, `Abriu o pedido ${p.codigo}`)
  }
  res.json({ id: p.id })
})

transportadora.get('/transportadora/pedidos/:id', equipe, async (req, res) => {
  const p = await pedidoDaOrg(req)
  // lugar de cada volta na fila do terminal (no dia da chegada)
  const cargas = await Promise.all(
    p.cargas.map(async (c) => ({ ...c, agendamentos: await Promise.all(c.agendamentos.map(async (a) => ({ ...a, fila: await filaDoTerminal(a) }))) })),
  )
  res.json({ ...p, cargas, terminal: p.terminal?.nome ?? null, ...resumoPedido(p) })
})

// A transportadora designa o operador que cuida do pedido
transportadora.patch('/transportadora/pedidos/:id/operador', dona, async (req, res) => {
  const p = await pedidoDaOrg(req)
  const { operadorId } = z.object({ operadorId: z.number().int().positive().nullable() }).parse(req.body)
  const o = operadorId ? await prisma.usuario.findFirst({ where: { id: operadorId, organizacaoId: orgDe(req), perfil: 'operador' } }) : null
  if (operadorId && !o) throw erro(404, 'Operador não encontrado')
  await prisma.pedido.update({ where: { id: p.id }, data: { operadorId: o?.id ?? null } })
  await anotar(req, o ? `Designou ${o.nome} para o pedido ${p.codigo}` : `Tirou o operador do pedido ${p.codigo}`)
  res.json({ ok: true })
})

/**
 * Rodízio: divide o que falta do pedido em `caminhoes` caminhões que fazem `voltas` viagens cada.
 * As toneladas por volta saem da conta (falta / viagens). As saídas ficam espaçadas para não chegarem
 * todos juntos: o caminhão i sai em inicio + i * (horasPorVolta / caminhoes). Placas e motoristas vêm depois.
 */
transportadora.post('/transportadora/pedidos/:id/rodizio', equipe, async (req, res) => {
  const p = await pedidoDaOrg(req)
  const r = z
    .object({
      caminhoes: z.coerce.number().int().min(1).max(300),
      voltas: z.coerce.number().int().min(1).max(50),
      inicio: z.iso.datetime({ local: true }),
      horasPorVolta: z.coerce.number().min(0.5).max(72),
    })
    .parse(req.body)
  const { falta } = resumoPedido(p)
  if (falta <= 0) throw erro(400, 'Este pedido já está todo dividido')
  const porVolta = Math.ceil((falta / (r.caminhoes * r.voltas)) * 100) / 100
  if (porVolta > 100) throw erro(400, `Ficariam ${porVolta.toLocaleString('pt-BR')} t por viagem: aumente os caminhões ou as voltas`)
  const inicio = new Date(r.inicio)
  const passoMs = (r.horasPorVolta * 3_600_000) / r.caminhoes
  await prisma.$transaction([
    prisma.pedido.update({ where: { id: p.id }, data: { horasPorVolta: r.horasPorVolta } }),
    prisma.carga.createMany({
      data: Array.from({ length: r.caminhoes }, (_, i) => ({ pedidoId: p.id, placa: '', toneladas: porVolta, voltas: r.voltas, data: new Date(inicio.getTime() + i * passoMs) })),
    }),
  ])
  await anotar(req, `Montou o rodízio do pedido ${p.codigo}: ${r.caminhoes} caminhões x ${r.voltas} voltas, ${porVolta} t por viagem`)
  res.status(201).json({ porVolta, viagens: r.caminhoes * r.voltas })
})

transportadora.post('/transportadora/pedidos/:id/cargas', equipe, async (req, res) => {
  const p = await pedidoDaOrg(req)
  const c = z
    .object({
      placa: z.string().trim().toUpperCase().regex(/^[A-Z]{3}-?\d[A-Z0-9]\d{2}$/, 'Placa inválida').transform((x) => x.replace('-', '')),
      motoristaId: z.number().int().positive().nullable(),
      toneladas: z.coerce.number().positive().max(100),
      voltas: z.coerce.number().int().min(1).max(50).default(1),
      data: z.union([z.iso.date(), z.iso.datetime({ local: true })]).optional().or(z.literal('').transform(() => undefined)),
    })
    .parse(req.body)
  const { falta } = resumoPedido(p)
  if (c.toneladas * c.voltas > falta + 0.001) throw erro(400, `Faltam só ${falta.toLocaleString('pt-BR')} t para dividir neste pedido`)
  if (c.motoristaId && !(await prisma.usuario.findFirst({ where: { id: c.motoristaId, organizacaoId: orgDe(req), perfil: 'motorista' } })))
    throw erro(404, 'Motorista não encontrado')
  const quando = c.data ? new Date(c.data.length === 10 ? c.data + 'T12:00:00' : c.data) : null
  const nova = await prisma.carga.create({ data: { pedidoId: p.id, placa: c.placa, motoristaId: c.motoristaId, toneladas: c.toneladas, voltas: c.voltas, data: quando } })
  const agenda = await agendar(nova.id)
  await anotar(req, `Dividiu ${c.toneladas} t do pedido ${p.codigo} no caminhão ${c.placa}`)
  res.status(201).json({ ok: true, ...agenda })
})

transportadora.delete('/transportadora/pedidos/:id/cargas/:cargaId', dona, async (req, res) => {
  const p = await pedidoDaOrg(req)
  const cargaId = z.coerce.number().int().positive().parse(req.params.cargaId)
  const r = await prisma.carga.deleteMany({ where: { id: cargaId, pedidoId: p.id } })
  if (!r.count) throw erro(404, 'Caminhão não encontrado neste pedido')
  await anotar(req, `Tirou um caminhão do pedido ${p.codigo}`)
  res.json({ ok: true })
})

// Trocar (ou tirar) o motorista de um caminhão do pedido
transportadora.patch('/transportadora/pedidos/:id/cargas/:cargaId', equipe, async (req, res) => {
  const p = await pedidoDaOrg(req)
  const cargaId = z.coerce.number().int().positive().parse(req.params.cargaId)
  const corpo = z
    .object({
      motoristaId: z.number().int().positive().nullable().optional(),
      placa: z.string().trim().toUpperCase().regex(/^[A-Z]{3}-?\d[A-Z0-9]\d{2}$/, 'Placa inválida').transform((x) => x.replace('-', '')).optional(),
    })
    .parse(req.body)
  const c = p.cargas.find((x) => x.id === cargaId)
  if (!c) throw erro(404, 'Caminhão não encontrado neste pedido')
  // o operador só preenche o que está vazio
  if (ehOperador(req) && corpo.motoristaId !== undefined && (c.motorista || !corpo.motoristaId)) throw erro(403, SO_ADICIONA)
  if (ehOperador(req) && corpo.placa !== undefined && c.placa) throw erro(403, SO_ADICIONA)
  const m = corpo.motoristaId ? await prisma.usuario.findFirst({ where: { id: corpo.motoristaId, organizacaoId: orgDe(req), perfil: 'motorista' } }) : null
  if (corpo.motoristaId && !m) throw erro(404, 'Motorista não encontrado')
  const placa = corpo.placa ?? c.placa
  await prisma.carga.update({ where: { id: c.id }, data: { ...(corpo.motoristaId !== undefined ? { motoristaId: m?.id ?? null } : {}), placa } })
  if (corpo.placa !== undefined) await anotar(req, `Pôs o caminhão ${placa} no pedido ${p.codigo}`)
  if (corpo.motoristaId !== undefined)
    await anotar(req, m ? `Pôs ${m.nome} no caminhão ${placa || 'sem placa'} do pedido ${p.codigo}` : `Tirou o motorista do caminhão ${placa} do pedido ${p.codigo}`)
  res.json({ ok: true, ...(await agendar(c.id)) })
})

// Caminhões dos pedidos (todas as cargas), para o painel do operador achar os que estão sem motorista
transportadora.get('/transportadora/cargas', equipe, async (req, res) => {
  const cargas = await prisma.carga.findMany({
    where: { pedido: { transportadoraId: orgDe(req) } },
    orderBy: [{ data: 'asc' }, { id: 'asc' }],
    include: { pedido: { select: { id: true, codigo: true, cliente: true, produto: true, origem: true, prazo: true } }, motorista: { select: { id: true, nome: true } } },
  })
  res.json(cargas)
})
