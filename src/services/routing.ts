import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { LIMITE_ECONOMICO, LIMITE_TOMTOM, RAIO_CERCA_KM, ROTAS_PROVEDOR, TOMTOM_API_KEY } from '../config'
import { TERMINAL_SEED, TRIAGEM_SEED } from '../dados-seed'
import { prisma } from '../db'
import { acumulado, addMin, buscarJson, distanciaALinhaKm, distKm, type LatLng, MIN, type Ponto, pt, simplificarIdx } from '../util'

export type Provedor = 'tomtom' | 'osrm' | 'demo'
export type Cor = 'verde' | 'amarelo' | 'vermelho'
/** Trecho da polyline (vértices i0..i1) colorido pela velocidade. */
export type Trecho = { i0: number; i1: number; cor: Cor }

export type RotaCalculada = {
  provedor: Provedor
  semTransito: boolean // OSRM não conhece trânsito: a tela mostra o selo "estimativa sem trânsito"
  distanciaKm: number
  tempoSemTransitoMin: number
  tempoComTransitoMin: number
  atrasoTransitoMin: number
  partidaCalculada: Date
  chegadaPrevista: Date
  polyline: LatLng[]
  trechos: Trecho[]
  ondeAtraso: string[]
}

/** Rota sem trânsito, com as faixas de vértices do trecho crítico da BR-280 e do trecho urbano de Araquari. */
export type RotaBase = {
  origem: Ponto
  destino: Ponto
  distanciaKm: number
  duracaoMin: number
  polyline: LatLng[]
  br280: [number, number][]
  araquari: [number, number][]
}

type ArquivoDemo = { geradoEm: string; br280: LatLng[]; patioTerminal: LatLng[]; rotas: RotaBase[] }

export const ARQUIVO_DEMO = fileURLToPath(new URL('../../data/rotas-demo.json', import.meta.url))

/** Interface única: todo o sistema calcula rotas por aqui, e o provedor pode mudar sem mexer no resto. */
interface Adaptador {
  nome: Provedor
  calcular(origem: Ponto, destino: Ponto, chegada: Date): Promise<RotaCalculada>
}

// ---------- OSRM (público, sem trânsito) ----------

const arred = (n: number) => Math.round(n * 1e5) / 1e5

/** Faixas [i0, i1] de vértices em que os segmentos marcados são consecutivos (flags[j] = segmento j-1 → j). */
export function faixas(flags: boolean[]): [number, number][] {
  const out: [number, number][] = []
  for (let j = 1; j < flags.length; j++) {
    if (!flags[j]) continue
    const ult = out[out.length - 1]
    if (ult && ult[1] === j - 1) ult[1] = j
    else out.push([j - 1, j])
  }
  return out
}

/** Busca no OSRM e devolve a polyline simplificada com as faixas em que a via é a BR-280. */
export async function buscarRotaOsrm(origem: Ponto, destino: Ponto) {
  const url =
    `https://router.project-osrm.org/route/v1/driving/${origem.lng},${origem.lat};${destino.lng},${destino.lat}` +
    '?overview=false&steps=true&geometries=geojson'
  const j = await buscarJson(url, 20_000)
  if (j.code !== 'Ok' || !j.routes?.length) throw new Error(`OSRM respondeu ${j.code}`)
  const r = j.routes[0]
  const pts: LatLng[] = []
  const naBr: boolean[] = [] // naBr[i]: o segmento (i-1 → i) está na BR-280
  for (const s of r.legs.flatMap((l: { steps: unknown[] }) => l.steps) as { ref?: string; name?: string; geometry: { coordinates: [number, number][] } }[]) {
    const br = /\bBR[- ]?280\b/.test(`${s.ref ?? ''} ${s.name ?? ''}`)
    s.geometry.coordinates.forEach(([lng, lat], k) => {
      if (k === 0 && pts.length) return // o primeiro ponto do passo repete o último do anterior
      pts.push([arred(lat), arred(lng)])
      naBr.push(br && pts.length > 1)
    })
  }
  // 2 m: mantém o desenho das rotatórias e curvas (com 15 m uma rotatória de 30 m virava um quadrado)
  const idx = simplificarIdx(pts, 0.002)
  // Segmento simplificado j cobre os originais idx[j-1]+1..idx[j]: é BR-280 se a maioria deles for
  const flags = idx.map((b, j) => {
    if (!j) return false
    let n = 0
    for (let k = idx[j - 1] + 1; k <= b; k++) n += naBr[k] ? 1 : 0
    return n * 2 >= b - idx[j - 1]
  })
  return {
    origem,
    destino,
    distanciaKm: r.distance / 1000,
    duracaoMin: r.duration / 60,
    polyline: idx.map((i) => pts[i]),
    faixasBr280: faixas(flags),
  }
}

