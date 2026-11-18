// Motor da simulação: um passo = 1 minuto simulado. Puro (sem banco), para testar e para avançar vários minutos de uma vez.
import { BERCOS_DESCARGA, MIN_CHAMADO_ATE_DESCARGA, TOLERANCIA_MIN, VELOCIDADE_VOLTA_KMH } from '../config'
import { acumulado, addMin, diffMin, distKm, hhmm, type LatLng, type Ponto, pontoNaRota, pt, rumo } from '../util'

export type RotaM = { poly: LatLng[]; acc: number[]; duracaoMin: number }
export type CotaM = { id: number; navioId: number; janelaInicio: Date; janelaFim: Date; horaSaidaSugerida: Date | null; status: string }
export type CaminhaoM = {
  id: number
  placa: string
  empresaId: number
  terminalId: number
  ordemFila: number
  capacidadeToneladas: number
  origemLat: number
  origemLng: number
  status: string
  statusDesde: Date | null
  posLat: number
  posLng: number
  heading: number
  progressoRota: number
  horaSaidaReal: Date | null
  horaChegadaPatio: Date | null
  esperaPatioMin: number | null
  /** Vaga de atendimento da triagem que ocupa (em_triagem) */
  vagaTriagem: number | null
  /** Cota da viagem atual: a primeira `atribuida` (pela janela) ou, sem nenhuma, a última do dia. */
  cota: CotaM | null
  /** Todas as cotas do dia do caminhão, pela janela (carrossel: mais de uma). */
  cotas: CotaM[]
  rota: RotaM | null
  /** Caminho triagem → garagem da transportadora, para a volta da última viagem (null = volta para a origem). */
  garagem: LatLng[] | null
}
export type TerminalM = {
  id: number
  nome: string
  lat: number
  lng: number
  status: string
  motivoPausa: string | null
  pausaAte: Date | null
  capacidadeDescargaPorHora: number
  /** Pátio de triagem do terminal: a cerca virtual (raioKm) e as vagas de atendimento (id null = sem triagem cadastrada). */
  triagem: Ponto & { raioKm: number; id: number | null; vagas: EstadoVaga[] }
  /** Caminho da triagem até o terminal (quando o caminhão é chamado). */
  caminhoTriagem: LatLng[]
}
export type Mundo = { terminais: Map<number, TerminalM>; caminhoes: CaminhaoM[] }
export type Saida = {
  eventos: { tipo: string; descricao: string; refs: Record<string, unknown> }[]
  concluidos: { navioId: number; empresaId: number; toneladas: number }[]
}

const EM_VIAGEM = ['a_caminho', 'atrasado']

export const ESTADOS_VAGA = ['disponivel', 'pausada', 'indisponivel'] as const
export type EstadoVaga = (typeof ESTADOS_VAGA)[number]
/** Estado de cada vaga de atendimento da triagem (o que não foi marcado está disponível). */
export function lerVagas(json: string, n: number): EstadoVaga[] {
  const lidas = JSON.parse(json) as EstadoVaga[]
  return Array.from({ length: n }, (_, i) => (ESTADOS_VAGA.includes(lidas[i]) ? lidas[i] : 'disponivel'))
}

/** Ainda tem viagem marcada hoje (carrossel): volta para a origem para carregar; senão vai para a garagem. */
const temProxima = (c: CaminhaoM) => c.cota?.status === 'atribuida'

const voltas = new Map<string, RotaM>()
/**
 * Rota da volta, pelas mesmas estradas: terminal → triagem (caminho do chamado, ao contrário) e daí até a origem
 * (a rota da ida, ao contrário) ou até a garagem, na última viagem. Tempo pela distância a VELOCIDADE_VOLTA_KMH.
 */
export function rotaDeVolta(c: CaminhaoM, t: TerminalM): RotaM | null {
  if (!c.rota) return null
  const paraGaragem = !temProxima(c) && !!c.garagem && c.garagem.length > 1
  const k = `${c.id}|${paraGaragem}|${c.rota.poly.length}|${t.caminhoTriagem.length}`
  let r = voltas.get(k)
  if (!r) {
    const poly = [...t.caminhoTriagem].reverse().concat(paraGaragem ? c.garagem! : [...c.rota.poly].reverse())
    const acc = acumulado(poly)
    r = { poly, acc, duracaoMin: Math.max(1, ((acc[acc.length - 1] ?? 0) / VELOCIDADE_VOLTA_KMH) * 60) }
    voltas.set(k, r)
  }
  return r
}
const NA_ORIGEM = ['na_fila_empresa', 'liberado']

