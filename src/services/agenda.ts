import { MIN_CARREGAMENTO, MIN_PATIO_DESCARGA } from '../config'
import { prisma } from '../db'
import { acumulado, addMin, buscarJson, erroHttp, novoCodigo } from '../util'
import { escalonar } from './escalonamento'
import { caminhoTriagemTerminal, calcularRota, type RotaCalculada } from './routing'

// Liga o pedido ao cálculo de rota e de fila. Quando um caminhão do pedido tem placa e motorista, cada volta
// dele ganha: a rota calculada para o horário da chegada (TomTom com trânsito, OSRM ou demo), a primeira janela
// de 1 h do terminal que ele alcança saindo no horário planejado (respeitando a descarga por hora), a hora de
// saída e o código da guarita. A volta seguinte só sai depois da descarga, da volta e do carregamento.

type Ponto = { lat: number; lng: number }

const cacheGeo = new Map<string, Ponto | null>()
/** Cidade de origem escrita no pedido → ponto no mapa (Nominatim, só Brasil, guardado em memória). */
async function pontoDaCidade(texto: string): Promise<Ponto | null> {
  const k = texto.trim().toLowerCase()
  if (!k) return null
  if (!cacheGeo.has(k)) {
    try {
      const url = `https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&countrycodes=br&q=${encodeURIComponent(texto)}`
      const r = (await buscarJson(url, 10_000, { headers: { 'User-Agent': 'RotaInteligente-prototipo/0.1' } })) as { lat: string; lon: string }[]
      cacheGeo.set(k, r[0] ? { lat: Number(r[0].lat), lng: Number(r[0].lon) } : null)
    } catch {
      return null // sem internet: tenta o local do cadastro
    }
  }
  return cacheGeo.get(k) ?? null
}

/** De onde o caminhão sai: a cidade de origem do pedido; sem ela, o local do cliente ou a garagem da transportadora. */
async function origemDoPedido(p: { origem: string; clienteOrgId: number | null; transportadoraId: number | null }): Promise<Ponto | null> {
  const daCidade = await pontoDaCidade(p.origem)
  if (daCidade) return daCidade
  if (p.clienteOrgId) {
    const o = await prisma.organizacao.findUnique({ where: { id: p.clienteOrgId }, include: { empresa: true } })
    if (o?.lat != null && o.lng != null) return { lat: o.lat, lng: o.lng }
    if (o?.empresa) return { lat: o.empresa.lat, lng: o.empresa.lng }
  }
  if (p.transportadoraId) {
    const t = await prisma.transportadora.findUnique({ where: { organizacaoId: p.transportadoraId } })
    if (t?.lat != null && t.lng != null) return { lat: t.lat, lng: t.lng }
  }
  return null
}

async function codigosLivres(n: number) {
  const usados = new Set([
    ...(await prisma.cota.findMany({ select: { codigoAcesso: true } })).map((c) => c.codigoAcesso),
    ...(await prisma.agendamento.findMany({ select: { codigoAcesso: true } })).map((c) => c.codigoAcesso),
  ])
  const out: string[] = []
  while (out.length < n) {
    const c = novoCodigo()
    if (!usados.has(c)) (usados.add(c), out.push(c))
  }
  return out
}

/**
 * (Re)calcula as voltas de um caminhão do pedido. Sem placa, motorista, terminal ou dia de saída, apaga o que
 * houver (o caminhão ainda não está pronto para ir). Devolve quantas voltas ficaram agendadas.
 */
