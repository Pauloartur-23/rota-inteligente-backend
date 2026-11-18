import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto'

/** Senha gerada para mandar por email: 12 caracteres sem símbolos confusos. */
export const gerarSenha = () => randomBytes(9).toString('base64url')

export function hashSenha(senha: string) {
  const sal = randomBytes(16).toString('hex')
  return `${sal}:${scryptSync(senha, sal, 64).toString('hex')}`
}

export function confereSenha(senha: string, hash: string) {
  const [sal, h] = hash.split(':')
  if (!sal || !h) return false
  return timingSafeEqual(scryptSync(senha, sal, 64), Buffer.from(h, 'hex'))
}

export const novoToken = () => randomBytes(32).toString('base64url')
