import '../tz'
import { describe, expect, it } from 'vitest'
import { BERCOS_DESCARGA } from '../config'
import { TRIAGEM_SEED as PATIO } from '../dados-seed'
import { acumulado, addMin, diffMin, hojeAs, type LatLng } from '../util'
import { type CaminhaoM, type Mundo, passo, type Saida, type TerminalM } from './motor'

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
    vagaTriagem: null,
    cota: null as CaminhaoM['cota'],
    cotas: [{ id: i + 1, navioId: 1, janelaInicio: addMin(T0, 30), janelaFim: addMin(T0, 90), horaSaidaSugerida: T0, status: 'atribuida' }],
    rota,
    garagem: null,
  }))
  for (const c of caminhoes) c.cota = c.cotas[0]
  const t = { id: 1, nome: 'T', lat: PATIO.lat + 0.03, lng: PATIO.lng, status: 'operando', motivoPausa: null, pausaAte: null, capacidadeDescargaPorHora: 10, triagem: { lat: PATIO.lat, lng: PATIO.lng, raioKm: 2, id: 1, vagas: ['disponivel', 'disponivel'] as TerminalM['triagem']['vagas'] }, caminhoTriagem: [] as LatLng[], ...terminal }
  t.caminhoTriagem = [[PATIO.lat, PATIO.lng], [t.lat, t.lng]]
  return { terminais: new Map([[1, t]]), caminhoes }
}

/**
 * Operador da triagem (a triagem não faz nada sozinha): libera quem está em atendimento há `apos` min
 * (POST /triagens/:id/liberar) e lê o QR de quem chegou para cada vaga disponível e livre (POST /triagens/:id/ler).
 */
function operador(m: Mundo, agora: Date, apos = 0) {
  for (const tri of new Set([...m.terminais.values()].map((t) => t.triagem))) {
    const daqui = m.caminhoes.filter((c) => m.terminais.get(c.terminalId)!.triagem === tri)
    for (const c of daqui) {
      if (c.status === 'em_triagem' && diffMin(agora, c.statusDesde!) >= apos) Object.assign(c, { status: 'triado', statusDesde: agora, vagaTriagem: null })
    }
    tri.vagas.forEach((e, i) => {
      if (e !== 'disponivel' || daqui.some((c) => c.status === 'em_triagem' && c.vagaTriagem === i)) return
      const prox = daqui
        .filter((c) => c.status === 'no_patio' && c.progressoRota >= 1)
        .sort((a, b) => +(a.horaChegadaPatio ?? 0) - +(b.horaChegadaPatio ?? 0) || a.id - b.id)[0]
      if (prox) Object.assign(prox, { status: 'em_triagem', statusDesde: agora, vagaTriagem: i })
    })
  }
}

