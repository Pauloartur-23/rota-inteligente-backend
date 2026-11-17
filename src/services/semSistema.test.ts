import { describe, expect, it } from 'vitest'
import { filaSemSistema } from './semSistema'

describe('fila sem sistema', () => {
  it('quem chega junto espera a vez na rodovia, um a cada 60/porHora min', () => {
    // 3 chegam no minuto 0, porto atende 1 por minuto
    expect(filaSemSistema([0, 0, 0], 60, 3)).toEqual([2, 1, 0, 0])
  })
  it('chegadas espaçadas além da capacidade não formam fila', () => {
    expect(filaSemSistema([0, 10, 20], 6, 30).every((n) => n === 0)).toBe(true)
  })
  it('a fila só cresce enquanto chega mais rápido do que o porto atende', () => {
    const fila = filaSemSistema(Array(12).fill(50), 10, 200)
    expect(fila[49]).toBe(0)
    expect(fila[50]).toBe(11)
    expect(fila[50 + 6 * 11]).toBe(0)
  })
})
