import { PATIO, PAUSA_PADRAO_MIN } from '../config'
import { prisma } from '../db'
import { registrar, sujo } from '../eventos'
import { relogio } from '../relogio'
import { addMin, diffMin, erroHttp, hhmm, novoCodigo } from '../util'
import { capacidadeDoPeriodo, dividirCotas, ordemDasCotas, saldoCaminhoes } from './cotas'
import { escalonar } from './escalonamento'
import { calcularRota, type RotaCalculada } from './routing'

/** Gera as cotas do período do terminal e as entrega aos caminhões da fila de cada empresa (FIFO por ordemFila). */
export async function gerarCotasDoTerminal(terminalId: number) {
  const t = await prisma.terminal.findUniqueOrThrow({ where: { id: terminalId }, include: { navios: { include: { participacoes: true } } } })
  const navios = t.navios.filter((n) => n.status !== 'concluido').sort((a, b) => +a.previsaoAtracacao - +b.previsaoAtracacao)
  const divisao = dividirCotas(
    capacidadeDoPeriodo(t),
    navios.flatMap((n, prioridade) =>
      n.participacoes.map((p) => ({ navioId: n.id, empresaId: p.empresaId, saldo: saldoCaminhoes(p.toneladasNoNavio, p.toneladasJaNoArmazem), prioridade })),
    ),
  )
  const fila = new Map<number, number[]>()
  for (const c of await prisma.caminhao.findMany({ where: { terminalId, status: 'na_fila_empresa' }, orderBy: [{ ordemFila: 'asc' }, { id: 'asc' }] }))
    fila.set(c.empresaId, [...(fila.get(c.empresaId) ?? []), c.id])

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
    const caminhaoId = fila.get(c.empresaId)?.shift()
    ops.push(
      prisma.cota.create({
        data: { navioId: c.navioId, empresaId: c.empresaId, caminhaoId, janelaInicio: agora, janelaFim: agora, codigoAcesso: codigo(), status: caminhaoId ? 'atribuida' : 'disponivel' },
      }),
    )
    if (caminhaoId) ops.push(prisma.caminhao.update({ where: { id: caminhaoId }, data: { status: 'liberado', statusDesde: agora } }))
  }
  await prisma.$transaction(ops)
  return replanejar(terminalId, null)
}

/**
 * Recalcula janelas, rotas e horas de saída de quem ainda não saiu (pausa, retomada, novas cotas, tempo real).
 * Quem já está a caminho mantém a janela e continua ocupando a capacidade dela.
 */
export async function replanejar(terminalId: number, motivo: string | null) {
  const agora = relogio.agora()
  const t = await prisma.terminal.findUniqueOrThrow({ where: { id: terminalId } })
  const inicio = t.status === 'pausado' ? (t.pausaAte && t.pausaAte > agora ? t.pausaAte : null) : agora
  const cotas = await prisma.cota.findMany({
    where: { navio: { terminalId }, status: { in: ['atribuida', 'disponivel', 'usada'] } },
    include: { caminhao: true },
    orderBy: [{ janelaInicio: 'asc' }, { id: 'asc' }],
  })
  const pendentes = cotas.filter((c) => c.status !== 'usada' && (!c.caminhao || c.caminhao.status === 'liberado'))
  const ocupadas = new Map<number, number>()
  for (const c of cotas) if (!pendentes.includes(c)) ocupadas.set(+c.janelaInicio, (ocupadas.get(+c.janelaInicio) ?? 0) + 1)
  if (!inicio) return { alterados: 0 } // pausa sem previsão de retomada: as janelas ficam como estão

  const rotas = new Map<number, RotaCalculada>()
  const pedidos = [
    // caminhões primeiro (escolhem a janela que conseguem alcançar); cotas ainda sem caminhão depois
    ...pendentes
      .filter((c) => c.caminhao)
      .map((c) => ({
        id: c.id,
        viagemMin: async (chegada: Date) => {
          // shortcut: toda rota termina no pátio do Rocio Grande; com várias triagens, usar a triagem do caminhão como destino
          const r = await calcularRota({ lat: c.caminhao!.origemLat, lng: c.caminhao!.origemLng }, PATIO, chegada)
          rotas.set(c.id, r) // a última chamada é a da janela escolhida
          return r.tempoComTransitoMin
        },
      })),
    ...pendentes.filter((c) => !c.caminhao).map((c) => ({ id: c.id, viagemMin: () => 0 })),
  ]
  const janelas = await escalonar(pedidos, { agora, inicio, porHora: t.capacidadeDescargaPorHora, ocupadas })

  const ops = []
  const mudaram: { placa: string; antes: Date | null; depois: Date }[] = []
  for (const c of pendentes) {
    const j = janelas.get(c.id)
    if (!j) continue
    const r = c.caminhao ? rotas.get(c.id) : undefined
    const saida = r ? j.saidaSugerida : null
    ops.push(prisma.cota.update({ where: { id: c.id }, data: { janelaInicio: j.inicio, janelaFim: j.fim, horaSaidaSugerida: saida } }))
    if (!c.caminhao || !r || !saida) continue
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
  await prisma.$transaction(ops)
  sujo.rotas = true

  const primeira = mudaram.map((m) => m.depois).sort((a, b) => +a - +b)[0]
  if (!motivo) {
    await registrar('plano', `Cotas geradas: ${janelas.size} cotas, ${rotas.size} caminhões liberados.${primeira ? ` Primeira saída às ${hhmm(primeira)}.` : ''}`, { terminalId })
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
