import { MIN_CARREGAMENTO, MIN_PATIO_DESCARGA, PAUSA_PADRAO_MIN, VIAGENS_MAX_CARROSSEL } from '../config'
import { prisma } from '../db'
import { registrar, sujo } from '../eventos'
import { relogio } from '../relogio'
import { addMin, diffMin, erroHttp, hhmm, novoCodigo } from '../util'
import { capacidadeDoPeriodo, dividirCotas, ordemDasCotas, proximoCaminhao, saldoCaminhoes } from './cotas'
import { escalonar } from './escalonamento'
import { calcularRota, type RotaCalculada, triagemDo } from './routing'

/** Gera as cotas do período do terminal e as entrega aos caminhões da fila de cada empresa (FIFO por ordemFila). */
export async function gerarCotasDoTerminal(terminalId: number) {
  const t = await prisma.terminal.findUniqueOrThrow({
    where: { id: terminalId },
    include: { navios: { include: { participacoes: true } }, cotasTransportadoras: true },
  })
  const navios = t.navios.filter((n) => n.status !== 'concluido').sort((a, b) => +a.previsaoAtracacao - +b.previsaoAtracacao)
  const divisao = dividirCotas(
    // o terminal nunca passa da cota diária que o porto deu a ele
    Math.min(capacidadeDoPeriodo(t), t.cotaDiaria),
    navios.flatMap((n, prioridade) =>
      n.participacoes.map((p) => ({ navioId: n.id, empresaId: p.empresaId, saldo: saldoCaminhoes(p.toneladasNoNavio, p.toneladasJaNoArmazem), prioridade })),
    ),
  )
  const fila = new Map<number, { id: number; transportadoraId: number | null }[]>()
  for (const c of await prisma.caminhao.findMany({ where: { terminalId, status: 'na_fila_empresa' }, orderBy: [{ ordemFila: 'asc' }, { id: 'asc' }] }))
    fila.set(c.empresaId, [...(fila.get(c.empresaId) ?? []), c])
  const restante = new Map(t.cotasTransportadoras.map((d) => [d.transportadoraId, d.quantidade]))
  // Carrossel: sem caminhão livre na fila da empresa, a cota vai para o caminhão em carrossel com menos viagens
  const carrosseis = new Map<number, { id: number; transportadoraId: number | null; viagens: number }[]>()
  for (const c of await prisma.caminhao.findMany({
    where: { terminalId, carrossel: true, status: { notIn: ['concluido', 'perdeu_vaga'] } },
    include: { _count: { select: { cotas: { where: { status: { in: ['atribuida', 'usada'] } } } } } },
  }))
    carrosseis.set(c.empresaId, [...(carrosseis.get(c.empresaId) ?? []), { id: c.id, transportadoraId: c.transportadoraId, viagens: c._count.cotas }])

  const usados = new Set((await prisma.cota.findMany({ select: { codigoAcesso: true } })).map((c) => c.codigoAcesso))
  const codigo = () => {
    let c = novoCodigo()
    while (usados.has(c)) c = novoCodigo()
    usados.add(c)
    return c
  }
  const agora = relogio.agora()
  const ops = []
  // Criadas na ordem de escalonamento: o replanejamento mantém essa ordem pelo id.
  for (const c of ordemDasCotas(divisao)) {
    let cam: { id: number; transportadoraId: number | null } | undefined = proximoCaminhao(fila.get(c.empresaId) ?? [], restante)
    const livre = !!cam
    if (!cam) {
      const cands = (carrosseis.get(c.empresaId) ?? []).filter((x) => x.viagens < VIAGENS_MAX_CARROSSEL).sort((a, b) => a.viagens - b.viagens || a.id - b.id)
      cam = proximoCaminhao(cands, restante)
    }
    const caminhaoId = cam?.id
    const doCarrossel = carrosseis.get(c.empresaId)?.find((x) => x.id === caminhaoId)
    if (doCarrossel) doCarrossel.viagens++
    ops.push(
      prisma.cota.create({
        data: { navioId: c.navioId, empresaId: c.empresaId, caminhaoId, janelaInicio: agora, janelaFim: agora, codigoAcesso: codigo(), status: caminhaoId ? 'atribuida' : 'disponivel' },
      }),
    )
    if (caminhaoId && livre) ops.push(prisma.caminhao.update({ where: { id: caminhaoId }, data: { status: 'liberado', statusDesde: agora } }))
  }
  await prisma.$transaction(ops)
  return replanejar(terminalId, null)
}

// Já com uma viagem em andamento (a 1ª cota atribuída dele é fixa no replanejamento)
const NA_VIAGEM = ['a_caminho', 'atrasado', 'no_patio', 'chamado', 'descarregando']