/** Marca o trecho crítico (a BR-280 perto do porto, dada pela linha `br280`) e o trecho urbano de Araquari. */
export function marcarTrechos(r: Awaited<ReturnType<typeof buscarRotaOsrm>>, br280: LatLng[], araquari: Ponto): RotaBase {
  const naBr = new Array<boolean>(r.polyline.length).fill(false)
  for (const [i0, i1] of r.faixasBr280) for (let j = i0 + 1; j <= i1; j++) naBr[j] = true
  const meio = (j: number): LatLng => [(r.polyline[j - 1][0] + r.polyline[j][0]) / 2, (r.polyline[j - 1][1] + r.polyline[j][1]) / 2]
  const critico = naBr.map((b, j) => b && j > 0 && distanciaALinhaKm(meio(j), br280) < 0.3)
  return {
    origem: r.origem,
    destino: r.destino,
    distanciaKm: r.distanciaKm,
    duracaoMin: r.duracaoMin,
    polyline: r.polyline,
    br280: faixas(critico),
    araquari: faixas(critico.map((b, j) => b && distKm(pt(meio(j)), araquari) < 2.5)),
  }
}

const cacheOsrm = new Map<string, Promise<Awaited<ReturnType<typeof buscarRotaOsrm>>>>()
const chave = (o: Ponto, d: Ponto) => `${o.lat.toFixed(3)},${o.lng.toFixed(3)}>${d.lat.toFixed(3)},${d.lng.toFixed(3)}`

async function contarUso(provedor: Provedor) {
  const data = new Date().toISOString().slice(0, 10) // cota diária do provedor: dia real, não o simulado
  await prisma.usoApi.upsert({
    where: { data_provedor: { data, provedor } },
    create: { data, provedor, requisicoes: 1 },
    update: { requisicoes: { increment: 1 } },
  })
}

const OsrmAdapter: Adaptador = {
  nome: 'osrm',
  async calcular(origem, destino, chegada) {
    const k = chave(origem, destino)
    if (!cacheOsrm.has(k)) {
      const p = buscarRotaOsrm(origem, destino)
      cacheOsrm.set(k, p)
      p.then(() => contarUso('osrm')).catch(() => cacheOsrm.delete(k))
    }
    const r = await cacheOsrm.get(k)!
    return {
      provedor: 'osrm',
      semTransito: true,
      distanciaKm: r.distanciaKm,
      tempoSemTransitoMin: r.duracaoMin,
      tempoComTransitoMin: r.duracaoMin,
      atrasoTransitoMin: 0,
      partidaCalculada: addMin(chegada, -r.duracaoMin),
      chegadaPrevista: chegada,
      polyline: r.polyline,
      trechos: [],
      ondeAtraso: [],
    }
  },
}

// ---------- TomTom (rota de caminhão com o trânsito previsto para o horário da chegada) ----------
// shortcut: testado só com respostas no formato da documentação (sem chave real no projeto); conferir ao configurar.

/** Caminhão padrão do seed (Caminhao.pesoKg/comprimentoM): bitrem carregado de 57 t e 19,8 m. */
const CAMINHAO = { pesoKg: 57000, comprimentoM: 19.8 }

/** Horário de São Paulo com fuso explícito, como a TomTom pede (2026-11-18T10:00:00-03:00). */
const horaSP = (d: Date) => `${d.toLocaleString('sv-SE', { timeZone: 'America/Sao_Paulo' }).replace(' ', 'T')}-03:00`

/**
 * Horário que a TomTom usa para o trânsito. Chegada futura (sair agora, amanhã às 14h…): ela mesma, e a TomTom junta o
 * trânsito ao vivo com a previsão daquele horário. Chegada que já passou no relógio real (o dia simulado ficou para trás):
 * o mesmo dia da semana e hora na semana que vem, para valer o padrão de trânsito daquele horário (ela recusa o passado).
 */
export function horarioDoTransito(chegada: Date, agora = new Date()) {
  let alvo = chegada
  while (+alvo <= +agora + 5 * MIN) alvo = addMin(alvo, 7 * 1440)
  return alvo
}

