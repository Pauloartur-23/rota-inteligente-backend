import '../tz'
import { describe, expect, it } from 'vitest'
import type { LatLng } from '../util'
import { lerRespostaTomTom, urlTomTom } from './routing'

const O = { lat: -26.3045, lng: -48.8487 } // Joinville
const D = { lat: -26.2725, lng: -48.6415 } // triagem
const agora = new Date('2026-11-18T12:00:00Z') // 09:00 em São Paulo

describe('TomTom: URL do calculateRoute', () => {
  it('pede rota de caminhão com trânsito e chegada futura no fuso de São Paulo', () => {
    const u = new URL(urlTomTom(O, D, new Date('2026-11-18T13:00:00Z'), 'chave secreta', agora))
    expect(u.pathname).toBe('/routing/1/calculateRoute/-26.3045,-48.8487:-26.2725,-48.6415/json')
    const p = u.searchParams
    expect(p.get('key')).toBe('chave secreta')
    expect([p.get('travelMode'), p.get('vehicleCommercial'), p.get('vehicleWeight'), p.get('vehicleLength')]).toEqual(['truck', 'true', '57000', '19.8'])
    expect([p.get('traffic'), p.get('routeType'), p.get('computeTravelTimeFor'), p.get('sectionType')]).toEqual(['true', 'fastest', 'all', 'traffic'])
    expect(p.get('arriveAt')).toBe('2026-11-18T10:00:00-03:00')
  })

  it('chegada que já passou vira o mesmo dia da semana e hora na semana que vem (a TomTom recusa o passado)', () => {
    // 08:00 de quarta (18/11) já passou às 09:00: pede a previsão de quarta que vem, 08:00
    expect(new URL(urlTomTom(O, D, new Date('2026-11-18T11:00:00Z'), 'k', agora)).searchParams.get('arriveAt')).toBe('2026-11-25T08:00:00-03:00')
  })

  it('sair agora usa o trânsito de agora; sair amanhã às 14h usa a previsão de amanhã às 14h', () => {
    const agoraMais1h = new Date(+agora + 60 * 60_000)
    expect(new URL(urlTomTom(O, D, agoraMais1h, 'k', agora)).searchParams.get('arriveAt')).toBe('2026-11-18T10:00:00-03:00')
    expect(new URL(urlTomTom(O, D, new Date('2026-11-19T17:00:00Z'), 'k', agora)).searchParams.get('arriveAt')).toBe('2026-11-19T14:00:00-03:00')
  })
})

describe('TomTom: leitura da resposta', () => {
  // 301 pontos: reta para leste e depois para o norte (a simplificação deixa poucos vértices)
  const pontos = Array.from({ length: 301 }, (_, i) => (i <= 150 ? { latitude: -26.3, longitude: -48.85 + i * 0.001 } : { latitude: -26.3 + (i - 150) * 0.001, longitude: -48.7 }))
  const resposta = {
    routes: [
      {
        summary: { lengthInMeters: 46500, travelTimeInSeconds: 3600, trafficDelayInSeconds: 600, noTrafficTravelTimeInSeconds: 3000 },
        legs: [{ points: pontos }],
        sections: [
          { sectionType: 'TRAVEL_MODE', startPointIndex: 0, endPointIndex: 300 },
          { sectionType: 'TRAFFIC', startPointIndex: 200, endPointIndex: 260, magnitudeOfDelay: 3, simpleCategory: 'JAM' },
          { sectionType: 'TRAFFIC', startPointIndex: 20, endPointIndex: 40, magnitudeOfDelay: 1, simpleCategory: 'OTHER' },
        ],
      },
    ],
  }
  const chegada = new Date('2026-11-18T13:00:00Z')
  // "BR-280" passando pelo trecho norte da rota
  const br280: LatLng[] = [
    [-26.3, -48.7],
    [-26.1, -48.7],
  ]
  const r = lerRespostaTomTom(resposta, chegada, br280)

  it('tempos, atraso e partida vêm do resumo da TomTom', () => {
    expect(r.provedor).toBe('tomtom')
    expect(r.semTransito).toBe(false)
    expect(r.distanciaKm).toBe(46.5)
    expect([r.tempoComTransitoMin, r.tempoSemTransitoMin, r.atrasoTransitoMin]).toEqual([60, 50, 10])
    expect(+r.partidaCalculada).toBe(+chegada - 60 * 60_000)
  })

  it('simplifica a polyline e põe cada trecho de trânsito no lugar certo dela, com a cor da gravidade', () => {
    expect(r.polyline.length).toBeLessThan(10)
    expect(r.trechos).toHaveLength(2)
    const [forte, leve] = r.trechos
    expect(forte.cor).toBe('vermelho')
    expect(leve.cor).toBe('amarelo')
    for (const t of r.trechos) expect(0 <= t.i0 && t.i0 < t.i1 && t.i1 < r.polyline.length).toBe(true)
    // o trecho vermelho (pontos 200..260, na subida para o norte) cobre a parte norte da polyline simplificada
    expect(r.polyline[forte.i1][0]).toBeGreaterThanOrEqual(pontos[260].latitude)
    expect(r.polyline[forte.i0][0]).toBeLessThanOrEqual(pontos[200].latitude)
  })

  it('diz onde está o atraso (BR-280 quando o trecho cai nela)', () => {
    expect(r.ondeAtraso).toEqual(['BR-280', 'no caminho'])
  })

  it('pico previsto pelo horário conta como atraso, mesmo sem lentidão ao vivo (trafficDelay 0)', () => {
    const pico = { routes: [{ ...resposta.routes[0], summary: { lengthInMeters: 48900, travelTimeInSeconds: 4020, trafficDelayInSeconds: 0, noTrafficTravelTimeInSeconds: 3000 } }] }
    expect(lerRespostaTomTom(pico, chegada).atrasoTransitoMin).toBe(17)
  })

  it('sem rota na resposta, falha (o sistema passa para o OSRM)', () => {
    expect(() => lerRespostaTomTom({ routes: [] }, chegada)).toThrow()
  })
})
