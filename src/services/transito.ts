import { TOMTOM_API_KEY } from '../config'
import { buscarJson } from '../util'

// shortcut: nada aqui foi testado com chave real (o projeto ainda não tem TOMTOM_API_KEY); conferir ao configurar.

/** BR-101 / BR-280 / SC-415 entre Joinville e São Francisco do Sul (lng/lat mín., lng/lat máx.) */
const BBOX = [-49.1, -26.6, -48.5, -26.1]

export type Incidente = { lat: number; lng: number; descricao: string; atrasoMin: number; via: string }
let cache: { em: number; dados: Incidente[] } | null = null

type IncidenteTomTom = {
  geometry: { type: string; coordinates: number[] | number[][] }
  properties: { events?: { description?: string }[]; delay?: number; roadNumbers?: string[] }
}

/** Incidentes de trânsito da TomTom na região do porto, com cache de 5 min. Sem chave: lista vazia. */
export async function incidentes(): Promise<Incidente[]> {
  if (!TOMTOM_API_KEY) return []
  if (cache && Date.now() - cache.em < 5 * 60_000) return cache.dados
  const campos = '{incidents{geometry{type,coordinates},properties{events{description},delay,roadNumbers}}}'
  const url =
    `https://api.tomtom.com/traffic/services/5/incidentDetails?key=${encodeURIComponent(TOMTOM_API_KEY)}` +
    `&bbox=${BBOX.join(',')}&fields=${encodeURIComponent(campos)}&language=pt-BR&timeValidityFilter=present`
  try {
    const j = (await buscarJson(url)) as { incidents?: IncidenteTomTom[] }
    const dados = (j.incidents ?? []).map((i) => {
      const c = (i.geometry.type === 'Point' ? i.geometry.coordinates : (i.geometry.coordinates as number[][])[0]) as number[]
      return {
        lng: c[0],
        lat: c[1],
        descricao: i.properties.events?.[0]?.description ?? 'Incidente',
        atrasoMin: Math.round((i.properties.delay ?? 0) / 60),
        via: (i.properties.roadNumbers ?? []).join(', '),
      }
    })
    cache = { em: Date.now(), dados }
    return dados
  } catch (e) {
    console.warn('[trânsito] incidentes TomTom falharam:', (e as Error).message)
    return cache?.dados ?? []
  }
}

/** Tile de fluxo de trânsito da TomTom. O backend faz o proxy para a chave nunca ir ao navegador. */
export async function tileTransito(z: number, x: number, y: number) {
  if (!TOMTOM_API_KEY) return null
  const url = `https://api.tomtom.com/traffic/map/4/tile/flow/relative0/${z}/${x}/${y}.png?key=${encodeURIComponent(TOMTOM_API_KEY)}&tileSize=256`
  return fetch(url, { signal: AbortSignal.timeout(10_000) })
}
