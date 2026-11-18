import { z } from 'zod'

/** CPF com dígitos verificadores corretos (aceita com ou sem pontuação). Devolve só os 11 números. */
export function cpfValido(valor: string) {
  const n = valor.replace(/\D/g, '')
  if (n.length !== 11 || /^(\d)\1{10}$/.test(n)) return null
  const dv = (base: string) => {
    const soma = [...base].reduce((s, d, i) => s + Number(d) * (base.length + 1 - i), 0)
    const r = (soma * 10) % 11
    return r === 10 ? 0 : r
  }
  return dv(n.slice(0, 9)) === Number(n[9]) && dv(n.slice(0, 10)) === Number(n[10]) ? n : null
}

const texto = (max = 120) => z.string().trim().min(1).max(max)
const opcional = (max = 120) => z.string().trim().max(max).optional().or(z.literal('').transform(() => undefined))
const data = z.iso.date().optional().or(z.literal('').transform(() => undefined))
const simNao = z
  .union([z.boolean(), z.string()])
  .optional()
  .transform((v) => v === true || (typeof v === 'string' && /^(s|sim|x|1|true|yes)$/i.test(v.trim())))
export const cpf = z.string().transform((v, ctx) => cpfValido(v) ?? (ctx.addIssue({ code: 'custom', message: 'CPF inválido' }), z.NEVER))
const email = z.email().trim().toLowerCase()

/**
 * Dados do motorista de carga (o que portos e terminais pedem no cadastro/agendamento):
 * CPF, CNH com categoria e validade, observação EAR, exame toxicológico (C, D e E) e MOPP para perigosos.
 */
export const dadosMotorista = z.object({
  nome: texto(),
  email,
  cpf,
  nascimento: data,
  telefone: opcional(30),
  cnh: texto(20),
  cnhCategoria: z.string().trim().toUpperCase().pipe(z.enum(['C', 'D', 'E'], 'Categoria da CNH deve ser C, D ou E')),
  cnhValidade: data,
  ear: simNao,
  toxicologicoValidade: data,
  mopp: simNao,
  moppValidade: data,
  cidade: opcional(),
})

/** Operador da transportadora: planeja e divide as cargas dos pedidos entre caminhões e motoristas. */
export const dadosOperador = z.object({
  nome: texto(),
  email,
  cpf,
  telefone: opcional(30),
  funcao: z.enum(['Planejador de carga', 'Despachante', 'Supervisor']).default('Planejador de carga'),
  turno: z.enum(['Manhã', 'Tarde', 'Noite', 'Integral']).default('Integral'),
})

export const membro = z.discriminatedUnion('perfil', [
  dadosMotorista.extend({ perfil: z.literal('motorista') }),
  dadosOperador.extend({ perfil: z.literal('operador') }),
])
export type Membro = z.infer<typeof membro>
