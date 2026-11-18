import { type NextFunction, type Request, type Response, Router } from 'express'
import { z } from 'zod'
import { emailDeAcesso, enviarEmail } from '../auth/email'
import { confereSenha, gerarSenha, hashSenha, novoToken } from '../auth/senha'
import { prisma } from '../db'
import { sujo } from '../eventos'
import { emitirEstado } from '../loop'
import { criarEntidadeAprovada } from '../services/entidades'
import { MODO_DEMO } from '../config'
import { CONTAS_TESTE } from '../contas-teste'

// Login, troca de senha e pedidos de cadastro (aprovados pelo porto). A transportadora fica em ./transportadora.ts
export const auth = Router()

export const erro = (status: number, msg: string) => Object.assign(new Error(msg), { status })
export const email = z.email().trim().toLowerCase()
export const texto = (max = 120) => z.string().trim().min(1).max(max)
export const idDe = (req: Request) => z.coerce.number().int().positive().parse(req.params.id)
const tokenDe = (req: Request) => req.get('authorization')?.replace(/^Bearer /, '')

// Campos específicos de cada tipo de entidade
const pedido = z.discriminatedUnion('tipo', [
  z.object({ tipo: z.literal('cliente'), dados: z.object({ tipoCliente: z.enum(['exportador', 'importador', 'cooperativa']), cidade: texto() }) }),
  z.object({ tipo: z.literal('transportadora'), dados: z.object({ rntrc: texto(20), cidade: texto() }) }),
  z.object({ tipo: z.literal('terminal'), dados: z.object({ endereco: texto(200), capacidadeDescargaPorHora: z.coerce.number().int().positive() }) }),
  z.object({
    tipo: z.literal('triagem'),
    dados: z.object({ endereco: texto(200), vagasPatio: z.coerce.number().int().positive(), raioKm: z.coerce.number().min(0.2).max(10).optional() }),
  }),
])
// Localização (ponto no mapa) é obrigatória: vira o ícone no mapa e a base do cálculo das rotas
const comuns = z.object({
  nome: texto(),
  documento: texto(20),
  email,
  telefone: z.string().trim().max(30).default(''),
  endereco: z.string().trim().max(200).default(''),
  lat: z.coerce.number({ error: 'Marque a localização no mapa' }).min(-90).max(90),
  lng: z.coerce.number({ error: 'Marque a localização no mapa' }).min(-180).max(180),
})

type Usuario = { id: number; nome: string; email: string; perfil: string; organizacaoId: number | null; foto?: string | null; dados?: string }
declare module 'express-serve-static-core' {
  interface Request {
    usuario?: Usuario
  }
}

/** Bloqueia a rota para quem não está logado ou não tem um dos perfis. */
export const exige =
  (...perfis: string[]) =>
  async (req: Request, _res: Response, next: NextFunction) => {
    const token = tokenDe(req)
    const sessao = token ? await prisma.sessao.findUnique({ where: { token }, include: { usuario: true } }) : null
    if (!sessao) throw erro(401, 'Faça login para continuar')
    if (perfis.length && !perfis.includes(sessao.usuario.perfil)) throw erro(403, 'Seu perfil não tem acesso a isto')
    req.usuario = sessao.usuario
    next()
  }

export async function emailLivre(e: string) {
  const [u, o] = await Promise.all([
    prisma.usuario.findUnique({ where: { email: e } }),
    prisma.organizacao.findFirst({ where: { email: e, status: 'pendente' } }),
  ])
  if (u || o) throw erro(409, 'Já existe um cadastro com este email')
}

type Tx = Parameters<Parameters<typeof prisma.$transaction>[0]>[0]

/** Cria o usuário com senha gerada e manda o email; se o email falhar, nada fica gravado. */
export async function criarUsuarioComEmail(
  dados: { email: string; nome: string; perfil: string; organizacaoId: number; dados?: string },
  antes?: (tx: Tx) => Promise<unknown>,
) {
  const senha = gerarSenha()
  return prisma.$transaction(
    async (tx) => {
      await antes?.(tx)
      const u = await tx.usuario.create({ data: { ...dados, senhaHash: hashSenha(senha) } })
      await enviarEmail(dados.email, 'Seu acesso à Rota Inteligente', emailDeAcesso(dados.nome, dados.email, senha))
      return { id: u.id, nome: u.nome, email: u.email, perfil: u.perfil }
    },
    { timeout: 30_000 },
  )
}

/** Gera senha nova, derruba as sessões antigas e manda o email; se o email falhar, a senha antiga continua. */
export async function reenviarAcesso(u: { id: number; nome: string; email: string }) {
  const senha = gerarSenha()
  await prisma.$transaction(
    async (tx) => {
      await tx.usuario.update({ where: { id: u.id }, data: { senhaHash: hashSenha(senha) } })
      await tx.sessao.deleteMany({ where: { usuarioId: u.id } })
      await enviarEmail(u.email, 'Seu novo acesso à Rota Inteligente', emailDeAcesso(u.nome, u.email, senha))
    },
    { timeout: 30_000 },
  )
}