/**
 * Minutos de descarga. O berço fica ocupado do chamado ao fim da descarga, e os berços em paralelo entregam a
 * capacidade/h do terminal: 2 berços a 10/h → ciclo de 12 min por berço (5 de manobra + 7 de descarga).
 */
export const minDescarga = (t: TerminalM) =>
  Math.max(1, (60 * BERCOS_DESCARGA) / Math.max(1, t.capacidadeDescargaPorHora) - MIN_CHAMADO_ATE_DESCARGA)

function mudar(c: CaminhaoM, status: string, agora: Date) {
  c.status = status
  c.statusDesde = agora
}

/** Move o caminhão. Andando, o rumo é a direção do próprio deslocamento (a linha que a tela desliza entre
 *  as posições); parado ou quase parado, mantém o rumo que tinha em vez de girar para o norte. */
function colocar(c: CaminhaoM, [lat, lng]: LatLng) {
  const antes: LatLng = [c.posLat, c.posLng]
  if (distKm(pt(antes), { lat, lng }) > 0.02) c.heading = rumo(antes, [lat, lng])
  c.posLat = lat
  c.posLng = lng
}

/** Vaga `i` numa grade (metros) centrada em `base`: colunas para leste, fileiras para o sul. */
export function vaga(base: Ponto, i: number, cols: number, dxM: number, dyM: number): LatLng {
  const x = ((i % cols) - (cols - 1) / 2) * dxM
  const y = -Math.floor(i / cols) * dyM
  return [base.lat + y / 110_574, base.lng + x / (111_320 * Math.cos((base.lat * Math.PI) / 180))]
}

const accs = new WeakMap<LatLng[], number[]>()
const accDe = (poly: LatLng[]) => {
  if (!accs.has(poly)) accs.set(poly, acumulado(poly))
  return accs.get(poly)!
}

/** Só na simulação (SIMULAR_TRIAGEM): depois de quantos minutos no pátio a triagem atende sozinha, e quanto dura o atendimento. */
export type OpcoesPasso = { triagemAutomaticaMin?: number; atendimentoMin?: number }

