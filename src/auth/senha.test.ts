import { describe, expect, it } from 'vitest'
import { confereSenha, gerarSenha, hashSenha } from './senha'

describe('senha', () => {
  it('confere a senha certa e recusa a errada', () => {
    const s = gerarSenha()
    expect(s).toHaveLength(12)
    const h = hashSenha(s)
    expect(confereSenha(s, h)).toBe(true)
    expect(confereSenha(s + 'x', h)).toBe(false)
    expect(confereSenha(s, 'lixo')).toBe(false)
  })
})
