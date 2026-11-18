import '../tz'
import { describe, expect, it } from 'vitest'
import { hojeAs } from '../util'
import { capacidadeDoPeriodo, dividirCotas, ordemDasCotas, proximoCaminhao, redistribuirPool, saldoCaminhoes } from './cotas'
import { escalonar } from './escalonamento'

const terminal = { capacidadeDescargaPorHora: 10, vagasPatio: 40, status: 'operando' }

// Seed do prompt: navio de soja (A, B, C) e navio de fertilizante (D, E)
const participantes = [
  { navioId: 1, empresaId: 1, saldo: saldoCaminhoes(30000, 20000), prioridade: 1 },
  { navioId: 1, empresaId: 2, saldo: saldoCaminhoes(18000, 3000), prioridade: 1 },
  { navioId: 1, empresaId: 3, saldo: saldoCaminhoes(12000, 2000), prioridade: 1 },
  { navioId: 2, empresaId: 4, saldo: saldoCaminhoes(12000, 0), prioridade: 0 },
  { navioId: 2, empresaId: 5, saldo: saldoCaminhoes(8000, 0), prioridade: 0 },
]

describe('capacidade', () => {
  it('é caminhões/h × horas, limitada pelas vagas do pátio', () => {
    expect(capacidadeDoPeriodo(terminal)).toBe(40)
    expect(capacidadeDoPeriodo(terminal, 2)).toBe(20)
  })
  it('pausa zera a capacidade', () => {
    expect(capacidadeDoPeriodo({ ...terminal, status: 'pausado' })).toBe(0)
    expect(dividirCotas(capacidadeDoPeriodo({ ...terminal, status: 'pausado' }), participantes).every((p) => p.cotas === 0)).toBe(true)
  })
})

describe('saldo', () => {
  it('arredonda para cima em caminhões de 37 t e nunca é negativo', () => {
    expect(saldoCaminhoes(30000, 20000)).toBe(271)
    expect(saldoCaminhoes(37, 0)).toBe(1)
    expect(saldoCaminhoes(100, 200)).toBe(0)
  })
})

describe('divisão proporcional', () => {
  const r = dividirCotas(40, participantes)
  it('a soma das cotas não passa da capacidade', () => {
    expect(r.reduce((s, p) => s + p.cotas, 0)).toBe(40)
  })
  it('segue o saldo, não a ordem de cadastro; a sobra vai para o maior saldo', () => {
    const por = Object.fromEntries(r.map((p) => [p.empresaId, p.cotas]))
    // floor: A 7, B 10, C 7, D 8, E 5 = 37; sobra 3 → B (maior saldo, 406)
    expect(por).toEqual({ 1: 7, 2: 13, 3: 7, 4: 8, 5: 5 })
  })
  it('nenhuma empresa recebe mais que o saldo, e saldo zero fica fora', () => {
    const r2 = dividirCotas(100, [
      { navioId: 1, empresaId: 1, saldo: 2, prioridade: 0 },
      { navioId: 1, empresaId: 2, saldo: 0, prioridade: 0 },
      { navioId: 1, empresaId: 3, saldo: 5, prioridade: 0 },
    ])
    expect(r2.map((p) => [p.empresaId, p.cotas])).toEqual([[1, 2], [3, 5]])
    for (const p of dividirCotas(9, participantes)) expect(p.cotas).toBeLessThanOrEqual(p.saldo)
  })
})

describe('ordem das cotas', () => {
  it('navio de atracação mais próxima primeiro, empresas alternadas, FIFO dentro da empresa', () => {
    const ordem = ordemDasCotas(dividirCotas(40, participantes))
    expect(ordem).toHaveLength(40)
    expect(ordem.slice(0, 13).every((c) => c.navioId === 2)).toBe(true)
    // chaves (k + 0,5) / n: D 0,06 · E 0,10 · D 0,19 · E 0,30 · D 0,31
    expect(ordem.slice(0, 5).map((c) => c.empresaId)).toEqual([4, 5, 4, 5, 4])
    const daB = ordem.filter((c) => c.empresaId === 2).map((c) => c.indice)
    expect(daB).toEqual([...daB].sort((a, b) => a - b))
  })
})