export function passo(m: Mundo, agora: Date, s: Saida, op: OpcoesPasso = {}) {
  for (const t of m.terminais.values()) {
    if (t.status === 'pausado' && t.pausaAte && agora >= t.pausaAte) {
      t.status = 'operando'
      t.motivoPausa = null
      t.pausaAte = null
      s.eventos.push({ tipo: 'retomada', descricao: `${t.nome} retomou a operação (fim da pausa prevista).`, refs: { terminalId: t.id } })
    }
  }

  for (const c of m.caminhoes) {
    if (c.status === 'liberado' && c.rota && c.cota?.horaSaidaSugerida && agora >= c.cota.horaSaidaSugerida) {
      mudar(c, 'a_caminho', agora)
      c.horaSaidaReal = agora
      c.progressoRota = 0
    }
    if (c.rota && (EM_VIAGEM.includes(c.status) || (c.status === 'no_patio' && c.progressoRota < 1))) {
      c.progressoRota = Math.min(1, c.progressoRota + 1 / Math.max(1, c.rota.duracaoMin))
      const { pos } = pontoNaRota(c.rota.poly, c.rota.acc, c.progressoRota)
      colocar(c, pos)
    }
    const tri = m.terminais.get(c.terminalId)?.triagem
    // fim da rota também conta como chegada (a triagem pode ter mudado de lugar depois que ele saiu)
    if (tri && EM_VIAGEM.includes(c.status) && (distKm({ lat: c.posLat, lng: c.posLng }, tri) <= tri.raioKm || c.progressoRota >= 1)) {
      mudar(c, 'no_patio', agora) // cerca virtual da triagem (2 km no seed)
      c.horaChegadaPatio = agora
    }
    if (c.status === 'a_caminho' && c.cota && c.rota) {
      const eta = addMin(agora, (1 - c.progressoRota) * c.rota.duracaoMin)
      if (eta > c.cota.janelaFim) mudar(c, 'atrasado', agora)
    }
    if (c.cota && [...NA_ORIGEM, ...EM_VIAGEM].includes(c.status) && agora > addMin(c.cota.janelaFim, TOLERANCIA_MIN)) {
      mudar(c, 'perdeu_vaga', agora)
      c.cota.status = 'expirada'
      // as próximas viagens do carrossel dependiam desta: também saem (o pool redistribui no próximo plano)
      for (const x of c.cotas) if (x.status === 'atribuida') x.status = 'expirada'
      s.eventos.push({ tipo: 'perdeu_vaga', descricao: `${c.placa} perdeu a vaga da janela das ${hhmm(c.cota.janelaInicio)}.`, refs: { caminhaoId: c.id } })
    }
  }

  for (const t of m.terminais.values()) {
    const accPT = accDe(t.caminhoTriagem)
    const doTerminal = m.caminhoes.filter((c) => c.terminalId === t.id)
    for (const c of doTerminal) {
      if (c.status === 'chamado' && c.statusDesde) {
        const f = diffMin(agora, c.statusDesde) / MIN_CHAMADO_ATE_DESCARGA
        if (f >= 1) mudar(c, 'descarregando', agora)
        else {
          const { pos } = pontoNaRota(t.caminhoTriagem, accPT, f)
          colocar(c, pos)
        }
      } else if (c.status === 'descarregando' && c.statusDesde && diffMin(agora, c.statusDesde) >= minDescarga(t)) {
        if (c.cota) {
          c.cota.status = 'usada'
          s.concluidos.push({ navioId: c.cota.navioId, empresaId: c.empresaId, toneladas: c.capacidadeToneladas })
          c.cota = c.cotas.find((x) => x.status === 'atribuida') ?? c.cota // próxima viagem do carrossel, se houver
        }
        // descarregou: volta pela estrada (para a origem, se tem outra viagem hoje, ou para a garagem)
        mudar(c, c.rota ? 'retornando' : 'concluido', agora)
        c.progressoRota = 0
      } else if (c.status === 'retornando') {
        const volta = rotaDeVolta(c, t)
        if (!volta) {
          mudar(c, 'concluido', agora)
          continue
        }
        c.progressoRota = Math.min(1, c.progressoRota + 1 / volta.duracaoMin)
        colocar(c, pontoNaRota(volta.poly, volta.acc, c.progressoRota).pos)
        if (c.progressoRota >= 1) {
          if (temProxima(c)) {
            // chegou na origem: carrega e espera a hora de saída da próxima cota (liberado)
            mudar(c, 'liberado', agora)
            c.progressoRota = 0
            c.horaSaidaReal = null
            c.horaChegadaPatio = null
            c.esperaPatioMin = null
          } else mudar(c, 'concluido', agora) // fim do dia: estacionado na garagem (ou na origem)
        }
      }
    }
    if (op.triagemAutomaticaMin != null) triagemAutomatica(m, t, doTerminal, agora, op.triagemAutomaticaMin, op.atendimentoMin ?? 5)
    // Triagem → berço: quem a triagem liberou primeiro é chamado quando um berço libera (terminal pausado não chama ninguém).
    // A triagem não faz nada sozinha: o caminhão entra na vaga quando o QR é lido e sai quando o operador libera
    // (POST /triagens/:id/ler e /triagens/:id/liberar/:caminhaoId).
    if (t.status !== 'operando') continue
    let livres = BERCOS_DESCARGA - doTerminal.filter((c) => c.status === 'chamado' || c.status === 'descarregando').length
    const fila = doTerminal
      .filter((c) => c.status === 'triado')
      .sort((a, b) => +(a.statusDesde ?? 0) - +(b.statusDesde ?? 0) || a.id - b.id)
    for (const c of fila) {
      if (livres-- <= 0) break
      mudar(c, 'chamado', agora)
      c.esperaPatioMin = c.horaChegadaPatio ? diffMin(agora, c.horaChegadaPatio) : 0
    }
  }

  arrumarParados(m)
}

/**
 * Simulação sem operador: quem espera no pátio há `esperaMin` entra numa vaga disponível da triagem, e quem está em
 * atendimento há `atendimentoMin` é liberado (triado). Quem acabou de chegar continua esperando o QR ser lido na tela.
 */
