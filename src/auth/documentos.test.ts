import { describe, expect, it } from 'vitest'
import { cpfValido, membro } from './documentos'

describe('documentos', () => {
  it('confere os dígitos do CPF', () => {
    expect(cpfValido('529.982.247-25')).toBe('52998224725')
    expect(cpfValido('52998224724')).toBeNull()
    expect(cpfValido('111.111.111-11')).toBeNull()
    expect(cpfValido('123')).toBeNull()
  })
  it('valida motorista com categoria e sim/não da planilha', () => {
    const m = membro.parse({ perfil: 'motorista', nome: 'Ana', email: 'ANA@X.COM', cpf: '529.982.247-25', cnh: '123', cnhCategoria: 'e', ear: 'Sim', mopp: '' })
    expect(m).toMatchObject({ email: 'ana@x.com', cpf: '52998224725', cnhCategoria: 'E', ear: true, mopp: false })
    expect(membro.safeParse({ perfil: 'motorista', nome: 'Ana', email: 'a@x.com', cpf: '52998224725', cnh: '1', cnhCategoria: 'B' }).success).toBe(false)
  })
})
