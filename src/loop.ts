// Laço principal: MS_POR_MINUTO real (2 s) = 1 min simulado no "play". Lê o banco, roda o motor e grava só o que mudou.
import { prisma } from './db'
import { emitir, registrar, sujo } from './eventos'
import { relogio } from './relogio'
import { seed } from './seed'
import { MS_POR_MINUTO, SIMULAR_TRIAGEM_MIN } from './config'
import { triagemDo } from './services/routing'
import { lerVagas } from './sim/motor'
import { type CaminhaoM, type Mundo, passo, type RotaM, type Saida, type TerminalM } from './sim/motor'
import { acumulado, addMin, diffMin, type LatLng } from './util'

const FIM_DO_DIA_H = 18
// Status de quem ainda tem algo a fazer hoje (com cota e sem ter concluído)
const ATIVOS = ['liberado', 'a_caminho', 'atrasado', 'no_patio', 'chamado', 'descarregando']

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

const garagens = new Map<string, LatLng[] | null>()
const lerGaragem = (json: string) => {
  if (!garagens.has(json)) garagens.set(json, json ? (JSON.parse(json) as LatLng[]) : null)
  return garagens.get(json)!
}

export async function carregarMundo(): Promise<Mundo> {
  const [terminais, caminhoes] = await Promise.all([
    prisma.terminal.findMany({ include: { triagem: true } }),
    prisma.caminhao.findMany({
      // todas as cotas do dia (carrossel: várias), pela janela
      include: { rota: true, cotas: { where: { status: { in: ['atribuida', 'usada', 'expirada'] } }, orderBy: [{ janelaInicio: 'asc' }, { id: 'asc' }] } },
      orderBy: { id: 'asc' },
    }),
  ])
  return {
    terminais: new Map(
      terminais.map((t): [number, TerminalM] => [
        t.id,
        {
          id: t.id,
          nome: t.nome,
          lat: t.lat,
          lng: t.lng,
          status: t.status,
          motivoPausa: t.motivoPausa,
          pausaAte: t.pausaAte,
          capacidadeDescargaPorHora: t.capacidadeDescargaPorHora,
          ...((d) => ({
            ...d,
            triagem: { ...d.triagem, id: t.triagem?.id ?? null, vagas: t.triagem ? lerVagas(t.triagem.estadoVagas, t.triagem.atendimentosSimultaneos) : [] },
          }))(triagemDo(t)),
        },
      ]),
    ),
    caminhoes: caminhoes.map(({ rota, cotas, garagemPolyline, ...c }): CaminhaoM => {
      const lista = cotas.map((x) => ({ id: x.id, navioId: x.navioId, janelaInicio: x.janelaInicio, janelaFim: x.janelaFim, horaSaidaSugerida: x.horaSaidaSugerida, status: x.status }))
      return {
        ...c,
        cotas: lista,
        cota: lista.find((x) => x.status === 'atribuida') ?? lista[lista.length - 1] ?? null,
        rota: rota ? lerRota(rota) : null,
        garagem: lerGaragem(garagemPolyline),
      }
    }),
  }
}

const fotoC = (c: CaminhaoM) =>
  JSON.stringify([c.status, c.statusDesde, c.posLat, c.posLng, c.heading, c.progressoRota, c.horaSaidaReal, c.horaChegadaPatio, c.esperaPatioMin, c.vagaTriagem])
const fotoT = (t: TerminalM) => JSON.stringify([t.status, t.motivoPausa, t.pausaAte])

function fotografar(m: Mundo) {
  return {
    caminhoes: new Map(m.caminhoes.map((c) => [c.id, fotoC(c)])),
    cotas: new Map(m.caminhoes.flatMap((c) => c.cotas.map((x) => [x.id, x.status] as const))),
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
    for (const x of c.cotas) if (antes.cotas.get(x.id) !== x.status) ops.push(prisma.cota.update({ where: { id: x.id }, data: { status: x.status } }))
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
    // vagas de cada triagem (terminais que dividem a triagem repetem a mesma: fica a última)
    triagens: [...new Map([...m.terminais.values()].flatMap((t) => (t.triagem.id ? [[t.triagem.id, { id: t.triagem.id, vagas: t.triagem.vagas }] as const] : []))).values()],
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
  for (let i = 1; i <= Math.min(passos, 2 * 1440); i++) passo(m, addMin(simAte, i), s, { triagemAutomaticaMin: SIMULAR_TRIAGEM_MIN })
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
      // Sem controles na tela: o dia recomeça às 08:00 às 18h ou assim que ninguém mais tem o que fazer
      // (todas as cotas do dia usadas): o mapa nunca fica parado. Antes das 09:00 não, para não reiniciar em laço.
      const h = relogio.agora().getHours()
      const acabou = h >= 9 && !(await prisma.caminhao.count({ where: { status: { in: ATIVOS } } }))
      if (h >= FIM_DO_DIA_H || acabou) {
        await seed()
        reiniciarSimulacao()
        relogio.play()
        await emitirEstado()
      }
    })
      .catch((e) => console.error('[laço]', e))
      .finally(() => (ocupado = false))
  }, MS_POR_MINUTO)
}