export async function agendarCarga(cargaId: number): Promise<number> {
  const c = await prisma.carga.findUnique({ where: { id: cargaId }, include: { pedido: { include: { terminal: { include: { triagem: true } } } } } })
  if (!c) return 0
  await prisma.agendamento.deleteMany({ where: { cargaId } })
  const p = c.pedido
  if (!c.placa || !c.motoristaId || !c.data || !p.terminal || p.status !== 'liberado') return 0
  const origem = await origemDoPedido(p)
  if (!origem) throw erroHttp(409, `Não achei a cidade de origem "${p.origem}" no mapa, nem a localização do cliente ou da transportadora`)
  // Toda volta passa pela triagem do terminal (obrigatória no banco). Exportação: origem → triagem → terminal.
  // Importação: o caminhão chega pela triagem para buscar a carga e volta carregado pelo mesmo caminho
  // (terminal → triagem → destino). A janela é a da entrada na triagem.
  const triagem = p.terminal.triagem
  const trechoTerminal = caminhoTriagemTerminal(triagem, p.terminal)
  const kmTriagemTerminal = acumulado(trechoTerminal).at(-1) ?? 0

  // janelas que outros caminhões já ocupam neste terminal (chave = início da janela em ms)
  const ocupadas = new Map<number, number>()
  for (const a of await prisma.agendamento.findMany({ where: { terminalId: p.terminal.id, janelaFim: { gt: c.data } }, select: { janelaInicio: true } }))
    ocupadas.set(+a.janelaInicio, (ocupadas.get(+a.janelaInicio) ?? 0) + 1)

  const codigos = await codigosLivres(c.voltas)
  const horasPorVolta = p.horasPorVolta ?? 0
  let pronto = c.data // quando o caminhão pode sair (a 1ª volta sai no horário que o operador marcou)
  const novos = []
  for (let k = 0; k < c.voltas; k++) {
    const planejado = addMin(c.data, k * horasPorVolta * 60)
    const sai = planejado > pronto ? planejado : pronto
    let rota: RotaCalculada | null = null
    const j = (
      await escalonar(
        [
          {
            id: k,
            viagemMin: async (chegada) => {
              rota = await calcularRota(origem, triagem, chegada)
              return rota.tempoComTransitoMin
            },
          },
        ],
        { agora: sai, inicio: sai, porHora: p.terminal.capacidadeDescargaPorHora, ocupadas, maxJanelas: 24 * 14 },
      )
    ).get(k)
    if (!j || !rota) throw erroHttp(409, `Sem janela livre no ${p.terminal.nome} nos próximos 14 dias para a ${k + 1}ª volta`)
    const r = rota as RotaCalculada
    ocupadas.set(+j.inicio, (ocupadas.get(+j.inicio) ?? 0) + 1)
    novos.push({
      cargaId,
      volta: k + 1,
      terminalId: p.terminal.id,
      triagemId: triagem.id,
      janelaInicio: j.inicio,
      janelaFim: j.fim,
      chegadaPrevista: j.chegada,
      saidaSugerida: j.saidaSugerida,
      distanciaKm: r.distanciaKm + kmTriagemTerminal,
      tempoMin: r.tempoComTransitoMin,
      atrasoTransitoMin: r.atrasoTransitoMin,
      provedor: r.provedor,
      polyline: JSON.stringify([...r.polyline, ...trechoTerminal.slice(1)]), // origem → triagem → terminal
      codigoAcesso: codigos[k],
    })
    // pronto de novo: espera e descarga no porto + volta vazio (mesmo tempo) + carregamento
    pronto = addMin(j.chegada, MIN_PATIO_DESCARGA + j.viagemMin + MIN_CARREGAMENTO)
  }
  await prisma.agendamento.createMany({ data: novos })
  return novos.length
}

/** Dia (meia-noite, horário de São Paulo) de uma data. */
export const diaDe = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate())

/**
 * Lugar na fila do terminal: entre todas as voltas agendadas no terminal no mesmo dia, pela ordem de chegada.
 * Cada caminhão chega num momento próprio (as chegadas dentro da janela ficam espaçadas).
 */
export async function filaDoTerminal(a: { id: number; terminalId: number; chegadaPrevista: Date }) {
  const ini = diaDe(a.chegadaPrevista)
  const fim = addMin(ini, 1440)
  const doDia = await prisma.agendamento.findMany({
    where: { terminalId: a.terminalId, chegadaPrevista: { gte: ini, lt: fim } },
    orderBy: [{ chegadaPrevista: 'asc' }, { id: 'asc' }],
    select: { id: true },
  })
  return { posicao: doDia.findIndex((x) => x.id === a.id) + 1, total: doDia.length }
}
