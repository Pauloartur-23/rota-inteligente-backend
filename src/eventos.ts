import type { Server } from 'socket.io'
import { prisma } from './db'
import { relogio } from './relogio'

let io: Server | null = null
export const setIo = (s: Server) => (io = s)
export const emitir = (evento: string, dados: unknown) => io?.emit(evento, dados)

/** Marcadores do que mudou desde o último envio (o laço principal emite e zera). */
export const sujo = { rotas: false }

/** Registra um Evento no banco e, se `alerta`, avisa todos os clientes em tempo real. */
export async function registrar(tipo: string, descricao: string, refs: Record<string, unknown> = {}, alerta = true) {
  const ev = await prisma.evento.create({ data: { hora: relogio.agora(), tipo, descricao, refs: JSON.stringify(refs) } })
  if (alerta) emitir('alerta', { id: ev.id, hora: ev.hora, tipo, descricao, refs })
  return ev
}