/** URL do calculateRoute: caminhão, trânsito e chegada (arriveAt) no horário de horarioDoTransito. */
export function urlTomTom(origem: Ponto, destino: Ponto, chegada: Date, chave: string, agora = new Date()) {
  const p = new URLSearchParams({
    key: chave,
    travelMode: 'truck',
    vehicleCommercial: 'true',
    vehicleWeight: String(CAMINHAO.pesoKg),
    vehicleLength: String(CAMINHAO.comprimentoM),
    traffic: 'true',
    routeType: 'fastest',
    computeTravelTimeFor: 'all',
    sectionType: 'traffic',
  })
  p.set('arriveAt', horaSP(horarioDoTransito(chegada, agora)))
  return `https://api.tomtom.com/routing/1/calculateRoute/${origem.lat},${origem.lng}:${destino.lat},${destino.lng}/json?${p}`
}

type RespostaTomTom = {
  routes?: {
    summary: { lengthInMeters: number; travelTimeInSeconds: number; trafficDelayInSeconds: number; noTrafficTravelTimeInSeconds?: number }
    legs: { points: { latitude: number; longitude: number }[] }[]
    sections?: { sectionType: string; startPointIndex: number; endPointIndex: number; magnitudeOfDelay?: number; simpleCategory?: string }[]
  }[]
}

/** Converte a resposta da TomTom: polyline simplificada (2 m) e as seções de trânsito remapeadas para ela, coloridas. */
export function lerRespostaTomTom(j: RespostaTomTom, chegada: Date, br280: LatLng[] = []): RotaCalculada {
  const rota = j.routes?.[0]
  if (!rota) throw new Error('TomTom não devolveu rota')
  const s = rota.summary
  const pts = rota.legs.flatMap((l) => l.points.map((p): LatLng => [p.latitude, p.longitude]))
  const idx = simplificarIdx(pts, 0.002)
  // índice original → simplificado: o início recua para o vértice mantido anterior, o fim avança para o seguinte
  const antes = (i: number) => {
    let k = 0
    while (k + 1 < idx.length && idx[k + 1] <= i) k++
    return k
  }
  const depois = (i: number) => {
    const k = idx.findIndex((x) => x >= i)
    return k < 0 ? idx.length - 1 : k
  }
  const trechos: Trecho[] = []
  const onde = new Set<string>()
  for (const sec of rota.sections ?? []) {
    if (sec.sectionType !== 'TRAFFIC') continue
    const i0 = antes(sec.startPointIndex)
    const i1 = Math.max(i0 + 1, depois(sec.endPointIndex))
    const forte = (sec.magnitudeOfDelay ?? 0) >= 3 || sec.simpleCategory === 'JAM' || sec.simpleCategory === 'ROAD_CLOSURE'
    trechos.push({ i0, i1: Math.min(i1, idx.length - 1), cor: forte ? 'vermelho' : 'amarelo' })
    const meio = pts[Math.round((sec.startPointIndex + sec.endPointIndex) / 2)]
    onde.add(meio && br280.length > 1 && distanciaALinhaKm(meio, br280) < 0.3 ? 'BR-280' : 'no caminho')
  }
  const com = s.travelTimeInSeconds / 60
  const sem = (s.noTrafficTravelTimeInSeconds ?? s.travelTimeInSeconds - s.trafficDelayInSeconds) / 60
  return {
    provedor: 'tomtom',
    semTransito: false,
    distanciaKm: s.lengthInMeters / 1000,
    tempoSemTransitoMin: sem,
    tempoComTransitoMin: com,
    // o trânsito previsto pelo horário vem embutido no tempo total (trafficDelay só conta a lentidão ao vivo)
    atrasoTransitoMin: Math.max(s.trafficDelayInSeconds / 60, com - sem),
    partidaCalculada: addMin(chegada, -com),
    chegadaPrevista: chegada,
    polyline: idx.map((i) => pts[i]),
    trechos,
    ondeAtraso: [...onde],
  }
}

async function usoHoje(provedor: Provedor) {
  const u = await prisma.usoApi.findUnique({ where: { data_provedor: { data: new Date().toISOString().slice(0, 10), provedor } } })
  return u?.requisicoes ?? 0
}

// Cache por (origem, destino, faixa de 15 min da chegada): 10 min de validade; no modo econômico, 30 min
const cacheTomTom = new Map<string, { em: number; r: RotaCalculada }>()