/** Primeiro admin do porto, criado ao subir se ainda não houver nenhum. */
export async function garantirAdmin() {
  if (await prisma.usuario.findFirst({ where: { perfil: 'admin' } })) return
  const e = email.parse(process.env.ADMIN_EMAIL?.trim() || 'admin@porto.local')
  const senhaEnv = process.env.ADMIN_SENHA?.trim()
  const senha = senhaEnv || gerarSenha()
  await prisma.usuario.create({ data: { email: e, nome: 'Administrador do porto', perfil: 'admin', senhaHash: hashSenha(senha) } })
  console.log(`Admin do porto criado: ${e}${senhaEnv ? '' : ` / senha ${senha}`}`)
}

const publico = (u: Usuario & { organizacao?: { id: number; nome: string; tipo: string } | null }) => ({
  id: u.id,
  nome: u.nome,
  email: u.email,
  perfil: u.perfil,
  organizacao: u.organizacao ? { id: u.organizacao.id, nome: u.organizacao.nome, tipo: u.organizacao.tipo } : null,
  foto: u.foto ?? null,
  info: ((JSON.parse(u.dados || '{}') as { perfil?: Record<string, string> }).perfil ?? {}) as { telefone?: string; cargo?: string; cidade?: string; sobre?: string },
})

// Pedido de cadastro de uma entidade (fica pendente até o porto aprovar)
auth.post('/auth/cadastro', async (req, res) => {
  const c = comuns.parse(req.body)
  const p = pedido.parse(req.body)
  await emailLivre(c.email)
  const endereco = c.endereco || ('endereco' in p.dados ? p.dados.endereco : '')
  const o = await prisma.organizacao.create({ data: { ...c, endereco, tipo: p.tipo, dados: JSON.stringify(p.dados) } })
  res.status(201).json({ id: o.id, status: o.status })
})

auth.post('/auth/login', async (req, res) => {
  const { email: e, senha } = z.object({ email, senha: z.string().min(1).max(200) }).parse(req.body)
  const u = await prisma.usuario.findUnique({ where: { email: e }, include: { organizacao: true } })
  if (!u || !confereSenha(senha, u.senhaHash)) throw erro(401, 'Email ou senha incorretos')
  const token = novoToken()
  await prisma.sessao.create({ data: { token, usuarioId: u.id } })
  res.json({ token, usuario: publico(u) })
})

auth.get('/auth/eu', exige(), async (req, res) => {
  const u = await prisma.usuario.findUniqueOrThrow({ where: { id: req.usuario!.id }, include: { organizacao: true } })
  res.json(publico(u))
})

auth.post('/auth/sair', exige(), async (req, res) => {
  await prisma.sessao.deleteMany({ where: { token: tokenDe(req) } })
  res.json({ ok: true })
})

// Minha conta: trocar o nome e a senha (página de perfil)
auth.patch('/auth/eu', exige(), async (req, res) => {
  const opc = (max: number) => z.string().trim().max(max).optional()
  const b = z
    .object({
      nome: texto().optional(),
      telefone: opc(30),
      cargo: opc(80),
      cidade: opc(120),
      sobre: opc(500),
      // foto já reduzida no navegador (256 px); null tira a foto
      foto: z.string().max(400_000).regex(/^data:image\/(png|jpeg|webp);base64,/, 'Foto inválida').nullable().optional(),
    })
    .parse(req.body)
  const atual = await prisma.usuario.findUniqueOrThrow({ where: { id: req.usuario!.id } })
  const dados = JSON.parse(atual.dados || '{}') as { perfil?: Record<string, string> }
  const info = { ...dados.perfil }
  for (const k of ['telefone', 'cargo', 'cidade', 'sobre'] as const) if (b[k] !== undefined) info[k] = b[k]!
  const u = await prisma.usuario.update({
    where: { id: atual.id },
    data: { ...(b.nome ? { nome: b.nome } : {}), ...(b.foto !== undefined ? { foto: b.foto } : {}), dados: JSON.stringify({ ...dados, perfil: info }) },
    include: { organizacao: true },
  })
  res.json(publico(u))
})

