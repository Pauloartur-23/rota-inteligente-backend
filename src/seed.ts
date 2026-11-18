import { PATIO } from './config'
import { CAMINHOES_POR_EMPRESA, EMPRESAS_SEED, NAVIOS_SEED, TERMINAL_SEED } from './dados-seed'
import { prisma } from './db'
import { relogio } from './relogio'
import { gerarCotasDoTerminal } from './services/plano'
import { vaga } from './sim/motor'
import { addMin, hojeAs } from './util'

// Gerador fixo: o seed gera sempre as mesmas placas e nomes (a demonstração se repete igual).
function sorteio(semente: number) {
  return () => {
    semente = (semente * 1664525 + 1013904223) % 4294967296
    return semente / 4294967296
  }
}

const NOMES = ['João', 'Carlos', 'Marcos', 'Paulo', 'Luiz', 'Antônio', 'José', 'Rafael', 'Diego', 'André', 'Fernando', 'Ricardo', 'Rodrigo', 'Sérgio', 'Márcio', 'Juliana', 'Patrícia', 'Cláudia', 'Adriana', 'Luciana']
const SOBRENOMES = ['Silva', 'Souza', 'Oliveira', 'Santos', 'Pereira', 'Lima', 'Ferreira', 'Costa', 'Rodrigues', 'Almeida', 'Carvalho', 'Gomes', 'Ribeiro', 'Martins', 'Schmitt', 'Krüger', 'Becker', 'Rocha', 'Moraes', 'Vieira']
const LETRAS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'

/** Apaga tudo e recria os dados do prompt; o relógio volta para 08:00 e as cotas do dia já saem geradas. */
export async function seed() {
  await prisma.$transaction([
    prisma.cota.deleteMany(),
    prisma.rota.deleteMany(),
    prisma.evento.deleteMany(),
    prisma.caminhao.deleteMany(),
    prisma.triagem.deleteMany(),
    prisma.participacao.deleteMany(),
    prisma.navio.deleteMany(),
    prisma.empresa.deleteMany(),
    prisma.terminal.deleteMany(),
  ])
  relogio.reset()

  const terminal = await prisma.terminal.create({ data: TERMINAL_SEED })
  // shortcut: uma triagem só (o pátio do Rocio Grande, destino das rotas); a tela e o motor já aceitam várias
  const triagem = await prisma.triagem.create({ data: { nome: PATIO.nome, lat: PATIO.lat, lng: PATIO.lng } })
  const empresas = new Map<string, { id: number; lat: number; lng: number; cidade: string }>()
  for (const e of EMPRESAS_SEED) {
    const r = await prisma.empresa.create({ data: { nome: e.nome, tipo: e.tipo, cidade: e.cidade.nome, lat: e.cidade.lat, lng: e.cidade.lng } })
    empresas.set(e.nome, r)
  }
  for (const n of NAVIOS_SEED) {
    await prisma.navio.create({
      data: {
        nome: n.nome,
        terminalId: terminal.id,
        tipoOperacao: n.tipoOperacao,
        produto: n.produto,
        toneladasTotais: n.toneladasTotais,
        previsaoAtracacao: addMin(hojeAs(6), n.atracaEmDias * 1440),
        status: n.status,
        participacoes: {
          create: n.participacoes.map(([empresa, noNavio, jaFeitas]) => ({ empresaId: empresas.get(empresa)!.id, toneladasNoNavio: noNavio, toneladasJaNoArmazem: jaFeitas })),
        },
      },
    })
  }

  const rnd = sorteio(280)
  const pega = <T>(xs: readonly T[] | string) => xs[Math.floor(rnd() * xs.length)]
  const placas = new Set<string>()
  const placa = () => {
    let p = ''
    while (!p || placas.has(p)) p = `${pega(LETRAS)}${pega(LETRAS)}${pega(LETRAS)}${Math.floor(rnd() * 10)}${pega(LETRAS)}${Math.floor(rnd() * 90 + 10)}`
    placas.add(p)
    return p
  }
  await prisma.caminhao.createMany({
    data: EMPRESAS_SEED.flatMap((e) => {
      const emp = empresas.get(e.nome)!
      return Array.from({ length: CAMINHOES_POR_EMPRESA }, (_, i) => {
        const [posLat, posLng] = vaga(emp, i, 6, 45, 60) // espera no pátio da própria empresa
        return {
          placa: placa(),
          motorista: `${pega(NOMES)} ${pega(SOBRENOMES)}`,
          empresaId: emp.id,
          terminalId: terminal.id,
          triagemId: triagem.id,
          origemNome: emp.cidade,
          origemLat: emp.lat,
          origemLng: emp.lng,
          ordemFila: i + 1,
          posLat,
          posLng,
          statusDesde: relogio.agora(),
        }
      })
    }),
  })

  await gerarCotasDoTerminal(terminal.id)
  return {
    terminais: 1,
    empresas: empresas.size,
    caminhoes: await prisma.caminhao.count(),
    cotas: await prisma.cota.count(),
    liberados: await prisma.caminhao.count({ where: { status: 'liberado' } }),
  }
}

/**
 * Ao subir o servidor o relógio volta para 08:00. Se o banco estiver no meio de outro dia simulado
 * (caminhões já saíram ou cotas de outra data), recomeça o dia para estado e relógio baterem.
 */
export async function prepararAoIniciar() {
  const hoje = relogio.agora().toDateString()
  const [terminais, triagens, emAndamento, cota, semSaida] = await Promise.all([
    prisma.terminal.count(),
    prisma.triagem.count(),
    prisma.caminhao.count({ where: { status: { notIn: ['na_fila_empresa', 'liberado'] } } }),
    prisma.cota.findFirst({ orderBy: { id: 'asc' } }),
    // plano incompleto: o servidor parou no meio de um seed (cotas criadas, horários ainda não calculados)
    prisma.cota.count({ where: { caminhaoId: { not: null }, horaSaidaSugerida: null } }),
  ])
  if (terminais && triagens && !emAndamento && !semSaida && cota?.janelaInicio.toDateString() === hoje) return false
  await seed()
  return true
}