const TomTomAdapter: Adaptador = {
  nome: 'tomtom',
  async calcular(origem, destino, chegada) {
    const uso = await usoHoje('tomtom')
    if (uso >= LIMITE_TOMTOM) throw new Error(`cota diária quase no fim (${uso} rotas hoje): usando o OSRM`)
    const k = `${chave(origem, destino)}@${Math.floor(+chegada / (15 * MIN))}`
    const validade = (uso >= LIMITE_ECONOMICO ? 30 : 10) * MIN
    const guardada = cacheTomTom.get(k)
    if (guardada && Date.now() - guardada.em < validade) return { ...guardada.r, partidaCalculada: addMin(chegada, -guardada.r.tempoComTransitoMin), chegadaPrevista: chegada }
    const r = lerRespostaTomTom((await buscarJson(urlTomTom(origem, destino, chegada, TOMTOM_API_KEY), 15_000)) as RespostaTomTom, chegada, linhaBr280())
    await contarUso('tomtom')
    cacheTomTom.set(k, { em: Date.now(), r })
    return r
  },
}

// ---------- Demo (rotas salvas + trânsito simulado, funciona sem internet) ----------

/** Trânsito simulado do prompt: +20 min na BR-280 das 17h às 19h e +10 min em Araquari das 7h às 9h. */
export const TRANSITO_SIMULADO = [
  { trecho: 'br280', deH: 17, ateH: 19, atrasoMin: 20, cor: 'vermelho', onde: 'BR-280' },
  { trecho: 'araquari', deH: 7, ateH: 9, atrasoMin: 10, cor: 'amarelo', onde: 'Araquari' },
] as const

let demo: ArquivoDemo | null | undefined
export function arquivoDemo() {
  if (demo === undefined) demo = existsSync(ARQUIVO_DEMO) ? (JSON.parse(readFileSync(ARQUIVO_DEMO, 'utf8')) as ArquivoDemo) : null
  return demo
}

/** Aplica o trânsito simulado: o atraso de cada trecho conta se o caminhão passa por ele no horário de pico. */
export function aplicarTransitoSimulado(base: RotaBase, chegada: Date): RotaCalculada {
  const acc = acumulado(base.polyline)
  const total = acc[acc.length - 1] || 1
  const partidaLivre = addMin(chegada, -base.duracaoMin)
  let atraso = 0
  const trechos: Trecho[] = []
  const ondeAtraso: string[] = []
  for (const regra of TRANSITO_SIMULADO) {
    const atingidas = base[regra.trecho].filter(([i0, i1]) => {
      const passa = addMin(partidaLivre, (base.duracaoMin * acc[Math.round((i0 + i1) / 2)]) / total)
      const h = passa.getHours() + passa.getMinutes() / 60
      return h >= regra.deH && h < regra.ateH
    })
    if (!atingidas.length) continue
    atraso += regra.atrasoMin
    ondeAtraso.push(regra.onde)
    trechos.push(...atingidas.map(([i0, i1]) => ({ i0, i1, cor: regra.cor })))
  }
  return {
    provedor: 'demo',
    semTransito: false,
    distanciaKm: base.distanciaKm,
    tempoSemTransitoMin: base.duracaoMin,
    tempoComTransitoMin: base.duracaoMin + atraso,
    atrasoTransitoMin: atraso,
    partidaCalculada: addMin(chegada, -(base.duracaoMin + atraso)),
    chegadaPrevista: chegada,
    polyline: base.polyline,
    trechos,
    ondeAtraso,
  }
}

const DemoAdapter: Adaptador = {
  nome: 'demo',
  async calcular(origem, destino, chegada) {
    const arq = arquivoDemo()
    if (!arq) throw new Error('Sem rotas demo: rode "npm run gerar-rotas-demo" com internet')
    const base = arq.rotas
      .filter((r) => distKm(r.destino, destino) < 1)
      .sort((a, b) => distKm(a.origem, origem) - distKm(b.origem, origem))[0]
    if (!base || distKm(base.origem, origem) > 5) throw new Error('Origem fora das rotas demo')
    return aplicarTransitoSimulado(base, chegada)
  },
}

// ---------- Escolha do provedor ----------

let ultimo: Provedor = ROTAS_PROVEDOR === 'demo' ? 'demo' : TOMTOM_API_KEY ? 'tomtom' : 'osrm'
export const provedorAtivo = () => ({ provedor: ultimo, semTransito: ultimo === 'osrm', tomtom: !!TOMTOM_API_KEY })

/**
 * Rota para chegar ao destino às `chegada`. Ordem: TomTom (com TOMTOM_API_KEY: caminhão e trânsito previsto) →
 * OSRM ao vivo (sem trânsito) → rotas demo (reserva sem internet). ROTAS_PROVEDOR=demo força só a demo.
 */
