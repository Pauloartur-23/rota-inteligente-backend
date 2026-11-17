/**
 * Comparação "sem sistema": todos saem ao mesmo tempo, o porto atende `porHora` caminhões por hora (FIFO)
 * e quem chega antes da sua vez espera parado na rodovia. Devolve o tamanho da fila em cada minuto (0..minutos).
 */
export function filaSemSistema(chegadasMin: number[], porHora: number, minutos: number): number[] {
  const ciclo = 60 / Math.max(1, porHora)
  const chegadas = [...chegadasMin].sort((a, b) => a - b)
  const atendimento: number[] = []
  chegadas.forEach((c, i) => atendimento.push(i ? Math.max(c, atendimento[i - 1] + ciclo) : c))
  return Array.from({ length: minutos + 1 }, (_, t) => chegadas.filter((c, i) => c <= t && atendimento[i] > t).length)
}