/** Troca a senha: confere a atual e encerra as outras sessões (os outros aparelhos precisam entrar de novo). */
auth.post('/auth/senha', exige(), async (req, res) => {
  const { atual, nova } = z
    .object({ atual: z.string().min(1).max(200), nova: z.string().min(8, 'A senha nova precisa ter pelo menos 8 caracteres').max(200) })
    .parse(req.body)
  const u = await prisma.usuario.findUniqueOrThrow({ where: { id: req.usuario!.id } })
  if (!confereSenha(atual, u.senhaHash)) throw erro(400, 'A senha atual não confere')
  if (atual === nova) throw erro(400, 'A senha nova precisa ser diferente da atual')
  await prisma.$transaction([
    prisma.usuario.update({ where: { id: u.id }, data: { senhaHash: hashSenha(nova) } }),
    prisma.sessao.deleteMany({ where: { usuarioId: u.id, token: { not: tokenDe(req) } } }),
  ])
  res.json({ ok: true })
})

// Esqueci a senha: gera outra, troca e manda por email. A resposta é sempre a mesma, para não revelar quem tem conta.
const ultimoPedido = new Map<string, number>() // shortcut: em memória e por processo; vira tabela se rodar mais de uma instância
auth.post('/auth/esqueci', async (req, res) => {
  const { email: e } = z.object({ email }).parse(req.body)
  const agora = Date.now()
  if (agora - (ultimoPedido.get(e) ?? 0) > 2 * 60_000) {
    ultimoPedido.set(e, agora) // no máximo um email a cada 2 minutos por endereço
    const u = await prisma.usuario.findUnique({ where: { email: e } })
    if (u) await reenviarAcesso(u).catch((err) => console.warn(`[esqueci] ${(err as Error).message}`))
  }
  res.json({ ok: true })
})

// Porto: aprova ou recusa os pedidos
auth.get('/admin/cadastros', exige('admin'), async (req, res) => {
  const status = z.enum(['pendente', 'aprovado', 'recusado']).default('pendente').parse(req.query.status)
  const lista = await prisma.organizacao.findMany({ where: { status }, orderBy: { criadoEm: 'asc' } })
  res.json(lista.map((o) => ({ ...o, dados: JSON.parse(o.dados) })))
})

auth.post('/admin/cadastros/:id/aprovar', exige('admin'), async (req, res) => {
  const o = await prisma.organizacao.findUnique({ where: { id: idDe(req) } })
  if (!o) throw erro(404, 'Cadastro não encontrado')
  if (o.status !== 'pendente') throw erro(409, `Este cadastro já está ${o.status}`)
  if (await prisma.usuario.findUnique({ where: { email: o.email } })) throw erro(409, 'Já existe um usuário com este email')
  const usuario = await criarUsuarioComEmail({ email: o.email, nome: o.nome, perfil: o.tipo, organizacaoId: o.id }, async (tx) => {
    // updateMany com status no filtro: dois cliques ao mesmo tempo não aprovam duas vezes
    const r = await tx.organizacao.updateMany({ where: { id: o.id, status: 'pendente' }, data: { status: 'aprovado' } })
    if (!r.count) throw erro(409, 'Este cadastro já foi tratado')
    await criarEntidadeAprovada(tx, o) // entra na operação com a localização do cadastro
  })
  sujo.rotas = true // os mapas recarregam e mostram o ícone novo
  await emitirEstado()
  res.json({ ok: true, usuario })
})

auth.post('/admin/cadastros/:id/recusar', exige('admin'), async (req, res) => {
  const { motivo } = z.object({ motivo: z.string().trim().max(300).optional() }).parse(req.body ?? {})
  const r = await prisma.organizacao.updateMany({ where: { id: idDe(req), status: 'pendente' }, data: { status: 'recusado', motivo } })
  if (!r.count) throw erro(404, 'Cadastro pendente não encontrado')
  res.json({ ok: true })
})


// Versão de teste (MODO_DEMO=1): entra em qualquer perfil sem senha, para a apresentação trocar de tela rápido
const PERFIS_DEMO = ['admin', 'terminal', 'triagem', 'transportadora', 'operador', 'motorista', 'cliente'] as const
auth.get('/demo', (_req, res) => {
  res.json({ ativo: MODO_DEMO, perfis: MODO_DEMO ? PERFIS_DEMO : [] })
})

auth.post('/demo/entrar', async (req, res) => {
  if (!MODO_DEMO) throw erro(404, 'Modo demonstração desligado')
  const { perfil } = z.object({ perfil: z.enum(PERFIS_DEMO) }).parse(req.body)
  const conta = CONTAS_TESTE.find((c) => c.perfil === perfil)
  const u = await prisma.usuario.findFirst({ where: conta ? { email: conta.email } : { perfil: 'admin' }, orderBy: { id: 'asc' }, include: { organizacao: true } })
  if (!u) throw erro(404, `Conta de teste de ${perfil} não existe`)
  const token = novoToken()
  await prisma.sessao.create({ data: { token, usuarioId: u.id } })
  res.json({ token, usuario: publico(u) })
})