function rodar(m: Mundo, minutos: number, aCada?: (m: Mundo, agora: Date) => void, desde = 0, comOperador = true) {
  const s: Saida = { eventos: [], concluidos: [] }
  for (let i = desde + 1; i <= desde + minutos; i++) {
    const agora = addMin(T0, i)
    passo(m, agora, s)
    if (comOperador) operador(m, agora)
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
    rodar(m, 60) // chegam juntos às ~08:12; 10 a 10/h levam ~1 h
    const descarregados = () => m.caminhoes.filter((c) => c.cotas[0].status === 'usada').length
    expect(descarregados()).toBeLessThan(10)
    rodar(m, 20, undefined, 60)
    expect(descarregados()).toBe(10)
  })

  it('terminal pausado não chama ninguém do pátio e retoma sozinho no fim da pausa', () => {
    const m = mundo(2, { status: 'pausado', motivoPausa: 'chuva', pausaAte: addMin(T0, 60) })
    rodar(m, 59)
    expect(m.caminhoes.every((c) => ['no_patio', 'em_triagem', 'triado'].includes(c.status))).toBe(true)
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

describe('triagem de cada terminal', () => {
  it('cada caminhão entra na cerca e espera na triagem do próprio terminal', () => {
    const m = mundo(2)
    const t1 = m.terminais.get(1)!
    // terminal 2 com outra triagem no meio da rota (5 km antes do pátio do terminal 1), cerca de 0,5 km
    const longe = { lat: poly[5][0], lng: poly[5][1], raioKm: 0.5, id: 2, vagas: [] as TerminalM['triagem']['vagas'] }
    m.terminais.set(2, { ...t1, id: 2, nome: 'T2', triagem: longe, caminhoTriagem: [[longe.lat, longe.lng], [t1.lat, t1.lng]], status: 'pausado', pausaAte: addMin(T0, 999) })
    m.caminhoes[1].terminalId = 2
    rodar(m, 7, undefined, 0, false) // 5 km em 6 min: o do terminal 2 chega à triagem dele; o do terminal 1 ainda precisa de 8 km
    // terminal 2 pausado não chama: ele fica esperando na triagem dele
    expect(m.caminhoes[1].status).toBe('no_patio')
    expect(m.caminhoes[0].status).toBe('a_caminho') // o do terminal 1 ainda está longe da triagem dele
  })
})

describe('vagas da triagem', () => {
  it('sem o operador ninguém entra nem sai das vagas; vaga pausada ou indisponível não recebe', () => {
    const m = mundo(4)
    const tri = m.terminais.get(1)!.triagem
    tri.vagas = ['disponivel', 'pausada', 'indisponivel']
    rodar(m, 60, undefined, 0, false) // chegam (~08:12) e ninguém lê QR
    expect(m.caminhoes.every((c) => c.status === 'no_patio')).toBe(true)
    operador(m, addMin(T0, 60), 999) // lê os QRs: só a vaga disponível recebe
    expect(m.caminhoes.filter((c) => c.status === 'em_triagem').map((c) => c.vagaTriagem)).toEqual([0])
    rodar(m, 30, undefined, 60, false) // sem liberar, ele não sai da vaga
    expect(m.caminhoes.filter((c) => c.status === 'em_triagem')).toHaveLength(1)
    expect(m.caminhoes.filter((c) => c.status === 'no_patio')).toHaveLength(3)
  })
})

describe('triagem automática (SIMULAR_TRIAGEM)', () => {
  it('quem espera no pátio além do limite é atendido sozinho, só em vaga disponível, e todos acabam descarregando', () => {
    const m = mundo(4)
    m.terminais.get(1)!.triagem.vagas = ['disponivel', 'pausada']
    const s: Saida = { eventos: [], concluidos: [] }
    const ocupadas: number[] = []
    for (let i = 1; i <= 240; i++) {
      passo(m, addMin(T0, i), s, { triagemAutomaticaMin: 10, atendimentoMin: 5 })
      ocupadas.push(...m.caminhoes.filter((c) => c.status === 'em_triagem').map((c) => c.vagaTriagem!))
      // chegam na cerca ~08:10: até 10 min no pátio ninguém entra sozinho (o QR ainda pode ser lido na tela)
      if (i === 15) expect(m.caminhoes.every((c) => c.status === 'no_patio')).toBe(true)
    }
    expect(new Set(ocupadas)).toEqual(new Set([0])) // a vaga pausada nunca recebe
    expect(s.concluidos).toHaveLength(4)
  })
})

describe('volta e carrossel', () => {
  it('depois de descarregar volta pela estrada até a origem e estaciona', () => {
    const m = mundo(1)
    const vistos: string[] = []
    rodar(m, 120, (m) => {
      const c = m.caminhoes[0]
      if (vistos.at(-1) !== c.status) vistos.push(c.status)
    })
    expect(vistos).toEqual(['a_caminho', 'no_patio', 'em_triagem', 'triado', 'chamado', 'descarregando', 'retornando', 'concluido'])
    const c = m.caminhoes[0]
    // fim da volta = começo da rota da ida (a origem), sem salto: ~10 km do pátio
    expect(Math.abs(c.posLat - poly[0][0])).toBeLessThan(0.002)
  })

  it('na última viagem volta para a garagem da transportadora', () => {
    const m = mundo(1)
    const garagem: LatLng = [PATIO.lat, PATIO.lng + 0.05]
    m.caminhoes[0].garagem = [[PATIO.lat, PATIO.lng], garagem]
    rodar(m, 120)
    expect(m.caminhoes[0].status).toBe('concluido')
    expect(Math.abs(m.caminhoes[0].posLng - garagem[1])).toBeLessThan(0.002)
  })

  it('carrossel: volta para a origem, pega a próxima cota e sai de novo', () => {
    const m = mundo(1)
    const c = m.caminhoes[0]
    c.garagem = [[PATIO.lat, PATIO.lng], [PATIO.lat, PATIO.lng + 0.05]] // ignorada: ainda tem viagem
    c.cotas.push({ id: 99, navioId: 1, janelaInicio: addMin(T0, 150), janelaFim: addMin(T0, 210), horaSaidaSugerida: addMin(T0, 130), status: 'atribuida' })
    const vistos: string[] = []
    const s = rodar(m, 240, (m) => {
      if (vistos.at(-1) !== m.caminhoes[0].status) vistos.push(m.caminhoes[0].status)
    })
    expect(vistos).toEqual(['a_caminho', 'no_patio', 'em_triagem', 'triado', 'chamado', 'descarregando', 'retornando', 'liberado', 'a_caminho', 'no_patio', 'em_triagem', 'triado', 'chamado', 'descarregando', 'retornando', 'concluido'])
    expect(s.concluidos).toHaveLength(2) // duas viagens, duas cargas entregues
    expect(c.cotas.map((x) => x.status)).toEqual(['usada', 'usada'])
  })
})