describe('pool', () => {
  const candidatos = [
    { navioId: 1, empresaId: 1, saldoRestante: 10, caminhoesLivres: 1 },
    { navioId: 1, empresaId: 3, saldoRestante: 20, caminhoesLivres: 5 },
    { navioId: 1, empresaId: 9, saldoRestante: 0, caminhoesLivres: 5 },
    { navioId: 2, empresaId: 4, saldoRestante: 99, caminhoesLivres: 9 },
  ]
  it('redistribui só entre empresas do mesmo navio com saldo e caminhão livre', () => {
    const { dadas, sobra } = redistribuirPool(4, 1, candidatos)
    expect(Object.fromEntries(dadas)).toEqual({ 3: 4 })
    expect(sobra).toBe(0)
  })
  it('respeita caminhões livres e devolve o que ninguém pode usar', () => {
    const { dadas, sobra } = redistribuirPool(9, 1, candidatos)
    expect(Object.fromEntries(dadas)).toEqual({ 1: 1, 3: 5 })
    expect(sobra).toBe(3)
  })
})

describe('escalonamento', () => {
  const agora = hojeAs(8)
  it('no máximo `porHora` por janela, saída nunca no passado, origem distante fica com janela mais tarde', async () => {
    const pedidos = [
      ...Array.from({ length: 12 }, (_, i) => ({ id: i, viagemMin: () => 57 })), // Joinville
      { id: 100, viagemMin: () => 255 }, // Ponta Grossa
    ]
    const r = await escalonar(pedidos, { agora, inicio: agora, porHora: 10 })
    const porJanela = new Map<number, number>()
    for (const j of r.values()) {
      porJanela.set(j.inicio.getTime(), (porJanela.get(j.inicio.getTime()) ?? 0) + 1)
      expect(j.saidaSugerida.getTime()).toBeGreaterThanOrEqual(agora.getTime())
    }
    expect(Math.max(...porJanela.values())).toBeLessThanOrEqual(10)
    expect(r.get(0)!.inicio.getHours()).toBe(10) // 08:00 + 57 + 15 min → janela das 10h
    expect(r.get(11)!.inicio.getHours()).toBe(11) // a janela das 10h encheu
    expect(r.get(100)!.inicio.getHours()).toBe(13)
    // chegadas espaçadas dentro da janela: saídas escalonadas de 6 em 6 min, não todas juntas
    expect(r.get(0)!.saidaSugerida.toTimeString().slice(0, 5)).toBe('08:48')
    expect(r.get(1)!.saidaSugerida.toTimeString().slice(0, 5)).toBe('08:54')
  })
  it('pausa: janelas só depois da retomada; capacidade zero não escala ninguém', async () => {
    const r = await escalonar([{ id: 1, viagemMin: () => 57 }], { agora, inicio: hojeAs(15), porHora: 10 })
    expect(r.get(1)!.inicio.getHours()).toBe(15)
    expect((await escalonar([{ id: 1, viagemMin: () => 57 }], { agora, inicio: agora, porHora: 0 })).size).toBe(0)
  })
})

describe('cota por transportadora (porto → terminal → transportadora)', () => {
  const fila = () => [
    { id: 1, transportadoraId: 10 },
    { id: 2, transportadoraId: 10 },
    { id: 3, transportadoraId: 20 },
    { id: 4, transportadoraId: null },
  ]
  it('pula quem já gastou a cota e segue o FIFO', () => {
    const f = fila()
    const r = new Map([[10, 1], [20, 1]])
    expect([proximoCaminhao(f, r)?.id, proximoCaminhao(f, r)?.id, proximoCaminhao(f, r)?.id]).toEqual([1, 3, 4])
    expect(proximoCaminhao(f, r)).toBeUndefined() // id 2: a transportadora 10 já usou a única cota
    expect(r.get(10)).toBe(0)
  })
  it('transportadora fora da distribuição não recebe; sem distribuição ninguém é limitado', () => {
    expect(proximoCaminhao(fila(), new Map([[20, 0]]))?.id).toBe(4)
    expect(proximoCaminhao(fila(), new Map())?.id).toBe(1)
  })
})
