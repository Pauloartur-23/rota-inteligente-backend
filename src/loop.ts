// Laço principal: 1 s real = 1 min simulado no "play". Lê o banco, roda o motor e grava só o que mudou.
import { prisma } from './db'
import { emitir, registrar, sujo } from './eventos'
import { relogio } from './relogio'
import { seed } from './seed'
import { caminhoPatioTerminal } from './services/routing'
import { type CaminhaoM, lerVagas, type Mundo, passo, type RotaM, type Saida, type TerminalM, type TriagemM } from './sim/motor'
import { acumulado, addMin, diffMin, type LatLng } from './util'

const FIM_DO_DIA_H = 18

let fila: Promise<unknown> = Promise.resolve()
/** Executa em série: o laço e as ações da API nunca mexem no estado ao mesmo tempo. */
export function emSerie<T>(fn: () => Promise<T>): Promise<T> {
  const p = fila.then(fn)
  fila = p.catch(() => undefined)
  return p
}

let simAte = relogio.agora()
/** O relógio pulou (reset, seed, tempo real): a simulação recomeça do horário atual, sem "andar" o intervalo. */
export const reiniciarSimulacao = () => {
  simAte = relogio.agora()
}

const rotasLidas = new Map<number, { chave: string; rota: RotaM }>()
function lerRota(r: { id: number; calculadaEm: Date; polyline: string; tempoComTransitoMin: number }): RotaM {
  const chave = `${+r.calculadaEm}|${r.tempoComTransitoMin}|${r.polyline.length}`
  const lida = rotasLidas.get(r.id)
  if (lida?.chave === chave) return lida.rota
  const poly = JSON.parse(r.polyline) as LatLng[]
  const rota = { poly, acc: acumulado(poly), duracaoMin: r.tempoComTransitoMin }
  rotasLidas.set(r.id, { chave, rota })
  return rota
}

export async function carregarMundo(): Promise<Mundo> {
  const [terminais, triagens, caminhoes] = await Promise.all([
    prisma.terminal.findMany(),
    prisma.triagem.findMany(),
    prisma.caminhao.findMany({
      include: { rota: true, cotas: { where: { status: { in: ['atribuida', 'usada'] } }, orderBy: { id: 'desc' }, take: 1 } },
      orderBy: { id: 'asc' },
    }),
  ])
  return {
    terminais: new Map(
      terminais.map((t): [number, TerminalM] => [
        t.id,
        { id: t.id, nome: t.nome, lat: t.lat, lng: t.lng, status: t.status, motivoPausa: t.motivoPausa, pausaAte: t.pausaAte, capacidadeDescargaPorHora: t.capacidadeDescargaPorHora },
      ]),
    ),
    triagens: new Map(triagens.map((t): [number, TriagemM] => [t.id, { ...t, vagas: lerVagas(t.estadoVagas, t.atendimentosSimultaneos) }])),
    caminhoes: caminhoes.map(({ rota, cotas, ...c }): CaminhaoM => ({
      ...c,
      cota: cotas[0]
        ? { id: cotas[0].id, navioId: cotas[0].navioId, janelaInicio: cotas[0].janelaInicio, janelaFim: cotas[0].janelaFim, horaSaidaSugerida: cotas[0].horaSaidaSugerida, status: cotas[0].status }
        : null,
      rota: rota ? lerRota(rota) : null,
    })),
    patioTerminal: caminhoPatioTerminal(),
  }
}

const fotoC = (c: CaminhaoM) =>
  JSON.stringify([c.status, c.statusDesde, c.posLat, c.posLng, c.heading, c.progressoRota, c.horaSaidaReal, c.horaChegadaPatio, c.esperaPatioMin, c.vagaTriagem])
const fotoT = (t: TerminalM) => JSON.stringify([t.status, t.motivoPausa, t.pausaAte])

function fotografar(m: Mundo) {
  return {
    caminhoes: new Map(m.caminhoes.map((c) => [c.id, fotoC(c)])),
    cotas: new Map(m.caminhoes.flatMap((c) => (c.cota ? [[c.cota.id, c.cota.status] as const] : []))),
    terminais: new Map([...m.terminais.values()].map((t) => [t.id, fotoT(t)])),
  }
}

