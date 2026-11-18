import { type Request, Router } from 'express'
import { z } from 'zod'
import { membro } from '../auth/documentos'
import { enviarEmail } from '../auth/email'
import { randomBytes } from 'node:crypto'
import { prisma } from '../db'
import { relogio } from '../relogio'
import { alertasDa, comparacaoSemSistema, pontual, rotaDa, situacaoDoMotorista, transportadoraDaOrg, viagensDa } from '../services/transportadoras'
import { criarUsuarioComEmail, email, emailLivre, erro, exige, idDe, reenviarAcesso, texto } from './auth'

// Área da transportadora. Permissões: a transportadora faz tudo; o operador vê tudo e atribui
// motoristas às viagens, mas não cadastra, não apaga e não muda perfil nem frota.
export const transportadora = Router()

const equipe = exige('transportadora', 'operador')
const dona = exige('transportadora')
const orgDe = (req: Request) => req.usuario!.organizacaoId!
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

transportadora.post('/transportadora/equipe', dona, async (req, res) => {
  const { perfil, nome, email: e, ...resto } = membro.parse(req.body)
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
transportadora.post('/transportadora/equipe/importar', dona, async (req, res) => {
  const { perfil, linhas } = z
    .object({ perfil: z.enum(['motorista', 'operador']), linhas: z.array(z.record(z.string(), z.unknown())).min(1).max(200) })
    .parse(req.body)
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

// Código de convite: motoristas e operadores pedem entrada na equipe pelo site com ele
const novoCodigo = () => randomBytes(4).toString('hex').toUpperCase().slice(0, 6)
transportadora.get('/transportadora/convite', dona, async (req, res) => {
  let o = await prisma.organizacao.findUniqueOrThrow({ where: { id: orgDe(req) } })
  if (!o.codigoConvite) o = await prisma.organizacao.update({ where: { id: o.id }, data: { codigoConvite: novoCodigo() } })
  res.json({ codigo: o.codigoConvite })
})
transportadora.post('/transportadora/convite/novo', dona, async (req, res) => {
  const o = await prisma.organizacao.update({ where: { id: orgDe(req) }, data: { codigoConvite: novoCodigo() } })
  await anotar(req, 'Gerou um novo código de convite')
  res.json({ codigo: o.codigoConvite })
})

transportadora.get('/transportadora/pedidos-equipe', dona, async (req, res) => {
  const lista = await prisma.pedidoEquipe.findMany({ where: { organizacaoId: orgDe(req), status: 'pendente' }, orderBy: { criadoEm: 'asc' } })
  res.json(lista.map((p) => ({ ...p, dados: JSON.parse(p.dados) })))
})
transportadora.post('/transportadora/pedidos-equipe/:id/aprovar', dona, async (req, res) => {
  const p = await prisma.pedidoEquipe.findFirst({ where: { id: idDe(req), organizacaoId: orgDe(req), status: 'pendente' } })
  if (!p) throw erro(404, 'Pedido de entrada não encontrado')
  if (await prisma.usuario.findUnique({ where: { email: p.email } })) throw erro(409, 'Já existe um usuário com este email')
  const usuario = await criarUsuarioComEmail({ email: p.email, nome: p.nome, perfil: p.perfil, organizacaoId: orgDe(req), dados: p.dados }, async (tx) => {
    const r = await tx.pedidoEquipe.updateMany({ where: { id: p.id, status: 'pendente' }, data: { status: 'aprovado' } })
    if (!r.count) throw erro(409, 'Este pedido já foi tratado')
  })
  await anotar(req, `Aprovou a entrada do ${p.perfil} ${p.nome}`)
  res.json({ ok: true, usuario })
})
transportadora.post('/transportadora/pedidos-equipe/:id/recusar', dona, async (req, res) => {
  const r = await prisma.pedidoEquipe.updateMany({ where: { id: idDe(req), organizacaoId: orgDe(req), status: 'pendente' }, data: { status: 'recusado' } })
  if (!r.count) throw erro(404, 'Pedido de entrada não encontrado')
  await anotar(req, 'Recusou um pedido de entrada na equipe')
  res.json({ ok: true })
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

// ---------- Perfil, frota e atividades ----------
transportadora.get('/transportadora/perfil', equipe, async (req, res) => {
  const o = await prisma.organizacao.findUniqueOrThrow({ where: { id: orgDe(req) } })
  res.json({ nome: o.nome, documento: o.documento, email: o.email, telefone: o.telefone, dados: JSON.parse(o.dados), criadoEm: o.criadoEm })
})

transportadora.patch('/transportadora/perfil', dona, async (req, res) => {
  const p = z.object({ email, telefone: z.string().trim().max(30), cidade: texto() }).parse(req.body)
  const o = await prisma.organizacao.findUniqueOrThrow({ where: { id: orgDe(req) } })
  await prisma.organizacao.update({
    where: { id: o.id },
    data: { email: p.email, telefone: p.telefone, dados: JSON.stringify({ ...JSON.parse(o.dados), cidade: p.cidade }) },
  })
  await anotar(req, 'Atualizou os dados de contato')
  res.json({ ok: true })
})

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
const resumoPedido = (p: { toneladas: number; cargas: { toneladas: number }[] }) => {
  const dividido = p.cargas.reduce((t, c) => t + c.toneladas, 0)
  return { dividido, falta: Math.max(0, p.toneladas - dividido), status: dividido <= 0 ? 'aberto' : dividido >= p.toneladas ? 'planejado' : 'em_planejamento' }
}
const pedidoDaOrg = async (req: Request) => {
  const p = await prisma.pedido.findFirst({
    where: { id: idDe(req), transportadoraId: orgDe(req) },
    include: { cargas: { orderBy: { id: 'asc' }, include: { motorista: { select: { id: true, nome: true } } } } },
  })
  if (!p) throw erro(404, 'Pedido não encontrado')
  return p
}

transportadora.get('/transportadora/pedidos', equipe, async (req, res) => {
  const lista = await prisma.pedido.findMany({ where: { transportadoraId: orgDe(req) }, orderBy: { criadoEm: 'desc' }, include: { cargas: true } })
  res.json(lista.map(({ cargas, ...p }) => ({ ...p, caminhoes: cargas.length, ...resumoPedido({ ...p, cargas }) })))
})

// Abre o pedido do cliente pelo código; a partir daí ele fica com esta transportadora
transportadora.post('/transportadora/pedidos/abrir', equipe, async (req, res) => {
  const { codigo } = z.object({ codigo: z.string().trim().toUpperCase().min(3).max(30) }).parse(req.body)
  const p = await prisma.pedido.findUnique({ where: { codigo } })
  if (!p) throw erro(404, 'Nenhum pedido com este código. Confira com o cliente.')
  if (p.transportadoraId && p.transportadoraId !== orgDe(req)) throw erro(409, 'Este pedido já está com outra transportadora')
  if (!p.transportadoraId) {
    await prisma.pedido.update({ where: { id: p.id }, data: { transportadoraId: orgDe(req) } })
    await anotar(req, `Abriu o pedido ${p.codigo}`)
  }
  res.json({ id: p.id })
})

transportadora.get('/transportadora/pedidos/:id', equipe, async (req, res) => {
  const p = await pedidoDaOrg(req)
  res.json({ ...p, ...resumoPedido(p) })
})

transportadora.post('/transportadora/pedidos/:id/cargas', equipe, async (req, res) => {
  const p = await pedidoDaOrg(req)
  const c = z
    .object({
      placa: z.string().trim().toUpperCase().regex(/^[A-Z]{3}-?\d[A-Z0-9]\d{2}$/, 'Placa inválida').transform((x) => x.replace('-', '')),
      motoristaId: z.number().int().positive().nullable(),
      toneladas: z.coerce.number().positive().max(100),
      data: z.iso.date().optional().or(z.literal('').transform(() => undefined)),
    })
    .parse(req.body)
  const { falta } = resumoPedido(p)
  if (c.toneladas > falta + 0.001) throw erro(400, `Faltam só ${falta.toLocaleString('pt-BR')} t para dividir neste pedido`)
  if (c.motoristaId && !(await prisma.usuario.findFirst({ where: { id: c.motoristaId, organizacaoId: orgDe(req), perfil: 'motorista' } })))
    throw erro(404, 'Motorista não encontrado')
  await prisma.carga.create({ data: { pedidoId: p.id, placa: c.placa, motoristaId: c.motoristaId, toneladas: c.toneladas, data: c.data ? new Date(c.data + 'T12:00:00') : null } })
  await anotar(req, `Dividiu ${c.toneladas} t do pedido ${p.codigo} no caminhão ${c.placa}`)
  res.status(201).json({ ok: true })
})

transportadora.delete('/transportadora/pedidos/:id/cargas/:cargaId', equipe, async (req, res) => {
  const p = await pedidoDaOrg(req)
  const cargaId = z.coerce.number().int().positive().parse(req.params.cargaId)
  const r = await prisma.carga.deleteMany({ where: { id: cargaId, pedidoId: p.id } })
  if (!r.count) throw erro(404, 'Caminhão não encontrado neste pedido')
  await anotar(req, `Tirou um caminhão do pedido ${p.codigo}`)
  res.json({ ok: true })
})
