import { CAMINHOES_POR_EMPRESA, EMPRESAS_SEED, NAVIOS_SEED, TERMINAL_SEED, TRANSPORTADORAS_SEED, TRIAGEM_SEED } from './dados-seed'
import { ligarContasDeTeste, soltarContasDeTeste } from './contas-teste'
import { prisma } from './db'
import { relogio } from './relogio'
import { gerarCotasDoTerminal } from './services/plano'
import { vaga } from './sim/motor'
import { addMin, codigoDoPedido, hojeAs } from './util'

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
  // Cadastro do porto e do terminal sobrevive ao recomeço do dia: transportadoras, cota diária e divisão ficam.
  // Entidades aprovadas pelo porto (organizacaoId) também ficam; só as do seed são recriadas.
  const seu = { organizacaoId: null }
  await soltarContasDeTeste() // o terminal e a triagem do seed, ligados às contas de teste, também são recriados
  const antigo = await prisma.terminal.findFirst({ where: seu, orderBy: { id: 'asc' }, include: { cotasTransportadoras: true } })
  await prisma.$transaction([
    prisma.cota.deleteMany(),
    prisma.rota.deleteMany(),
    prisma.evento.deleteMany(),
    prisma.caminhao.deleteMany(),
    prisma.participacao.deleteMany(),
    prisma.navio.deleteMany(),
    prisma.empresa.deleteMany({ where: seu }),
    prisma.terminal.deleteMany({ where: seu }),
    prisma.triagem.deleteMany({ where: seu }),
  ])
  relogio.reset()

  const triagem = await prisma.triagem.create({ data: TRIAGEM_SEED })
  const terminal = await prisma.terminal.create({ data: { ...TERMINAL_SEED, triagemId: triagem.id, cotaDiaria: antigo?.cotaDiaria } })
  // terminais aprovados que usavam a triagem do seed (apagada acima, SetNull) voltam a usar a nova
  await prisma.terminal.updateMany({ where: { triagemId: null }, data: { triagemId: triagem.id } })
  await ligarContasDeTeste() // já: as telas do terminal e da triagem de teste não ficam sem dono enquanto o dia é montado
  if (!(await prisma.transportadora.count())) {
    for (const { cota, ...t } of TRANSPORTADORAS_SEED) {
      const r = await prisma.transportadora.create({ data: { ...t, email: `contato@${t.nome.toLowerCase().normalize('NFD').replace(/[^a-z]/g, '')}.com.br` } })
      await prisma.cotaTransportadora.create({ data: { terminalId: terminal.id, transportadoraId: r.id, quantidade: cota } })
    }
  } else if (antigo) {
    // o terminal antigo foi apagado (cascade): a divisão volta no terminal novo
    await prisma.cotaTransportadora.createMany({
      data: antigo.cotasTransportadoras.map((d) => ({ terminalId: terminal.id, transportadoraId: d.transportadoraId, quantidade: d.quantidade })),
    })
  }
  // bancos de antes da localização: as transportadoras do seed ganham o ponto da garagem
  for (const t of TRANSPORTADORAS_SEED) await prisma.transportadora.updateMany({ where: { cnpj: t.cnpj, lat: null }, data: { lat: t.lat, lng: t.lng } })
  const garagens = await prisma.transportadora.findMany({ orderBy: { id: 'asc' }, select: { id: true, cidade: true, lat: true, lng: true } })
  const transportadoras = garagens.map((t) => t.id)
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
          create: n.participacoes.map(([empresa, noNavio, jaFeitas]) => ({
            empresaId: empresas.get(empresa)!.id,
            toneladasNoNavio: noNavio,
            toneladasJaNoArmazem: jaFeitas,
            codigo: codigoDoPedido(n.nome, empresa),
          })),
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
      const n = 'caminhoes' in e ? e.caminhoes : CAMINHOES_POR_EMPRESA
      return Array.from({ length: n }, (_, i) => {
        // O caminhão sai da garagem da transportadora dele (e volta para ela); sem garagem marcada, sai da empresa
        const tr = garagens.length ? garagens[i % garagens.length] : null
        const base = tr?.lat != null && tr.lng != null ? { nome: tr.cidade || emp.cidade, lat: tr.lat, lng: tr.lng } : { nome: emp.cidade, lat: emp.lat, lng: emp.lng }
        const [posLat, posLng] = vaga(base, i, 6, 45, 60)
        return {
          placa: placa(),
          motorista: `${pega(NOMES)} ${pega(SOBRENOMES)}`,
          empresaId: emp.id,
          terminalId: terminal.id,
          transportadoraId: tr?.id ?? null,
          carrossel: 'carrossel' in e && e.carrossel,
          origemNome: base.nome,
          origemLat: base.lat,
          origemLng: base.lng,
          ordemFila: i + 1,
          posLat,
          posLng,
          statusDesde: relogio.agora(),
        }
      })
    }),
  })

  await gerarCotasDoTerminal(terminal.id)
  await ligarContasDeTeste() // caminhões, terminal e triagem recriados: as contas de teste voltam a ser donas deles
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
  const [terminais, emAndamento, cota, semSaida] = await Promise.all([
    prisma.terminal.count(),
    prisma.caminhao.count({ where: { status: { notIn: ['na_fila_empresa', 'liberado'] } } }),
    prisma.cota.findFirst({ orderBy: { id: 'asc' } }),
    // plano incompleto: o servidor parou no meio de um seed (cotas criadas, horários ainda não calculados)
    prisma.cota.count({ where: { caminhaoId: { not: null }, horaSaidaSugerida: null } }),
  ])
  if (terminais && !emAndamento && !semSaida && cota?.janelaInicio.toDateString() === hoje) return false
  await seed()
  return true
}