export async function calcularRota(origem: Ponto, destino: Ponto, chegada: Date): Promise<RotaCalculada> {
  const ordem = ROTAS_PROVEDOR === 'demo' ? [DemoAdapter] : [...(TOMTOM_API_KEY ? [TomTomAdapter] : []), OsrmAdapter, DemoAdapter]
  let erro: unknown
  for (const a of ordem) {
    try {
      const r = await a.calcular(origem, destino, chegada)
      ultimo = a.nome
      return r
    } catch (e) {
      erro = e
      console.warn(`[rotas] ${a.nome} falhou: ${(e as Error).message}`)
    }
  }
  throw erro
}

/** Trecho crítico da BR-280 (destaque no mapa e base da fila "sem sistema"). */
export const linhaBr280 = (): LatLng[] => arquivoDemo()?.br280 ?? []

// ---------- Triagem → terminal e trajeto completo ----------

/** Triagem do terminal. Sem triagem cadastrada, a cerca e a espera ficam no próprio terminal (rota direta). */
export function triagemDo(t: { lat: number; lng: number; triagem: { lat: number; lng: number; raioKm: number } | null }) {
  const triagem = t.triagem ? { lat: t.triagem.lat, lng: t.triagem.lng, raioKm: t.triagem.raioKm } : { lat: t.lat, lng: t.lng, raioKm: RAIO_CERCA_KM }
  return { triagem, caminhoTriagem: caminhoTriagemTerminal(triagem, t) }
}

const caminhos = new Map<string, LatLng[]>()
const buscando = new Set<string>()

/**
 * Caminho da triagem até o terminal (quando o caminhão é chamado). Síncrono, porque o laço roda a cada segundo:
 * a dupla do seed usa o caminho salvo nas rotas demo; outra dupla começa em linha reta e troca pelo caminho do
 * OSRM quando ele responder (uma busca por dupla, guardada em memória).
 */
export function caminhoTriagemTerminal(tri: Ponto, term: Ponto): LatLng[] {
  const k = chave(tri, term)
  const pronto = caminhos.get(k)
  if (pronto) return pronto
  // a dupla do seed tem o caminho salvo nas rotas demo: serve enquanto o OSRM (mais detalhado) não responde
  const demo = arquivoDemo()?.patioTerminal
  const doSeed = !!demo && distKm(tri, TRIAGEM_SEED) < 0.2 && distKm(term, TERMINAL_SEED) < 0.2
  if (ROTAS_PROVEDOR === 'demo' && doSeed) {
    caminhos.set(k, demo!)
    return demo!
  }
  if (ROTAS_PROVEDOR !== 'demo' && !buscando.has(k)) {
    buscando.add(k)
    buscarRotaOsrm(tri, term)
      .then((r) => caminhos.set(k, r.polyline))
      .catch((e) => console.warn(`[rotas] triagem → terminal pelo OSRM falhou: ${(e as Error).message}`))
  }
  if (doSeed) return demo!
  return [
    [tri.lat, tri.lng],
    [term.lat, term.lng],
  ]
}

/**
 * Trajeto completo do caminhão: posição → triagem (com trânsito, para chegar às `chegada`) → terminal.
 * O segundo trecho começa quando o caminhão é chamado no pátio; aqui ele sai logo depois de chegar.
 */
export async function trajetoCompleto(origem: Ponto, triagem: Ponto, terminal: Ponto, chegada: Date) {
  const ate = await calcularRota(origem, triagem, chegada)
  const depois = await calcularRota(triagem, terminal, addMin(chegada, 30)).catch(() => null)
  const linha = depois?.polyline ?? caminhoTriagemTerminal(triagem, terminal)
  return {
    provedor: ate.provedor,
    trechos: [
      { de: 'origem', ate: 'triagem', distanciaKm: ate.distanciaKm, tempoMin: ate.tempoComTransitoMin, atrasoTransitoMin: ate.atrasoTransitoMin, polyline: ate.polyline },
      {
        de: 'triagem',
        ate: 'terminal',
        distanciaKm: depois?.distanciaKm ?? distKm(triagem, terminal),
        tempoMin: depois?.tempoComTransitoMin ?? null,
        atrasoTransitoMin: depois?.atrasoTransitoMin ?? 0,
        polyline: linha,
      },
    ],
    saidaSugerida: ate.partidaCalculada,
    chegadaTriagem: ate.chegadaPrevista,
  }
}
