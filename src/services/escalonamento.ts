import { MARGEM_SAIDA_MIN } from '../config'
import { addMin, MIN, proximaHoraCheia } from '../util'

export type Pedido = {
  id: number
  /** Minutos de viagem (com trânsito) para chegar no início da janela `chegada`. */
  viagemMin: (chegada: Date) => number | Promise<number>
}

export type Janela = { inicio: Date; fim: Date; chegada: Date; saidaSugerida: Date; viagemMin: number }

/**
 * Janelas de 1 h, cada uma com no máximo `porHora` caminhões. Na ordem recebida, cada pedido fica na primeira janela
 * (a partir de `inicio`) que ele alcança saindo depois de `agora`; hora de saída = partida da rota − margem de 15 min.
 * Dentro da janela as chegadas ficam espaçadas (60/porHora min), para os caminhões saírem escalonados, não em bloco.
 * `ocupadas` traz caminhões já a caminho (chave = início da janela em ms), que continuam contando na capacidade.
 */
export async function escalonar(
  pedidos: Pedido[],
  o: { agora: Date; inicio: Date; porHora: number; ocupadas?: Map<number, number>; maxJanelas?: number },
) {
  const ocupadas = new Map(o.ocupadas)
  const res = new Map<number, Janela>()
  if (o.porHora <= 0) return res
  for (const p of pedidos) {
    let w = proximaHoraCheia(o.inicio)
    for (let i = 0; i < (o.maxJanelas ?? 72); i++, w = addMin(w, 60)) {
      const usadas = ocupadas.get(w.getTime()) ?? 0
      if (usadas >= o.porHora) continue
      const chegada = addMin(w, (usadas * 60) / o.porHora)
      const viagemMin = await p.viagemMin(chegada)
      // minuto cheio: "Saia às 08:36" na tela é o mesmo minuto em que o caminhão sai na simulação
      const saidaSugerida = new Date(Math.floor(+addMin(chegada, -(viagemMin + MARGEM_SAIDA_MIN)) / MIN) * MIN)
      if (saidaSugerida < o.agora) continue
      ocupadas.set(w.getTime(), usadas + 1)
      res.set(p.id, { inicio: w, fim: addMin(w, 60), chegada, saidaSugerida, viagemMin })
      break
    }
  }
  return res
}