/**
 * Caminho triagem → garagem de cada transportadora, para a volta da última viagem do dia.
 * Sem rota (provedor offline, sem garagem): fica vazio e o caminhão volta para a origem.
 */
async function caminhosParaGaragem(terminalId: number, triagem: { lat: number; lng: number }) {
  const ts = await prisma.transportadora.findMany({ where: { lat: { not: null }, lng: { not: null }, caminhoes: { some: { terminalId } } } })
  const ops = []
  for (const tr of ts) {
    let poly = ''
    try {
      poly = JSON.stringify((await calcularRota(triagem, { lat: tr.lat!, lng: tr.lng! }, relogio.agora())).polyline)
    } catch {
      // sem rota até a garagem: volta para a origem
    }
    ops.push(prisma.caminhao.updateMany({ where: { terminalId, transportadoraId: tr.id }, data: { garagemPolyline: poly } }))
  }
  return ops
}

/**
 * Recalcula janelas, rotas e horas de saída de quem ainda não saiu (pausa, retomada, novas cotas, tempo real).
 * Quem já está a caminho mantém a janela e continua ocupando a capacidade dela.
 */
export async function replanejar(terminalId: number, motivo: string | null) {
  const agora = relogio.agora()
  const t = await prisma.terminal.findUniqueOrThrow({ where: { id: terminalId }, include: { triagem: true } })
  const { triagem } = triagemDo(t) // a rota do caminhão vai até a triagem do terminal
  const inicio = t.status === 'pausado' ? (t.pausaAte && t.pausaAte > agora ? t.pausaAte : null) : agora
  const cotas = await prisma.cota.findMany({
    where: { navio: { terminalId }, status: { in: ['atribuida', 'disponivel', 'usada'] } },
    include: { caminhao: true },
    orderBy: [{ janelaInicio: 'asc' }, { id: 'asc' }],
  })
  // Fixa = a viagem que o caminhão já está fazendo (a 1ª atribuída dele, com ele na estrada ou no porto).
  // Pendentes = o resto: cotas sem caminhão e as próximas viagens do carrossel, que se encaixam depois do ciclo.
  const primeiraDe = new Map<number, number>()
  for (const c of cotas) if (c.status === 'atribuida' && c.caminhaoId && !primeiraDe.has(c.caminhaoId)) primeiraDe.set(c.caminhaoId, c.id)
  const fixa = (c: (typeof cotas)[number]) => !!c.caminhao && primeiraDe.get(c.caminhao.id) === c.id && NA_VIAGEM.includes(c.caminhao.status)
  const pendentes = cotas.filter((c) => c.status !== 'usada' && !fixa(c))
  const ocupadas = new Map<number, number>()
  for (const c of cotas) if (!pendentes.includes(c)) ocupadas.set(+c.janelaInicio, (ocupadas.get(+c.janelaInicio) ?? 0) + 1)
  if (!inicio) return { alterados: 0 } // pausa sem previsão de retomada: as janelas ficam como estão

  // Quando cada caminhão fica livre de novo: chegada da viagem anterior + pátio/descarga + volta + carregamento
  const pronto = new Map<number, Date>()
  const ciclo = (chegada: Date, viagemMin: number) => addMin(chegada, MIN_PATIO_DESCARGA + viagemMin + MIN_CARREGAMENTO)
  for (const c of cotas) {
    if (!c.caminhao) continue
    if (fixa(c)) pronto.set(c.caminhao.id, ciclo(c.janelaInicio, c.caminhao.distanciaKm ? (c.caminhao.distanciaKm / 55) * 60 : 60))
    else if (c.caminhao.status === 'retornando' && !pronto.has(c.caminhao.id))
      pronto.set(c.caminhao.id, addMin(agora, (c.caminhao.distanciaKm / 55) * 60 + MIN_CARREGAMENTO)) // ainda voltando
  }

  const rotas = new Map<number, RotaCalculada>()
  const pedidos = [
    // caminhões primeiro (escolhem a janela que conseguem alcançar); cotas ainda sem caminhão depois
    ...pendentes
      .filter((c) => c.caminhao)
      .map((c) => ({
        id: c.id,
        pronto: () => pronto.get(c.caminhao!.id),
        aoAgendar: (j: { chegada: Date; viagemMin: number }) => pronto.set(c.caminhao!.id, ciclo(j.chegada, j.viagemMin)),
        viagemMin: async (chegada: Date) => {
          const r = await calcularRota({ lat: c.caminhao!.origemLat, lng: c.caminhao!.origemLng }, triagem, chegada)
          rotas.set(c.id, r) // a última chamada é a da janela escolhida
          return r.tempoComTransitoMin
        },
      })),
    ...pendentes.filter((c) => !c.caminhao).map((c) => ({ id: c.id, viagemMin: () => 0 })),
  ]
  const janelas = await escalonar(pedidos, { agora, inicio, porHora: t.capacidadeDescargaPorHora, ocupadas })

  const ops = []
  const rotaGravada = new Set<number>()
  const mudaram: { placa: string; antes: Date | null; depois: Date }[] = []
  for (const c of pendentes) {
    const j = janelas.get(c.id)
    if (!j) continue
    const r = c.caminhao ? rotas.get(c.id) : undefined
    const saida = r ? j.saidaSugerida : null
    ops.push(prisma.cota.update({ where: { id: c.id }, data: { janelaInicio: j.inicio, janelaFim: j.fim, horaSaidaSugerida: saida } }))
    if (!c.caminhao || !r || !saida) continue
    if (c.caminhao.status !== 'liberado' && c.caminhao.status !== 'na_fila_empresa') continue // na estrada: a rota da ida fica como está
    if (rotaGravada.has(c.caminhao.id)) continue // carrossel: a rota gravada é a da próxima viagem
    rotaGravada.add(c.caminhao.id)
    if (!c.horaSaidaSugerida || Math.abs(diffMin(saida, c.horaSaidaSugerida)) > 5) mudaram.push({ placa: c.caminhao.placa, antes: c.horaSaidaSugerida, depois: saida })
    const dados = {
      provedor: r.provedor,
      distanciaKm: r.distanciaKm,
      tempoSemTransitoMin: r.tempoSemTransitoMin,
      tempoComTransitoMin: r.tempoComTransitoMin,
      atrasoTransitoMin: r.atrasoTransitoMin,
      partidaCalculada: r.partidaCalculada,
      chegadaPrevista: r.chegadaPrevista,
      polyline: JSON.stringify(r.polyline),
      trechos: JSON.stringify(r.trechos),
      calculadaEm: agora,
    }
    ops.push(prisma.rota.upsert({ where: { caminhaoId: c.caminhao.id }, create: { caminhaoId: c.caminhao.id, ...dados }, update: dados }))
    ops.push(prisma.caminhao.update({ where: { id: c.caminhao.id }, data: { distanciaKm: r.distanciaKm } }))
  }
  ops.push(...(await caminhosParaGaragem(terminalId, triagem)))
  await prisma.$transaction(ops)
  sujo.rotas = true

  const primeira = mudaram.map((m) => m.depois).sort((a, b) => +a - +b)[0]
  if (!motivo) {
    await registrar('plano', `Cotas geradas: ${janelas.size} cotas, ${new Set(pendentes.filter((c) => rotas.has(c.id)).map((c) => c.caminhaoId)).size} caminhões liberados.${primeira ? ` Primeira saída às ${hhmm(primeira)}.` : ''}`, { terminalId })
  } else if (mudaram.length) {
    const ex = mudaram[0]
    const n = mudaram.length
    await registrar(
      'recalculo',
      `${motivo}: ${n} ${n > 1 ? 'caminhões' : 'caminhão'} com nova hora de saída. Ex.: ${ex.placa}, saia às ${hhmm(ex.depois)}${ex.antes ? ` (antes ${hhmm(ex.antes)})` : ''}.`,
      { terminalId, placas: mudaram.map((m) => m.placa) },
    )
  }
  return { alterados: mudaram.length }
}

export async function pausarTerminal(id: number, motivo: string) {
  const t = await prisma.terminal.findUnique({ where: { id } })
  if (!t) throw erroHttp(404, 'Terminal não encontrado')
  const pausaAte = addMin(relogio.agora(), PAUSA_PADRAO_MIN)
  await prisma.terminal.update({ where: { id }, data: { status: 'pausado', motivoPausa: motivo, pausaAte } })
  await registrar('pausa', `${t.nome} pausado: ${motivo}. Previsão de retomada às ${hhmm(pausaAte)}.`, { terminalId: id })
  return replanejar(id, 'Terminal pausado')
}

export async function retomarTerminal(id: number) {
  const t = await prisma.terminal.findUnique({ where: { id } })
  if (!t) throw erroHttp(404, 'Terminal não encontrado')
  await prisma.terminal.update({ where: { id }, data: { status: 'operando', motivoPausa: null, pausaAte: null } })
  await registrar('retomada', `${t.nome} retomou a operação.`, { terminalId: id })
  return replanejar(id, 'Terminal retomado')
}