async function salvar(m: Mundo, antes: ReturnType<typeof fotografar>, s: Saida) {
  const ops = []
  for (const c of m.caminhoes) {
    if (antes.caminhoes.get(c.id) !== fotoC(c)) {
      ops.push(
        prisma.caminhao.update({
          where: { id: c.id },
          data: {
            status: c.status,
            statusDesde: c.statusDesde,
            posLat: c.posLat,
            posLng: c.posLng,
            heading: c.heading,
            progressoRota: c.progressoRota,
            horaSaidaReal: c.horaSaidaReal,
            horaChegadaPatio: c.horaChegadaPatio,
            esperaPatioMin: c.esperaPatioMin,
            vagaTriagem: c.vagaTriagem,
          },
        }),
      )
    }
    if (c.cota && antes.cotas.get(c.cota.id) !== c.cota.status) ops.push(prisma.cota.update({ where: { id: c.cota.id }, data: { status: c.cota.status } }))
  }
  for (const t of m.terminais.values()) {
    if (antes.terminais.get(t.id) !== fotoT(t)) {
      ops.push(prisma.terminal.update({ where: { id: t.id }, data: { status: t.status, motivoPausa: t.motivoPausa, pausaAte: t.pausaAte } }))
    }
  }
  // Concluir atualiza a participação: na exportação a carga entrou no armazém; na importação, saiu dele.
  for (const k of s.concluidos) {
    ops.push(
      prisma.participacao.update({
        where: { navioId_empresaId: { navioId: k.navioId, empresaId: k.empresaId } },
        data: { toneladasJaNoArmazem: { increment: k.toneladas } },
      }),
    )
  }
  if (ops.length) await prisma.$transaction(ops)
  for (const e of s.eventos) await registrar(e.tipo, e.descricao, e.refs)
}

/** Parte do estado que muda a cada minuto (o resto o cliente busca em GET /api/mapa/estado). */
export function estadoDinamico(m: Mundo) {
  const r = {
    agora: relogio.agora(),
    terminais: [...m.terminais.values()].map(({ id, status, motivoPausa, pausaAte }) => ({ id, status, motivoPausa, pausaAte })),
    triagens: [...m.triagens.values()].map(({ id, vagas }) => ({ id, vagas })),
    caminhoes: m.caminhoes.map((c) => ({
      id: c.id,
      status: c.status,
      statusDesde: c.statusDesde,
      lat: c.posLat,
      lng: c.posLng,
      heading: c.heading,
      progresso: c.progressoRota,
      horaSaidaReal: c.horaSaidaReal,
      horaChegadaPatio: c.horaChegadaPatio,
      esperaPatioMin: c.esperaPatioMin,
      vagaTriagem: c.vagaTriagem,
    })),
    rotasMudaram: sujo.rotas, // janelas/rotas recalculadas: o cliente recarrega o estado completo
  }
  sujo.rotas = false
  return r
}

export async function emitirEstado() {
  emitir('state:update', estadoDinamico(await carregarMundo()))
}

/** Roda o motor do último minuto simulado até o horário atual do relógio. */
export async function sincronizar() {
  const agora = relogio.agora()
  const passos = Math.floor(diffMin(agora, simAte))
  if (passos < 0) simAte = agora
  if (passos < 1) return
  const m = await carregarMundo()
  const antes = fotografar(m)
  const s: Saida = { eventos: [], concluidos: [] }
  for (let i = 1; i <= Math.min(passos, 2 * 1440); i++) passo(m, addMin(simAte, i), s)
  simAte = addMin(simAte, passos)
  await salvar(m, antes, s)
  emitir('state:update', estadoDinamico(m))
}

export function iniciarLaco() {
  let ocupado = false
  setInterval(() => {
    if (ocupado) return // um tique lento não empilha os seguintes
    ocupado = true
    emSerie(async () => {
      if (relogio.rodando && !relogio.emTempoReal) relogio.avancar(1)
      await sincronizar()
      // Sem controles na tela: às 18h o dia simulado acaba e recomeça às 08:00 (a demonstração nunca para)
      if (relogio.agora().getHours() >= FIM_DO_DIA_H) {
        await seed()
        reiniciarSimulacao()
        relogio.play()
        await emitirEstado()
      }
    })
      .catch((e) => console.error('[laço]', e))
      .finally(() => (ocupado = false))
  }, 1000)
}
