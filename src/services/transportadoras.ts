import { prisma } from '../db'
import { relogio } from '../relogio'
import { hojeAs } from '../util'
import { estadoDoMapa } from './mapa'

/** Transportadora da operação (dona dos caminhões) ligada à organização do login; null se ainda não existe. */
export async function transportadoraDaOrg(organizacaoId: number) {
  return (await prisma.transportadora.findUnique({ where: { organizacaoId }, select: { id: true } }))?.id ?? null
}

/**
 * Bancos de antes das entidades da operação: transportadoras aprovadas sem a Transportadora ligada
 * ganham uma agora (sem localização; o porto pode marcar depois). Os caminhões chegam no próximo dia.
 */
export async function garantirEntidadesTransportadoras() {
  const orgs = await prisma.organizacao.findMany({ where: { tipo: 'transportadora', status: 'aprovado', transportadora: null } })
  for (const o of orgs) {
    if (await prisma.transportadora.findUnique({ where: { cnpj: o.documento } })) continue
    const dados = JSON.parse(o.dados) as { rntrc?: string; cidade?: string }
    await prisma.transportadora.create({
      data: { nome: o.nome, cnpj: o.documento, rntrc: dados.rntrc ?? '', cidade: dados.cidade ?? '', telefone: o.telefone, email: o.email, endereco: o.endereco, lat: o.lat, lng: o.lng, organizacaoId: o.id },
    })
  }
}

/** Onde está o motorista, pelo status do caminhão atribuído a ele. */
export function situacaoDoMotorista(status?: string) {
  if (!status || status === 'concluido') return 'livre'
  if (status === 'a_caminho' || status === 'atrasado') return 'em_viagem'
  if (status === 'no_patio' || status === 'chamado' || status === 'descarregando') return 'no_porto'
  return 'escalado' // na fila da empresa, liberado ou perdeu a vaga
}

/** Chegou ao pátio até o fim da janela da cota. */
export const pontual = (c: { horaChegadaPatio: Date | null; cotas: { janelaFim: Date }[] }) =>
  !!c.horaChegadaPatio && !!c.cotas[0] && c.horaChegadaPatio <= c.cotas[0].janelaFim

const incluir = {
  rota: true,
  empresa: { include: { participacoes: { include: { navio: true }, take: 1 } } },
  cotas: { orderBy: { id: 'desc' as const }, take: 1, include: { navio: true } },
}

/** Viagens da transportadora: cada caminhão com navio (da cota ou do cliente), cliente e rota. */
export async function viagensDa(organizacaoId: number) {
  const transportadoraId = (await transportadoraDaOrg(organizacaoId)) ?? -1
  const caminhoes = await prisma.caminhao.findMany({ where: { transportadoraId }, orderBy: { id: 'asc' }, include: incluir })
  return caminhoes.map((c) => {
    const cota = c.cotas[0]
    const navio = cota?.navio ?? c.empresa.participacoes[0]?.navio
    return {
      id: c.id,
      placa: c.placa,
      motorista: c.motorista,
      motoristaId: c.motoristaId,
      status: c.status,
      statusDesde: c.statusDesde,
      cliente: c.empresa.nome,
      clienteId: c.empresa.id,
      clienteTipo: c.empresa.tipo,
      clienteCidade: c.empresa.cidade,
      capacidadeToneladas: c.capacidadeToneladas,
      pesoKg: c.pesoKg,
      comprimentoM: c.comprimentoM,
      carrossel: c.carrossel,
      origem: c.origemNome,
      navio: navio ? { id: navio.id, nome: navio.nome, tipoOperacao: navio.tipoOperacao, produto: navio.produto } : null,
      toneladas: c.capacidadeToneladas,
      janelaInicio: cota?.janelaInicio ?? null,
      janelaFim: cota?.janelaFim ?? null,
      saidaSugerida: cota?.horaSaidaSugerida ?? null,
      saidaReal: c.horaSaidaReal,
      chegadaPatio: c.horaChegadaPatio,
      chegadaPrevista: c.rota?.chegadaPrevista ?? null,
      distanciaKm: c.rota?.distanciaKm ?? null,
      tempoComTransitoMin: c.rota?.tempoComTransitoMin ?? null,
      atrasoTransitoMin: c.rota?.atrasoTransitoMin ?? null,
      esperaPatioMin: c.esperaPatioMin,
    }
  })
}

/** Rota desenhável de uma viagem ([lat, lng] e trechos coloridos por trânsito). */
export async function rotaDa(organizacaoId: number, caminhaoId: number) {
  const transportadoraId = (await transportadoraDaOrg(organizacaoId)) ?? -1
  const c = await prisma.caminhao.findFirst({ where: { id: caminhaoId, transportadoraId }, include: { rota: true } })
  if (!c) return null
  return {
    polyline: c.rota ? (JSON.parse(c.rota.polyline) as [number, number][]) : [],
    trechos: c.rota ? (JSON.parse(c.rota.trechos) as { i0: number; i1: number; cor: string }[]) : [],
    posicao: [c.posLat, c.posLng] as [number, number],
    progresso: c.progressoRota,
  }
}

/** Avisos do dia que tocam a transportadora: os caminhões dela e pausas/retomadas do terminal. */
export async function alertasDa(organizacaoId: number, limite = 20) {
  const transportadoraId = (await transportadoraDaOrg(organizacaoId)) ?? -1
  const [eventos, caminhoes] = await Promise.all([
    prisma.evento.findMany({ where: { hora: { gte: hojeAs(0) }, tipo: { not: 'plano' } }, orderBy: { id: 'desc' }, take: 300 }),
    prisma.caminhao.findMany({ where: { transportadoraId }, select: { id: true, placa: true } }),
  ])
  const ids = new Set(caminhoes.map((c) => c.id))
  const placas = new Set(caminhoes.map((c) => c.placa))
  return eventos
    .filter((e) => {
      const refs = JSON.parse(e.refs) as { caminhaoId?: number; placas?: string[] }
      return e.tipo === 'pausa' || e.tipo === 'retomada' || ids.has(refs.caminhaoId!) || refs.placas?.some((p) => placas.has(p))
    })
    .slice(0, limite)
    .map((e) => ({ id: e.id, hora: e.hora, tipo: e.tipo, descricao: e.descricao }))
}

/** Fila que haveria na BR-280 agora sem o sistema (todos saindo às 08:00) e quantos esperam no pátio hoje. */
export async function comparacaoSemSistema() {
  const e = await estadoDoMapa()
  const minuto = Math.max(0, Math.floor((+relogio.agora() - +new Date(e.semSistema.saida)) / 60_000))
  return {
    agora: relogio.agora(),
    filaSemSistema: e.semSistema.fila[Math.min(minuto, e.semSistema.fila.length - 1)] ?? 0,
    filaComSistema: e.caminhoes.filter((c) => c.status === 'no_patio' || c.status === 'chamado').length,
  }
}
