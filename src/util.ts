export type LatLng = [number, number]
export type Ponto = { lat: number; lng: number }

export const MIN = 60_000

export const addMin = (d: Date, m: number) => new Date(d.getTime() + m * MIN)
export const diffMin = (a: Date, b: Date) => (a.getTime() - b.getTime()) / MIN
export const hhmm = (d: Date) => d.toTimeString().slice(0, 5) // processo roda em America/Sao_Paulo
export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

export function hojeAs(h: number, m = 0) {
  const d = new Date()
  d.setHours(h, m, 0, 0)
  return d
}

export function proximaHoraCheia(d: Date) {
  const x = new Date(d)
  x.setMinutes(0, 0, 0)
  if (x < d) x.setHours(x.getHours() + 1)
  return x
}

const LETRAS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789' // sem 0/O/1/I para não confundir na guarita
/** Código fixo do pedido (carga de um cliente num navio): o mesmo a cada dia simulado, para o cliente seguir usando. */
export function codigoDoPedido(navio: string, empresa: string) {
  let h = 2166136261 // FNV-1a
  for (const ch of `${navio}|${empresa}`) h = Math.imul(h ^ ch.codePointAt(0)!, 16777619) >>> 0
  return `PED-${Array.from({ length: 5 }, (_, i) => LETRAS[(h >>> (i * 6)) % LETRAS.length]).join('')}`
}

export const novoCodigo = () => Array.from({ length: 6 }, () => LETRAS[Math.floor(Math.random() * LETRAS.length)]).join('')

const rad = (g: number) => (g * Math.PI) / 180

export function distKm(a: Ponto, b: Ponto) {
  const dLat = rad(b.lat - a.lat)
  const dLng = rad(b.lng - a.lng)
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2
  return 12742 * Math.asin(Math.sqrt(h))
}

export const pt = ([lat, lng]: LatLng): Ponto => ({ lat, lng })

export function rumo(a: LatLng, b: LatLng) {
  const y = Math.sin(rad(b[1] - a[1])) * Math.cos(rad(b[0]))
  const x = Math.cos(rad(a[0])) * Math.sin(rad(b[0])) - Math.sin(rad(a[0])) * Math.cos(rad(b[0])) * Math.cos(rad(b[1] - a[1]))
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360
}

/** Distâncias acumuladas (km) de cada vértice da polyline. */
export function acumulado(poly: LatLng[]) {
  const acc = [0]
  for (let i = 1; i < poly.length; i++) acc.push(acc[i - 1] + distKm(pt(poly[i - 1]), pt(poly[i])))
  return acc
}

/** Posição e rumo a uma fração (0..1) do comprimento da rota. */
export function pontoNaRota(poly: LatLng[], acc: number[], fracao: number): { pos: LatLng; heading: number } {
  if (poly.length < 2) return { pos: poly[0], heading: 0 }
  const alvo = Math.min(1, Math.max(0, fracao)) * acc[acc.length - 1]
  let i = 1
  while (i < acc.length - 1 && acc[i] < alvo) i++
  const seg = acc[i] - acc[i - 1] || 1
  const t = Math.min(1, Math.max(0, (alvo - acc[i - 1]) / seg))
  const a = poly[i - 1]
  const b = poly[i]
  return { pos: [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t], heading: rumo(a, b) }
}

/** Distância (km) de um ponto até a linha mais próxima de uma polyline (projeção plana local). */
export function distanciaALinhaKm(p: LatLng, linha: LatLng[]) {
  const k = Math.cos(rad(p[0])) * 111.32
  const xy = ([la, lo]: LatLng) => [lo * k, la * 110.57]
  const [px, py] = xy(p)
  let min = Infinity
  for (let i = 1; i < linha.length; i++) {
    const [x1, y1] = xy(linha[i - 1])
    const [x2, y2] = xy(linha[i])
    const dx = x2 - x1
    const dy = y2 - y1
    const l2 = dx * dx + dy * dy
    const t = l2 ? Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / l2)) : 0
    min = Math.min(min, Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy)))
  }
  return min
}

/** Douglas-Peucker: índices dos vértices mantidos (para remapear trechos de trânsito). */
export function simplificarIdx(pts: LatLng[], tolKm = 0.015): number[] {
  if (pts.length < 3) return pts.map((_, i) => i)
  const k = Math.cos(rad(pts[0][0])) * 111.32
  const xy = pts.map(([la, lo]) => [lo * k, la * 110.57])
  const manter = new Uint8Array(pts.length)
  manter[0] = manter[pts.length - 1] = 1
  const pilha: [number, number][] = [[0, pts.length - 1]]
  while (pilha.length) {
    const [i, j] = pilha.pop()!
    const [x1, y1] = xy[i]
    const dx = xy[j][0] - x1
    const dy = xy[j][1] - y1
    const l2 = dx * dx + dy * dy
    let max = 0
    let idx = -1
    for (let m = i + 1; m < j; m++) {
      const t = l2 ? Math.max(0, Math.min(1, ((xy[m][0] - x1) * dx + (xy[m][1] - y1) * dy) / l2)) : 0
      const d = Math.hypot(xy[m][0] - (x1 + t * dx), xy[m][1] - (y1 + t * dy))
      if (d > max) {
        max = d
        idx = m
      }
    }
    if (max > tolKm) {
      manter[idx] = 1
      pilha.push([i, idx], [idx, j])
    }
  }
  return pts.flatMap((_, i) => (manter[i] ? [i] : []))
}

export const simplificar = (pts: LatLng[], tolKm?: number) => simplificarIdx(pts, tolKm).map((i) => pts[i])

/** Executa no máximo `n` promessas ao mesmo tempo (para não estourar APIs externas). */
export async function emLotes<T, R>(itens: T[], n: number, fn: (t: T) => Promise<R>): Promise<R[]> {
  const out: R[] = []
  for (let i = 0; i < itens.length; i += n) out.push(...(await Promise.all(itens.slice(i, i + n).map(fn))))
  return out
}

export async function buscarJson(url: string, ms = 10_000, init: RequestInit = {}) {
  const r = await fetch(url, { ...init, signal: AbortSignal.timeout(ms) })
  if (!r.ok) throw new Error(`HTTP ${r.status} em ${new URL(url).host}`)
  return r.json()
}

export const erroHttp = (status: number, mensagem: string) => Object.assign(new Error(mensagem), { status })
