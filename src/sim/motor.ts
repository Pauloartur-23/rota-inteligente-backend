// Motor da simulação: um passo = 1 minuto simulado. Puro (sem banco), para testar e para avançar vários minutos de uma vez.
import { ATENDIMENTOS_TRIAGEM_PADRAO, BERCOS_DESCARGA, MIN_CHAMADO_ATE_DESCARGA, PATIO, RAIO_CERCA_KM, TOLERANCIA_MIN } from '../config'
import { acumulado, addMin, diffMin, distKm, hhmm, type LatLng, type Ponto, pontoNaRota, pt, rumo } from '../util'

export type RotaM = { poly: LatLng[]; acc: number[]; duracaoMin: number }
export type CotaM = { id: number; navioId: number; janelaInicio: Date; janelaFim: Date; horaSaidaSugerida: Date | null; status: string }
export type CaminhaoM = {
  id: number
  placa: string
  empresaId: number
  terminalId: number
  triagemId: number | null
  vagaTriagem: number | null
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
  cota: CotaM | null
  rota: RotaM | null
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
}
export const ESTADOS_VAGA = ['disponivel', 'pausada', 'indisponivel'] as const
export type EstadoVaga = (typeof ESTADOS_VAGA)[number]
/** Estado de cada vaga de atendimento (o que não foi marcado está disponível). */
export function lerVagas(json: string, n: number): EstadoVaga[] {
  const lidas = JSON.parse(json) as EstadoVaga[]
  return Array.from({ length: n }, (_, i) => (ESTADOS_VAGA.includes(lidas[i]) ? lidas[i] : 'disponivel'))
}
export type TriagemM = { id: number; nome: string; lat: number; lng: number; raioKm: number; vagas: EstadoVaga[] }
export type Mundo = { terminais: Map<number, TerminalM>; triagens: Map<number, TriagemM>; caminhoes: CaminhaoM[]; patioTerminal: LatLng[] }
export type Saida = {
  eventos: { tipo: string; descricao: string; refs: Record<string, unknown> }[]
  concluidos: { navioId: number; empresaId: number; toneladas: number }[]
}

const EM_VIAGEM = ['a_caminho', 'atrasado']
/** Caminhão sem triagem cadastrada (banco antigo) cai no pátio padrão do Rocio Grande. */
const TRIAGEM_PADRAO: TriagemM = { id: 0, ...PATIO, raioKm: RAIO_CERCA_KM, vagas: Array(ATENDIMENTOS_TRIAGEM_PADRAO).fill('disponivel') }
export const triagemDe = (m: Mundo, c: CaminhaoM) => (c.triagemId !== null && m.triagens.get(c.triagemId)) || TRIAGEM_PADRAO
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

let accPatioTerminal: { poly: LatLng[]; acc: number[] } | null = null
const accDe = (poly: LatLng[]) => {
  if (accPatioTerminal?.poly !== poly) accPatioTerminal = { poly, acc: acumulado(poly) }
  return accPatioTerminal.acc
}

const porChegada = (a: CaminhaoM, b: CaminhaoM) => +(a.horaChegadaPatio ?? 0) - +(b.horaChegadaPatio ?? 0) || a.id - b.id
const porDesde = (a: CaminhaoM, b: CaminhaoM) => +(a.statusDesde ?? 0) - +(b.statusDesde ?? 0) || a.id - b.id
const NA_TRIAGEM = ['em_triagem', 'triado', 'no_patio'] // ordem das vagas no pátio: atendimento, liberados, fila

