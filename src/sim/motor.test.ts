import '../tz'
import { describe, expect, it } from 'vitest'
import { BERCOS_DESCARGA, PATIO } from '../config'
import { acumulado, addMin, diffMin, hojeAs, type LatLng } from '../util'
import { type CaminhaoM, type Mundo, passo, type Saida } from './motor'

// Rota reta de 10 km ao norte do pátio até ele, 12 min de viagem
const poly: LatLng[] = Array.from({ length: 11 }, (_, i) => [PATIO.lat + ((10 - i) * 1) / 110.574, PATIO.lng])
const rota = { poly, acc: acumulado(poly), duracaoMin: 12 }
const T0 = hojeAs(8)

function mundo(n: number, terminal: Partial<Mundo['terminais'] extends Map<number, infer T> ? T : never> = {}, atendimentos = 2): Mundo {
  const caminhoes: CaminhaoM[] = Array.from({ length: n }, (_, i) => ({
    id: i + 1,
    placa: `TST${i}`,
    empresaId: 1,
    terminalId: 1,
    triagemId: 1,
    vagaTriagem: null,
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
  const triagem = { id: 1, nome: 'Triagem', lat: PATIO.lat, lng: PATIO.lng, raioKm: 2, vagas: Array(atendimentos).fill('disponivel') }
  return { terminais: new Map([[1, t]]), triagens: new Map([[1, triagem]]), caminhoes, patioTerminal: [[PATIO.lat, PATIO.lng], [t.lat, t.lng]] }
}

/** Chama o primeiro da fila para a vaga (o que POST /triagens/:id/vagas/:vaga/chamar faz no banco). */
function chamar(m: Mundo, vaga: number, agora: Date) {
  const c = m.caminhoes
    .filter((c) => c.status === 'no_patio' && c.progressoRota >= 1)
    .sort((a, b) => +(a.horaChegadaPatio ?? 0) - +(b.horaChegadaPatio ?? 0) || a.id - b.id)[0]
  if (c) Object.assign(c, { status: 'em_triagem', statusDesde: agora, vagaTriagem: vaga })
}

/** Operador da triagem: libera quem está em atendimento há `apos` min e chama o próximo para cada vaga livre. */
const operador = (apos = 10) => (m: Mundo, agora: Date) => {
  for (const c of m.caminhoes) {
    if (c.status === 'em_triagem' && c.statusDesde && diffMin(agora, c.statusDesde) >= apos) Object.assign(c, { status: 'triado', statusDesde: agora, vagaTriagem: null })
  }
  m.triagens.get(1)!.vagas.forEach((e, i) => {
    if (e === 'disponivel' && !m.caminhoes.some((c) => c.status === 'em_triagem' && c.vagaTriagem === i)) chamar(m, i, agora)
  })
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
  it('sai na hora, entra na cerca, passa pela triagem, espera berço livre e conclui atualizando a carga', () => {
    const m = mundo(5)
    const vistos = new Set<string>()
    const s = rodar(m, 180, (m, agora) => {
      operador()(m, agora)
      m.caminhoes.forEach((c) => vistos.add(c.status))
      const ocupados = m.caminhoes.filter((c) => c.status === 'chamado' || c.status === 'descarregando').length
      expect(ocupados).toBeLessThanOrEqual(BERCOS_DESCARGA)
      expect(m.caminhoes.filter((c) => c.status === 'em_triagem').length).toBeLessThanOrEqual(2)
    })
    expect([...vistos]).toEqual(expect.arrayContaining(['a_caminho', 'no_patio', 'em_triagem', 'triado', 'chamado', 'descarregando', 'concluido']))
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
    rodar(m, 60, operador()) // chegam juntos às ~08:12; a triagem (12/h) entrega ao terminal, que escoa 10/h
    expect(m.caminhoes.filter((c) => c.status === 'concluido').length).toBeLessThan(10)
    rodar(m, 30, operador(), 60)
    expect(m.caminhoes.every((c) => c.status === 'concluido')).toBe(true)
  })

  it('terminal pausado não chama ninguém do pátio e retoma sozinho no fim da pausa', () => {
    const m = mundo(2, { status: 'pausado', motivoPausa: 'chuva', pausaAte: addMin(T0, 60) })
    rodar(m, 59)
    expect(m.caminhoes.every((c) => ['no_patio', 'em_triagem', 'triado'].includes(c.status))).toBe(true)
    const s = rodar(m, 1, undefined, 59)
    expect(m.terminais.get(1)!.status).toBe('operando')
    expect(s.eventos.map((e) => e.tipo)).toContain('retomada')
  })

  it('a triagem não faz nada sozinha: sem o operador ninguém entra nem sai das vagas', () => {
    const m = mundo(3)
    rodar(m, 60) // todos chegam (~08:12) e ninguém aperta nada
    expect(m.caminhoes.every((c) => c.status === 'no_patio')).toBe(true)
    // "Chamar próximo" na vaga 1 puxa o primeiro que chegou; ele só sai quando for liberado
    chamar(m, 0, addMin(T0, 60))
    rodar(m, 30, undefined, 60)
    expect(m.caminhoes.filter((c) => c.status === 'em_triagem').map((c) => c.vagaTriagem)).toEqual([0])
    expect(m.caminhoes.filter((c) => c.status === 'no_patio')).toHaveLength(2)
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
