// Contas de teste para a demonstração: transportadora, operador e motorista da Transportes Babitonga (do seed).
// Só existem com TESTE_SENHA no .env (como o ADMIN_SENHA): um servidor de verdade sem essa variável não ganha logins conhecidos.
import { hashSenha } from './auth/senha'
import { TRANSPORTADORAS_SEED } from './dados-seed'
import { prisma } from './db'

const SEED = TRANSPORTADORAS_SEED[0] // Transportes Babitonga
export const CONTAS_TESTE = [
  { email: 'transportadora@teste.local', nome: 'Transportes Babitonga (teste)', perfil: 'transportadora', dados: {} },
  { email: 'operador@teste.local', nome: 'Olívia Operadora (teste)', perfil: 'operador', dados: {} },
  { email: 'motorista@teste.local', nome: 'Mário Motorista (teste)', perfil: 'motorista', dados: { cnh: '00000000000', telefone: '(47) 90000-0000' } },
] as const

/** Cria (uma vez) a organização e os logins de teste e liga a Transportes Babitonga do seed a ela. */
export async function garantirContasDeTeste() {
  const senha = process.env.TESTE_SENHA?.trim()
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
    await prisma.usuario.create({ data: { email: c.email, nome: c.nome, perfil: c.perfil, organizacaoId: org.id, dados: JSON.stringify(c.dados), senhaHash: hashSenha(senha) } })
  }
  await ligarMotoristaDeTeste()
  console.log(`Contas de teste: ${CONTAS_TESTE.map((c) => c.email).join(', ')} (senha em TESTE_SENHA)`)
}

/**
 * O motorista de teste dirige um caminhão da Transportes Babitonga com viagem marcada (o que sai primeiro), para a
 * página dele mostrar a hora de saída e o QR da guarita. Os caminhões são recriados a cada dia: roda depois do seed.
 */
export async function ligarMotoristaDeTeste() {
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
