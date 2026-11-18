import { prisma } from '../db'

// shortcut: os caminhões do seed são repartidos em rodízio entre as transportadoras aprovadas;
// quando a transportadora cadastrar a própria frota, isto sai.
export async function distribuirCaminhoes() {
  const [transportadoras, caminhoes] = await Promise.all([
    prisma.organizacao.findMany({ where: { tipo: 'transportadora', status: 'aprovado' }, orderBy: { id: 'asc' }, select: { id: true } }),
    prisma.caminhao.findMany({ orderBy: { id: 'asc' }, select: { id: true } }),
  ])
  if (!transportadoras.length) return
  await prisma.$transaction(
    transportadoras.map((t, i) =>
      prisma.caminhao.updateMany({
        where: { id: { in: caminhoes.filter((_, j) => j % transportadoras.length === i).map((c) => c.id) } },
        data: { transportadoraId: t.id },
      }),
    ),
  )
}

/** Viagens da transportadora: cada caminhão com navio (da cota ou do cliente), cliente e rota. */
export async function viagensDa(transportadoraId: number) {
  const caminhoes = await prisma.caminhao.findMany({
    where: { transportadoraId },
    orderBy: { id: 'asc' },
    include: {
      rota: true,
      empresa: { include: { participacoes: { include: { navio: true }, take: 1 } } },
      cotas: { orderBy: { id: 'desc' }, take: 1, include: { navio: true } },
    },
  })
  return caminhoes.map((c) => {
    const cota = c.cotas[0]
    const navio = cota?.navio ?? c.empresa.participacoes[0]?.navio
    return {
      id: c.id,
      placa: c.placa,
      motorista: c.motorista,
      status: c.status,
      cliente: c.empresa.nome,
      origem: c.origemNome,
      navio: navio ? { nome: navio.nome, tipoOperacao: navio.tipoOperacao, produto: navio.produto } : null,
      toneladas: c.capacidadeToneladas,
      janelaInicio: cota?.janelaInicio ?? null,
      janelaFim: cota?.janelaFim ?? null,
      saidaSugerida: cota?.horaSaidaSugerida ?? null,
      saidaReal: c.horaSaidaReal,
      chegadaPrevista: c.rota?.chegadaPrevista ?? null,
      distanciaKm: c.rota?.distanciaKm ?? null,
      atrasoTransitoMin: c.rota?.atrasoTransitoMin ?? null,
    }
  })
}