export function passo(m: Mundo, agora: Date, s: Saida) {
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
    const tr = triagemDe(m, c)
    if (EM_VIAGEM.includes(c.status) && distKm({ lat: c.posLat, lng: c.posLng }, tr) <= tr.raioKm) {
      mudar(c, 'no_patio', agora) // cerca virtual da triagem: entra na fila dela
      c.horaChegadaPatio = agora
    }
    if (c.status === 'a_caminho' && c.cota && c.rota) {
      const eta = addMin(agora, (1 - c.progressoRota) * c.rota.duracaoMin)
      if (eta > c.cota.janelaFim) mudar(c, 'atrasado', agora)
    }
    if (c.cota && [...NA_ORIGEM, ...EM_VIAGEM].includes(c.status) && agora > addMin(c.cota.janelaFim, TOLERANCIA_MIN)) {
      mudar(c, 'perdeu_vaga', agora)
      c.cota.status = 'expirada'
      s.eventos.push({ tipo: 'perdeu_vaga', descricao: `${c.placa} perdeu a vaga da janela das ${hhmm(c.cota.janelaInicio)}.`, refs: { caminhaoId: c.id } })
    }
  }

  // Triagem: o primeiro da fila ocupa uma vaga disponível e livre; só o operador libera (POST /triagens/:id/liberar)
  for (const tr of new Set(m.caminhoes.map((c) => triagemDe(m, c)))) {
    const daTriagem = m.caminhoes.filter((c) => triagemDe(m, c) === tr)
    const ocupadas = new Set(daTriagem.filter((c) => c.status === 'em_triagem').map((c) => c.vagaTriagem))
    const livres = tr.vagas.flatMap((e, i) => (e === 'disponivel' && !ocupadas.has(i) ? [i] : []))
    for (const c of daTriagem.filter((c) => c.status === 'no_patio' && c.progressoRota >= 1).sort(porChegada)) {
      const vaga = livres.shift()
      if (vaga === undefined) break
      mudar(c, 'em_triagem', agora)
      c.vagaTriagem = vaga
    }
  }

  const accPT = accDe(m.patioTerminal)
  for (const t of m.terminais.values()) {
    const doTerminal = m.caminhoes.filter((c) => c.terminalId === t.id)
    for (const c of doTerminal) {
      if (c.status === 'chamado' && c.statusDesde) {
        const f = diffMin(agora, c.statusDesde) / MIN_CHAMADO_ATE_DESCARGA
        if (f >= 1) mudar(c, 'descarregando', agora)
        else {
          const { pos } = pontoNaRota(m.patioTerminal, accPT, f)
          colocar(c, pos)
        }
      } else if (c.status === 'descarregando' && c.statusDesde && diffMin(agora, c.statusDesde) >= minDescarga(t)) {
        mudar(c, 'concluido', agora)
        if (c.cota) {
          c.cota.status = 'usada'
          s.concluidos.push({ navioId: c.cota.navioId, empresaId: c.empresaId, toneladas: c.capacidadeToneladas })
        }
      }
    }
    // Triagem → berço: quem a triagem liberou primeiro é chamado quando um berço libera (terminal pausado não chama ninguém)
    if (t.status !== 'operando') continue
    let livres = BERCOS_DESCARGA - doTerminal.filter((c) => c.status === 'chamado' || c.status === 'descarregando').length
    const fila = doTerminal.filter((c) => c.status === 'triado').sort(porDesde)
    for (const c of fila) {
      if (livres-- <= 0) break
      mudar(c, 'chamado', agora)
      c.esperaPatioMin = c.horaChegadaPatio ? diffMin(agora, c.horaChegadaPatio) : 0
    }
  }

  arrumarParados(m)
}

/** Quem está parado ocupa uma vaga: pátio da empresa, pátio da sua triagem, berço de descarga ou saída do terminal. */
export function arrumarParados(m: Mundo) {
  for (const c of m.caminhoes) if (NA_ORIGEM.includes(c.status)) colocar(c, vaga({ lat: c.origemLat, lng: c.origemLng }, c.ordemFila - 1, 6, 45, 60))

  for (const tr of new Set(m.caminhoes.map((c) => triagemDe(m, c)))) {
    m.caminhoes
      .filter((c) => triagemDe(m, c) === tr && NA_TRIAGEM.includes(c.status) && c.progressoRota >= 1)
      .sort((a, b) => NA_TRIAGEM.indexOf(a.status) - NA_TRIAGEM.indexOf(b.status) || porChegada(a, b))
      .forEach((c, i) => colocar(c, vaga(tr, i, 8, 35, 50)))
  }

  for (const t of m.terminais.values()) {
    const doTerminal = m.caminhoes.filter((c) => c.terminalId === t.id)
    doTerminal.filter((c) => c.status === 'descarregando').sort(porDesde).forEach((c, i) => colocar(c, vaga(t, i % BERCOS_DESCARGA, BERCOS_DESCARGA, 60, 0)))
    const saida = { lat: t.lat - 250 / 110_574, lng: t.lng }
    doTerminal.filter((c) => c.status === 'concluido').sort(porDesde).forEach((c, i) => colocar(c, vaga(saida, i, 8, 35, 50)))
  }
}
