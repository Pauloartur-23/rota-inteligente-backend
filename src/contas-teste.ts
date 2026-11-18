// Contas de teste para a demonstração: uma por perfil. Transportadora, operador e motorista são da Transportes Babitonga
// (do seed); terminal e triagem ficam ligados ao terminal e à triagem do seed; o cliente tem organização própria.
// Só existem com TESTE_SENHA ou MODO_DEMO no .env: um servidor de verdade sem essas variáveis não ganha logins conhecidos.
import { MODO_DEMO } from './config'
import { gerarSenha, hashSenha } from './auth/senha'
import { TRANSPORTADORAS_SEED } from './dados-seed'
import { prisma } from './db'

const SEED = TRANSPORTADORAS_SEED[0] // Transportes Babitonga
type Conta = { email: string; nome: string; perfil: string; dados: Record<string, string>; org?: 'terminal' | 'triagem' | 'cliente' }
export const CONTAS_TESTE: readonly Conta[] = [
  { email: 'transportadora@teste.local', nome: 'Transportes Babitonga (teste)', perfil: 'transportadora', dados: {} },
  { email: 'operador@teste.local', nome: 'Olívia Operadora (teste)', perfil: 'operador', dados: {} },
  { email: 'motorista@teste.local', nome: 'Mário Motorista (teste)', perfil: 'motorista', dados: { cnh: '00000000000', telefone: '(47) 90000-0000' } },
  { email: 'terminal@teste.local', nome: 'Terminal Graneleiro SFS (teste)', perfil: 'terminal', dados: {}, org: 'terminal' },
  { email: 'triagem@teste.local', nome: 'Pátio Rocio Grande (teste)', perfil: 'triagem', dados: {}, org: 'triagem' },
  { email: 'cliente@teste.local', nome: 'Cooperativa Exemplo (teste)', perfil: 'cliente', dados: {}, org: 'cliente' },
]

/** Organização própria das contas de terminal, triagem e cliente (achada pelo email da conta). */
async function orgPropria(c: Conta) {
  const achada = await prisma.organizacao.findFirst({ where: { email: c.email, tipo: c.org } })
  return achada ?? prisma.organizacao.create({ data: { tipo: c.org!, nome: c.nome, documento: '00.000.000/0000-00', email: c.email, status: 'aprovado', dados: '{}' } })
}

/** Cria (uma vez) as organizações e os logins de teste e liga a Transportes Babitonga do seed a eles. */
export async function garantirContasDeTeste() {
  // no modo demonstração ninguém digita a senha (entra pelo botão do perfil): sem TESTE_SENHA, uma aleatória
  const senha = process.env.TESTE_SENHA?.trim() || (MODO_DEMO ? gerarSenha() : '')
  if (!senha) return
  const transp = await prisma.transportadora.findUnique({ where: { cnpj: SEED.cnpj } })
  if (!transp) return // banco sem as transportadoras do seed
  let org = transp.organizacaoId ? await prisma.organizacao.findUnique({ where: { id: transp.organizacaoId } }) : null
  if (!org) {
    org = await prisma.organizacao.create({
      data: { tipo: 'transportadora', nome: SEED.nome, documento: SEED.cnpj, email: CONTAS_TESTE[0].email, status: 'aprovado', lat: SEED.lat, lng: SEED.lng },
    })
    await prisma.transportadora.update({ where: { id: transp.id }, data: { organizacaoId: org.id } })
  }
  for (const c of CONTAS_TESTE) {
    if (await prisma.usuario.findUnique({ where: { email: c.email } })) continue // já existe: não troca a senha de quem mudou
    const organizacaoId = c.org ? (await orgPropria(c)).id : org.id
    await prisma.usuario.create({ data: { email: c.email, nome: c.nome, perfil: c.perfil, organizacaoId, dados: JSON.stringify(c.dados), senhaHash: hashSenha(senha) } })
  }
  await ligarContasDeTeste()
  console.log(`Contas de teste: ${CONTAS_TESTE.map((c) => c.email).join(', ')}${MODO_DEMO ? ' (modo demonstração ligado)' : ''}`)
}

const orgsDe = async (tipo: 'terminal' | 'triagem') =>
  (await prisma.organizacao.findMany({ where: { tipo, email: { in: CONTAS_TESTE.map((c) => c.email) } }, select: { id: true } })).map((o) => o.id)

/** Antes do seed: solta o terminal e a triagem do seed das contas de teste, para o seed apagá-los e recriá-los. */
export async function soltarContasDeTeste() {
  await prisma.terminal.updateMany({ where: { organizacaoId: { in: await orgsDe('terminal') } }, data: { organizacaoId: null } })
  await prisma.triagem.updateMany({ where: { organizacaoId: { in: await orgsDe('triagem') } }, data: { organizacaoId: null } })
}

/**
 * Depois do seed (os caminhões, o terminal e a triagem são recriados a cada dia): o motorista de teste dirige um caminhão
 * da Transportes Babitonga com viagem marcada, e as contas de terminal e triagem voltam a ser donas dos do seed.
 */
export async function ligarContasDeTeste() {
  const [orgTerminal] = await orgsDe('terminal')
  const [orgTriagem] = await orgsDe('triagem')
  if (orgTerminal && !(await prisma.terminal.findUnique({ where: { organizacaoId: orgTerminal } }))) {
    const t = await prisma.terminal.findFirst({ where: { organizacaoId: null }, orderBy: { id: 'asc' } })
    if (t) await prisma.terminal.update({ where: { id: t.id }, data: { organizacaoId: orgTerminal } })
  }
  if (orgTriagem && !(await prisma.triagem.findUnique({ where: { organizacaoId: orgTriagem } }))) {
    const t = await prisma.triagem.findFirst({ where: { organizacaoId: null }, orderBy: { id: 'asc' } })
    if (t) await prisma.triagem.update({ where: { id: t.id }, data: { organizacaoId: orgTriagem } })
  }
  const m = await prisma.usuario.findUnique({ where: { email: CONTAS_TESTE[2].email } })
  const transp = await prisma.transportadora.findUnique({ where: { cnpj: SEED.cnpj } })
  if (!m || !transp) return
  if (await prisma.caminhao.findFirst({ where: { motoristaId: m.id, transportadoraId: transp.id } })) return // já tem caminhão hoje
  const c = await prisma.caminhao.findFirst({
    where: { transportadoraId: transp.id, motoristaId: null, status: 'liberado', cotas: { some: { status: 'atribuida' } } },
    orderBy: { id: 'asc' },
  })
  if (c) await prisma.caminhao.update({ where: { id: c.id }, data: { motoristaId: m.id } })
}
