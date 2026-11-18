import { describe, expect, it } from 'vitest'
import { pontual, situacaoDoMotorista } from './transportadoras'

describe('transportadora', () => {
  it('situação do motorista segue o status do caminhão', () => {
    expect(situacaoDoMotorista(undefined)).toBe('livre')
    expect(situacaoDoMotorista('concluido')).toBe('livre')
    expect(situacaoDoMotorista('atrasado')).toBe('em_viagem')
    expect(situacaoDoMotorista('chamado')).toBe('no_porto')
    expect(situacaoDoMotorista('liberado')).toBe('escalado')
  })
  it('pontual = chegou ao pátio até o fim da janela', () => {
    const fim = new Date('2026-01-01T12:00:00Z')
    expect(pontual({ horaChegadaPatio: new Date('2026-01-01T11:59:00Z'), cotas: [{ janelaFim: fim }] })).toBe(true)
    expect(pontual({ horaChegadaPatio: new Date('2026-01-01T12:01:00Z'), cotas: [{ janelaFim: fim }] })).toBe(false)
    expect(pontual({ horaChegadaPatio: null, cotas: [{ janelaFim: fim }] })).toBe(false)
    expect(pontual({ horaChegadaPatio: fim, cotas: [] })).toBe(false)
  })
})
