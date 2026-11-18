import { type Request, Router } from 'express'
import { z } from 'zod'
import { enviarEmail } from '../auth/email'
import { prisma } from '../db'
import { relogio } from '../relogio'
import { alertasDa, comparacaoSemSistema, pontual, rotaDa, situacaoDoMotorista, viagensDa } from '../services/transportadoras'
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
const membro = z.discriminatedUnion('perfil', [
  z.object({ perfil: z.literal('operador'), nome: texto(), email }),
  z.object({
    perfil: z.literal('motorista'),
    nome: texto(),
    email,
    cnh: texto(20),
    cnhValidade: z.iso.date().optional().or(z.literal('').transform(() => undefined)),
    telefone: z.string().trim().max(30).default(''),
  }),
])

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
  const c = await prisma.caminhao.findFirst({ where: { id: idDe(req), transportadoraId: orgDe(req) } })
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
