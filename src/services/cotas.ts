import { HORAS_OPERACAO, TON_POR_CAMINHAO } from '../config'

type TerminalCap = { capacidadeDescargaPorHora: number; vagasPatio: number; status: string }

/** Cotas do período: caminhões/h × horas de operação restantes, limitadas pelas vagas do pátio. Terminal pausado = 0. */
export function capacidadeDoPeriodo(t: TerminalCap, horasRestantes = HORAS_OPERACAO) {
  if (t.status === 'pausado') return 0
  return Math.max(0, Math.min(Math.floor(t.capacidadeDescargaPorHora * horasRestantes), t.vagasPatio))
}

/**
 * Saldo em caminhões do que a empresa ainda precisa trazer (exportação) ou retirar (importação).
 * `toneladasJaFeitas` é toneladasJaNoArmazem (exportação) ou toneladas já retiradas (importação).
 */
export const saldoCaminhoes = (toneladasNoNavio: number, toneladasJaFeitas: number) =>
  Math.max(0, Math.ceil((toneladasNoNavio - toneladasJaFeitas) / TON_POR_CAMINHAO))

/** `prioridade`: posição do navio pela atracação (0 = a mais próxima). */
export type Participante = { navioId: number; empresaId: number; saldo: number; prioridade: number }
export type Divisao = Participante & { cotas: number }

/**
 * Divide a capacidade proporcionalmente ao saldo de cada empresa (não por ordem de cadastro).
 * Sobras do arredondamento vão para o maior saldo, sem nunca passar do saldo; empresa com saldo zero fica fora.
 * Vários navios no mesmo terminal entram na mesma divisão; a atracação mais próxima desempata as sobras
 * e fica com as primeiras janelas (ver `ordemDasCotas`).
 */
export function dividirCotas(capacidade: number, participantes: Participante[]): Divisao[] {
  const ativos = participantes.filter((p) => p.saldo > 0)
  const total = ativos.reduce((s, p) => s + p.saldo, 0)
  const cap = Math.min(Math.max(0, Math.floor(capacidade)), total)
  const r = ativos.map((p) => ({ ...p, cotas: total ? Math.floor((cap * p.saldo) / total) : 0 }))
  let sobra = cap - r.reduce((s, p) => s + p.cotas, 0)
  for (const p of [...r].sort((a, b) => b.saldo - a.saldo || a.prioridade - b.prioridade || a.empresaId - b.empresaId)) {
    if (sobra <= 0) break
    const d = Math.min(sobra, p.saldo - p.cotas)
    p.cotas += d
    sobra -= d
  }
  return r
}

/**
 * Ordem em que as cotas recebem janela: navio de atracação mais próxima primeiro; dentro do navio as empresas
 * se alternam na proporção das cotas, para nenhuma ficar com todas as primeiras janelas.
 * `indice` é a posição da cota na empresa: a cota `indice` vai para o caminhão `indice` da fila (FIFO por ordemFila).
 */
export function ordemDasCotas(divisao: Divisao[]) {
  return divisao
    .flatMap((p) => Array.from({ length: p.cotas }, (_, indice) => ({ p, indice, chave: (indice + 0.5) / p.cotas })))
    .sort((a, b) => a.p.prioridade - b.p.prioridade || a.chave - b.chave || a.p.empresaId - b.p.empresaId)
    .map(({ p, indice }) => ({ navioId: p.navioId, empresaId: p.empresaId, indice }))
}

export type CandidatoPool = { navioId: number; empresaId: number; saldoRestante: number; caminhoesLivres: number }

/**
 * Pool: cotas sem caminhão voltam e são redistribuídas, uma a uma, entre as empresas do MESMO navio que ainda
 * têm saldo e caminhão livre (maior saldo restante primeiro). Devolve quantas cada empresa recebe e o que sobrou.
 */
export function redistribuirPool(qtd: number, navioId: number, candidatos: CandidatoPool[]) {
  const dadas = new Map<number, number>()
  const recebeu = (c: CandidatoPool) => dadas.get(c.empresaId) ?? 0
  let sobra = qtd
  while (sobra > 0) {
    const c = candidatos
      .filter((c) => c.navioId === navioId && c.saldoRestante - recebeu(c) > 0 && c.caminhoesLivres - recebeu(c) > 0)
      .sort((a, b) => b.saldoRestante - recebeu(b) - (a.saldoRestante - recebeu(a)) || a.empresaId - b.empresaId)[0]
    if (!c) break
    dadas.set(c.empresaId, recebeu(c) + 1)
    sobra--
  }
  return { dadas, sobra }
}

/**
 * Fluxo do Carga Online: o PORTO dá a cota diária ao terminal e o TERMINAL divide entre as transportadoras.
 * Pega o primeiro caminhão da fila (FIFO) cuja transportadora ainda tem cota no terminal e desconta 1.
 * `restante` vazio = terminal ainda não distribuiu: ninguém é limitado. Caminhão sem transportadora não é limitado.
 */
export function proximoCaminhao<C extends { id: number; transportadoraId: number | null }>(fila: C[], restante: Map<number, number>) {
  const i = fila.findIndex((c) => !restante.size || c.transportadoraId === null || (restante.get(c.transportadoraId) ?? 0) > 0)
  if (i < 0) return undefined
  const [c] = fila.splice(i, 1)
  if (restante.size && c.transportadoraId !== null) restante.set(c.transportadoraId, (restante.get(c.transportadoraId) ?? 0) - 1)
  return c
}
