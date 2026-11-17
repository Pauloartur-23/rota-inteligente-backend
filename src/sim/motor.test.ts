import '../tz'
import { describe, expect, it } from 'vitest'
import { BERCOS_DESCARGA, PATIO } from '../config'
import { acumulado, addMin, hojeAs, type LatLng } from '../util'
import { type CaminhaoM, type Mundo, passo, type Saida } from './motor'

// Rota reta de 10 km ao norte do pátio até ele, 12 min de viagem
const poly: LatLng[] = Array.from({ length: 11 }, (_, i) => [PATIO.lat + ((10 - i) * 1) / 110.574, PATIO.lng])
const rota = { poly, acc: acumulado(poly), duracaoMin: 12 }
const T0 = hojeAs(8)

function mundo(n: number, terminal: Partial<Mundo['terminais'] extends Map<number, infer T> ? T : never> = {}): Mundo {
  const caminhoes: CaminhaoM[] = Array.from({ length: n }, (_, i) => ({
    id: i + 1,
    placa: `TST${i}`,
    empresaId: 1,
    terminalId: 1,
    ordemFila: i + 1,
    capacidadeToneladas: 37,
    origemLat: poly[0][0],
    origemLng: poly[0][1],
    status: 'liberado',
    statusDesde: T0,
    posLat: poly[0][0],
    posLng: poly[0][1],
    heading: 0,
    progressoRota: 0,
    horaSaidaReal: null,
    horaChegadaPatio: null,
    esperaPatioMin: null,
    cota: { id: i + 1, navioId: 1, janelaInicio: addMin(T0, 30), janelaFim: addMin(T0, 90), horaSaidaSugerida: T0, status: 'atribuida' },
    rota,
  }))
  const t = { id: 1, nome: 'T', lat: PATIO.lat + 0.03, lng: PATIO.lng, status: 'operando', motivoPausa: null, pausaAte: null, capacidadeDescargaPorHora: 10, ...terminal }
  return { terminais: new Map([[1, t]]), caminhoes, patioTerminal: [[PATIO.lat, PATIO.lng], [t.lat, t.lng]] }
}

function rodar(m: Mundo, minutos: number, aCada?: (m: Mundo, agora: Date) => void, desde = 0) {
  const s: Saida = { eventos: [], concluidos: [] }
  for (let i = desde + 1; i <= desde + minutos; i++) {
    const agora = addMin(T0, i)
    passo(m, agora, s)
    aCada?.(m, agora)
  }
  return s
}

describe('motor da simulação', () => {
  it('sai na hora, entra na cerca de 2 km, espera berço livre e conclui atualizando a carga', () => {
    const m = mundo(5)
    const vistos = new Set<string>()
    const s = rodar(m, 180, (m) => {
      m.caminhoes.forEach((c) => vistos.add(c.status))
      const ocupados = m.caminhoes.filter((c) => c.status === 'chamado' || c.status === 'descarregando').length
      expect(ocupados).toBeLessThanOrEqual(BERCOS_DESCARGA)
    })
    expect([...vistos]).toEqual(expect.arrayContaining(['a_caminho', 'no_patio', 'chamado', 'descarregando', 'concluido']))
    expect(m.caminhoes.every((c) => c.status === 'concluido' && c.cota?.status === 'usada')).toBe(true)
    expect(s.concluidos).toHaveLength(5)
    expect(s.concluidos[0]).toEqual({ navioId: 1, empresaId: 1, toneladas: 37 })
    // o 5º caminhão esperou no pátio (só 2 berços)
    expect(Math.max(...m.caminhoes.map((c) => c.esperaPatioMin ?? 0))).toBeGreaterThan(20)
  })

  it('o rumo é a direção do deslocamento (a rota de teste vai para o sul)', () => {
    const m = mundo(1)
    rodar(m, 3)
    expect(m.caminhoes[0].heading).toBeCloseTo(180, 0)
  })

  it('o pátio escoa na capacidade do terminal (10 caminhões/h)', () => {
    const m = mundo(10)
    rodar(m, 60) // chegam juntos às ~08:12; 10 a 10/h levam ~1 h
    expect(m.caminhoes.filter((c) => c.status === 'concluido').length).toBeLessThan(10)
    rodar(m, 20, undefined, 60)
    expect(m.caminhoes.every((c) => c.status === 'concluido')).toBe(true)
  })

  it('terminal pausado não chama ninguém do pátio e retoma sozinho no fim da pausa', () => {
    const m = mundo(2, { status: 'pausado', motivoPausa: 'chuva', pausaAte: addMin(T0, 60) })
    rodar(m, 59)
    expect(m.caminhoes.every((c) => c.status === 'no_patio')).toBe(true)
    const s = rodar(m, 1, undefined, 59)
    expect(m.terminais.get(1)!.status).toBe('operando')
    expect(s.eventos.map((e) => e.tipo)).toContain('retomada')
  })

  it('quem não chega até 60 min depois da janela perde a vaga', () => {
    const m = mundo(1)
    m.caminhoes[0].cota!.horaSaidaSugerida = addMin(T0, 500) // nunca sai a tempo
    const s = rodar(m, 151)
    expect(m.caminhoes[0].status).toBe('perdeu_vaga')
    expect(m.caminhoes[0].cota!.status).toBe('expirada')
    expect(s.eventos.map((e) => e.tipo)).toContain('perdeu_vaga')
  })
})