function triagemAutomatica(m: Mundo, t: TerminalM, doTerminal: CaminhaoM[], agora: Date, esperaMin: number, atendimentoMin: number) {
  for (const c of doTerminal)
    if (c.status === 'em_triagem' && c.statusDesde && diffMin(agora, c.statusDesde) >= atendimentoMin) {
      mudar(c, 'triado', agora)
      c.vagaTriagem = null
    }
  if (t.triagem.id == null) return
  // vagas ocupadas por qualquer terminal que divide esta triagem
  const daTriagem = new Set([...m.terminais.values()].filter((x) => x.triagem.id === t.triagem.id).map((x) => x.id))
  const ocupadas = new Set(m.caminhoes.filter((c) => daTriagem.has(c.terminalId) && c.status === 'em_triagem').map((c) => c.vagaTriagem))
  const livres = t.triagem.vagas.flatMap((e, i) => (e === 'disponivel' && !ocupadas.has(i) ? [i] : []))
  const esperando = doTerminal
    .filter((c) => c.status === 'no_patio' && c.statusDesde && diffMin(agora, c.statusDesde) >= esperaMin)
    .sort((a, b) => +(a.statusDesde ?? 0) - +(b.statusDesde ?? 0) || a.id - b.id)
  for (const c of esperando) {
    const vaga = livres.shift()
    if (vaga == null) break
    mudar(c, 'em_triagem', agora)
    c.vagaTriagem = vaga
    c.progressoRota = 1
  }
}

/** Quem está parado ocupa uma vaga: pátio da empresa, pátio de triagem, berço de descarga ou saída do terminal. */
export function arrumarParados(m: Mundo) {
  // Na origem (garagem): uma grade por lugar, porque caminhões de empresas diferentes dividem a mesma garagem
  const naOrigem = new Map<string, CaminhaoM[]>()
  for (const c of m.caminhoes) {
    if (!NA_ORIGEM.includes(c.status)) continue
    const k = `${c.origemLat},${c.origemLng}`
    naOrigem.set(k, [...(naOrigem.get(k) ?? []), c])
  }
  for (const cams of naOrigem.values())
    cams.sort((a, b) => a.empresaId - b.empresaId || a.ordemFila - b.ordemFila || a.id - b.id).forEach((c, i) => colocar(c, vaga({ lat: c.origemLat, lng: c.origemLng }, i, 6, 45, 60)))

  const porChegada = (a: CaminhaoM, b: CaminhaoM) => +(a.horaChegadaPatio ?? 0) - +(b.horaChegadaPatio ?? 0) || a.id - b.id
  const porDesde = (a: CaminhaoM, b: CaminhaoM) => +(a.statusDesde ?? 0) - +(b.statusDesde ?? 0) || a.id - b.id
  // Cada triagem tem a própria grade (terminais que dividem a triagem dividem a grade): em atendimento, liberados, aguardando
  const NA_TRIAGEM = ['em_triagem', 'triado', 'no_patio']
  const naTriagem = new Map<string, { base: Ponto; cams: CaminhaoM[] }>()
  for (const c of m.caminhoes) {
    const tri = m.terminais.get(c.terminalId)?.triagem
    if (!tri || !NA_TRIAGEM.includes(c.status) || c.progressoRota < 1) continue
    const k = `${tri.lat},${tri.lng}`
    if (!naTriagem.has(k)) naTriagem.set(k, { base: tri, cams: [] })
    naTriagem.get(k)!.cams.push(c)
  }
  for (const { base, cams } of naTriagem.values())
    cams.sort((a, b) => NA_TRIAGEM.indexOf(a.status) - NA_TRIAGEM.indexOf(b.status) || porChegada(a, b)).forEach((c, i) => colocar(c, vaga(base, i, 8, 35, 50)))

  for (const t of m.terminais.values()) {
    const doTerminal = m.caminhoes.filter((c) => c.terminalId === t.id)
    doTerminal.filter((c) => c.status === 'descarregando').sort(porDesde).forEach((c, i) => colocar(c, vaga(t, i % BERCOS_DESCARGA, BERCOS_DESCARGA, 60, 0)))
    // sem rota não há volta: fica na saída do terminal. Quem voltou fica numa grade no fim da volta (garagem/origem)
    const saida = { lat: t.lat - 250 / 110_574, lng: t.lng }
    doTerminal.filter((c) => c.status === 'concluido' && !c.rota).sort(porDesde).forEach((c, i) => colocar(c, vaga(saida, i, 8, 35, 50)))
    const estacionados = new Map<string, { base: Ponto; cams: CaminhaoM[] }>()
    for (const c of doTerminal) {
      const volta = c.status === 'concluido' && rotaDeVolta(c, t)
      if (!volta) continue
      const [lat, lng] = volta.poly[volta.poly.length - 1]
      const k = `${lat},${lng}`
      if (!estacionados.has(k)) estacionados.set(k, { base: { lat, lng }, cams: [] })
      estacionados.get(k)!.cams.push(c)
    }
    for (const { base, cams } of estacionados.values()) cams.sort(porDesde).forEach((c, i) => colocar(c, vaga(base, i, 6, 35, 45)))
  }
}
