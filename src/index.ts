import './tz' // fuso America/Sao_Paulo antes de qualquer Date
import { createServer } from 'node:http'
import express, { type NextFunction, type Request, type Response } from 'express'
import { Server } from 'socket.io'
import { z } from 'zod'
import { PORT } from './config'
import { setIo } from './eventos'
import { iniciarLaco, reiniciarSimulacao } from './loop'
import { relogio } from './relogio'
import { api } from './routes'
import { auth, garantirAdmin } from './routes/auth'
import { motorista } from './routes/motorista'
import { pedidos } from './routes/pedidos'
import { transportadora } from './routes/transportadora'
import { garantirContasDeTeste } from './contas-teste'
import { prepararAoIniciar } from './seed'
import { garantirEntidadesTransportadoras } from './services/transportadoras'

const app = express()
app.use(express.json({ limit: '1mb' })) // a foto de perfil vem em base64
app.use('/api', auth)
app.use('/api', transportadora)
app.use('/api', motorista)
app.use('/api', pedidos)
app.use('/api', api)
app.use((err: Error & { status?: number }, _req: Request, res: Response, _next: NextFunction) => {
  if (err instanceof z.ZodError) {
    res.status(400).json({ erro: err.issues.map((i) => `${i.path.join('.') || 'corpo'}: ${i.message}`).join('; ') })
    return
  }
  if (!err.status || err.status >= 500) console.error(err)
  res.status(err.status ?? 500).json({ erro: err.message })
})

const http = createServer(app)
// FRONTEND_URL (ex.: https://rota-inteligente.vercel.app, vários separados por vírgula): o site na Vercel abre o
// Socket.IO direto aqui. Sem ela, só o mesmo endereço (desenvolvimento com o proxy do Vite).
const origens = process.env.FRONTEND_URL?.split(',').map((o) => o.trim()).filter(Boolean)
const io = new Server(http, origens?.length ? { cors: { origin: origens } } : {})
setIo(io)

try {
  await garantirAdmin()
  await garantirEntidadesTransportadoras()
  if (await prepararAoIniciar()) console.log('Dia simulado recomeçado às 08:00 (seed).')
  await garantirContasDeTeste() // só com TESTE_SENHA ou MODO_DEMO no .env
} catch (e) {
  console.error('Banco não está pronto. Rode "npm run seed" na raiz do projeto.\n', e)
  process.exit(1)
}
reiniciarSimulacao()
relogio.play() // a simulação já começa andando: MS_POR_MINUTO real (2 s) = 1 min simulado
iniciarLaco()
http.listen(PORT, () => console.log(`API e Socket.IO em http://localhost:${PORT}`))
