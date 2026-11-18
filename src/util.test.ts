import { describe, expect, it } from 'vitest'
import { codigoDoPedido } from './util'

describe('código do pedido', () => {
  it('é fixo para o mesmo navio e empresa (o cliente usa o mesmo código todo dia) e muda entre pedidos', () => {
    const a = codigoDoPedido('MV Babitonga Star', 'Empresa A')
    expect(a).toMatch(/^PED-[A-Z2-9]{5}$/)
    expect(codigoDoPedido('MV Babitonga Star', 'Empresa A')).toBe(a)
    expect(codigoDoPedido('MV Babitonga Star', 'Empresa B')).not.toBe(a)
    expect(codigoDoPedido('MV Ilha Bela', 'Empresa A')).not.toBe(a)
  })
})
