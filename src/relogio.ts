import { addMin, hojeAs } from './util'

// Relógio simulado: no "play", cada MS_POR_MINUTO real (config.ts) avança 1 minuto simulado (o laço fica em loop.ts).
const estado = { agora: hojeAs(8), rodando: false, tempoReal: false }

export const relogio = {
  agora: () => (estado.tempoReal ? new Date() : new Date(estado.agora)),
  get rodando() {
    return estado.rodando
  },
  get emTempoReal() {
    return estado.tempoReal
  },
  info: () => ({ agora: relogio.agora().toISOString(), rodando: estado.rodando, tempoReal: estado.tempoReal }),
  definir(d: Date) {
    estado.agora = d
  },
  avancar(min: number) {
    estado.agora = addMin(estado.agora, min)
  },
  play() {
    estado.rodando = true
  },
  pausar() {
    estado.rodando = false
  },
  /** Modo tempo real: usa o horário de verdade (necessário para o trânsito previsto da TomTom). */
  tempoReal(ativo: boolean) {
    estado.tempoReal = ativo
    estado.agora = new Date()
    if (ativo) estado.rodando = true
  },
  reset(h = 8, m = 0) {
    estado.agora = hojeAs(h, m)
    estado.rodando = false
    estado.tempoReal = false
  },
}
