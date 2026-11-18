import { type Request, type Response, Router } from 'express'
import { z } from 'zod'
import { prisma } from '../db'
import { registrar, sujo } from '../eventos'
import { emitirEstado, emSerie } from '../loop'
import { PORTO } from '../config'
import { replanejar } from '../services/plano'
import { calcularRota, trajetoCompleto, triagemDo } from '../services/routing'
import { relogio } from '../relogio'
import { addMin, buscarJson, erroHttp } from '../util'
import { exige } from './auth'

// Porto (admin): cadastro de transportadoras, cota diária de cada terminal e painel de pedidos e navios.
// Terminal: divide a cota diária entre as transportadoras.
// Fluxo do Carga Online (Paranaguá): porto → terminal → transportadora → caminhão.
// Acesso: porto = perfil admin; terminal = perfil terminal (só o próprio terminal) ou admin.
export const porto = Router()
export const soAdmin = exige('admin')
export const terminalOuAdmin = exige('terminal', 'admin')

/** Usuário do terminal só mexe no terminal dele (o da organização aprovada); o admin mexe em todos. */
export async function confereTerminal(req: Request, terminalId: number) {
  if (req.usuario?.perfil !== 'terminal') return
  const t = await prisma.terminal.findUnique({ where: { id: terminalId }, select: { organizacaoId: true } })
  if (!t || t.organizacaoId !== req.usuario.organizacaoId) throw erroHttp(403, 'Este terminal não é o seu')
}

const idDe = (req: Request) => z.coerce.number().int().positive().parse(req.params.id)
const texto = (max = 120) => z.string().trim().max(max)

/** Ações que mudam o estado: em série com o laço; no fim os clientes recarregam o estado completo. */
const acao = (fn: (corpo: unknown, req: Request) => Promise<unknown>) => async (req: Request, res: Response) => {
  const r = await emSerie(async () => {
    const r = await fn(req.body, req)
    sujo.rotas = true
    return r
  })
  await emitirEstado()
  res.json(r ?? { ok: true })
}

// ---------- Transportadoras (CRUD do porto) ----------

const dadosTransportadora = z.object({
  nome: texto().min(1),
  cnpj: z
    .string()
    .trim()
    .refine((v) => v.replace(/\D/g, '').length === 14, 'CNPJ precisa ter 14 dígitos'),
  rntrc: texto(20).default(''),
  cidade: texto().default(''),
  telefone: texto(30).default(''),
  email: z.union([z.literal(''), z.email().trim().toLowerCase()]).default(''),
})

/** CNPJ repetido vira 409 em vez de erro 500 do Prisma. */
async function semCnpjRepetido(cnpj: string, exceto?: number) {
  const outra = await prisma.transportadora.findUnique({ where: { cnpj } })
  if (outra && outra.id !== exceto) throw erroHttp(409, `Já existe uma transportadora com o CNPJ ${cnpj}`)
}

porto.get('/transportadoras', terminalOuAdmin, async (_req, res) => {
  const ts = await prisma.transportadora.findMany({
    orderBy: { nome: 'asc' },
    include: { _count: { select: { caminhoes: true } }, cotas: { select: { terminalId: true, quantidade: true } } },
  })
  res.json(ts.map(({ _count, ...t }) => ({ ...t, caminhoes: _count.caminhoes })))
})

porto.post(
  '/transportadoras',
  soAdmin,
  acao(async (corpo) => {
    const d = dadosTransportadora.parse(corpo)
    await semCnpjRepetido(d.cnpj)
    const t = await prisma.transportadora.create({ data: d })
    await registrar('cadastro', `Porto cadastrou a transportadora ${t.nome}.`, { transportadoraId: t.id }, false)
    return t
  }),
)

porto.put(
  '/transportadoras/:id',
  soAdmin,
  acao(async (corpo, req) => {
    const id = idDe(req)
    const d = dadosTransportadora.partial().parse(corpo)
    if (!(await prisma.transportadora.findUnique({ where: { id } }))) throw erroHttp(404, 'Transportadora não encontrada')
    if (d.cnpj) await semCnpjRepetido(d.cnpj, id)
    return prisma.transportadora.update({ where: { id }, data: d })
  }),
)

/**
 * Apaga em cascata: caminhões, rotas e a divisão de cotas dela.
 * As cotas que esses caminhões ainda iam usar voltam ao pool do terminal (disponível, sem caminhão).
 */
porto.delete(
  '/transportadoras/:id',
  soAdmin,
  acao(async (_corpo, req) => {
    const id = idDe(req)
    const t = await prisma.transportadora.findUnique({ where: { id }, include: { caminhoes: { select: { id: true } } } })
    if (!t) throw erroHttp(404, 'Transportadora não encontrada')
    const ids = t.caminhoes.map((c) => c.id)
    const [pool] = await prisma.$transaction([
      prisma.cota.updateMany({ where: { caminhaoId: { in: ids }, status: 'atribuida' }, data: { status: 'disponivel', caminhaoId: null } }),
      prisma.transportadora.delete({ where: { id } }),
    ])
    await registrar(
      'cadastro',
      `Porto removeu a transportadora ${t.nome}: ${ids.length} caminhões saíram da fila e ${pool.count} cotas voltaram ao pool.`,
      { transportadoraId: id },
    )
    return { caminhoesRemovidos: ids.length, cotasDevolvidas: pool.count }
  }),
)

// ---------- Cotas: porto → terminal → transportadora ----------

/** Porto define quantas cotas por dia o terminal recebe (no Carga Online: pela produtividade do terminal). */
porto.put(
  '/terminais/:id/cota-diaria',
  soAdmin,
  acao(async (corpo, req) => {
    const id = idDe(req)
    const { cotaDiaria } = z.object({ cotaDiaria: z.coerce.number().int().min(0).max(5000) }).parse(corpo)
    const t = await prisma.terminal.findUnique({ where: { id }, include: { cotasTransportadoras: true } })
    if (!t) throw erroHttp(404, 'Terminal não encontrado')
    const dividido = t.cotasTransportadoras.reduce((s, d) => s + d.quantidade, 0)
    if (cotaDiaria < dividido) throw erroHttp(409, `O terminal já dividiu ${dividido} cotas entre as transportadoras. Peça para ele reduzir a divisão antes.`)
    await prisma.terminal.update({ where: { id }, data: { cotaDiaria } })
    await registrar('cotas', `Porto definiu ${cotaDiaria} cotas por dia para ${t.nome}.`, { terminalId: id })
    return { cotaDiaria }
  }),
)

/** Terminal divide a cota diária entre as transportadoras (substitui a divisão inteira; 0 tira a transportadora). */
porto.put(
  '/terminais/:id/distribuicao',
  terminalOuAdmin,
  acao(async (corpo, req) => {
    const id = idDe(req)
    await confereTerminal(req, id)
    const { itens } = z
      .object({ itens: z.array(z.object({ transportadoraId: z.coerce.number().int().positive(), quantidade: z.coerce.number().int().min(0) })).max(500) })
      .parse(corpo)
    const t = await prisma.terminal.findUnique({ where: { id } })
    if (!t) throw erroHttp(404, 'Terminal não encontrado')
    const total = itens.reduce((s, i) => s + i.quantidade, 0)
    if (total > t.cotaDiaria) throw erroHttp(409, `A divisão soma ${total} cotas, mas o porto deu ${t.cotaDiaria} ao terminal.`)
    const existem = await prisma.transportadora.count({ where: { id: { in: itens.map((i) => i.transportadoraId) } } })
    if (existem !== new Set(itens.map((i) => i.transportadoraId)).size) throw erroHttp(400, 'Transportadora não encontrada na divisão')
    await prisma.$transaction([
      prisma.cotaTransportadora.deleteMany({ where: { terminalId: id } }),
      prisma.cotaTransportadora.createMany({ data: itens.filter((i) => i.quantidade > 0).map((i) => ({ ...i, terminalId: id })) }),
    ])
    await registrar('cotas', `${t.nome} dividiu ${total} de ${t.cotaDiaria} cotas entre ${itens.filter((i) => i.quantidade > 0).length} transportadoras.`, { terminalId: id })
    return { total }
  }),
)

// ---------- Painel: terminais, cotas, pedidos e navios ----------

/**
 * Tudo que o porto e o terminal acompanham fora do mapa.
 * Pedido = carga de um cliente num navio (Participacao); progresso = toneladas já feitas / toneladas no navio.
 * `usadasHoje` conta as cotas do dia já entregues a caminhões de cada transportadora.
 */
porto.get('/porto/painel', terminalOuAdmin, async (_req, res) => {
  const [terminais, navios, cotas] = await Promise.all([
    prisma.terminal.findMany({ orderBy: { id: 'asc' }, include: { cotasTransportadoras: true } }),
    prisma.navio.findMany({ orderBy: { previsaoAtracacao: 'asc' }, include: { participacoes: { include: { empresa: { select: { nome: true, tipo: true } } } } } }),
    prisma.cota.findMany({
      orderBy: [{ janelaInicio: 'asc' }, { id: 'asc' }],
      select: { id: true, navioId: true, empresaId: true, status: true, navio: { select: { terminalId: true } }, caminhao: { select: { id: true, placa: true, status: true, transportadoraId: true } } },
    }),
  ])

  // Uma entrada por viagem (cota): no carrossel o mesmo caminhão aparece de novo. Status da VIAGEM: a usada já
  // concluiu, a perdida perdeu a vaga, a atual segue o caminhão (`atual`: a tela usa o status ao vivo) e a futura espera.
  const atualDe = new Map<number, number>()
  for (const c of cotas) if (c.status === 'atribuida' && c.caminhao && !atualDe.has(c.caminhao.id)) atualDe.set(c.caminhao.id, c.id)
  const viagem = (c: (typeof cotas)[number]) => {
    const cam = c.caminhao!
    const atual = atualDe.get(cam.id) === c.id && cam.status !== 'retornando'
    const status = c.status === 'usada' ? 'concluido' : c.status === 'expirada' ? 'perdeu_vaga' : atual ? cam.status : 'liberado'
    return { ...cam, status, atual }
  }

  const usadas = new Map<string, number>()
  for (const c of cotas) {
    const tr = c.caminhao?.transportadoraId
    if (tr == null) continue
    const k = `${c.navio.terminalId}:${tr}`
    usadas.set(k, (usadas.get(k) ?? 0) + 1)
  }

  res.json({
    terminais: terminais.map((t) => ({
      id: t.id,
      nome: t.nome,
      organizacaoId: t.organizacaoId,
      triagemId: t.triagemId,
      status: t.status,
      motivoPausa: t.motivoPausa,
      capacidadeDescargaPorHora: t.capacidadeDescargaPorHora,
      vagasPatio: t.vagasPatio,
      cotaDiaria: t.cotaDiaria,
      cotasHoje: cotas.filter((c) => c.navio.terminalId === t.id).length,
      semCaminhao: cotas.filter((c) => c.navio.terminalId === t.id && !c.caminhao && c.status === 'disponivel').length,
      distribuicao: t.cotasTransportadoras.map((d) => ({ transportadoraId: d.transportadoraId, quantidade: d.quantidade, usadasHoje: usadas.get(`${t.id}:${d.transportadoraId}`) ?? 0 })),
    })),
    navios: navios.map((n) => ({
      id: n.id,
      nome: n.nome,
      terminalId: n.terminalId,
      tipoOperacao: n.tipoOperacao,
      produto: n.produto,
      status: n.status,
      previsaoAtracacao: n.previsaoAtracacao,
      toneladasTotais: n.toneladasTotais,
      toneladasFeitas: n.participacoes.reduce((s, p) => s + p.toneladasJaNoArmazem, 0),
      pedidos: n.participacoes.map((p) => ({
        empresaId: p.empresaId,
        codigo: p.codigo,
        empresa: p.empresa.nome,
        tipo: p.empresa.tipo,
        toneladasNoNavio: p.toneladasNoNavio,
        toneladasFeitas: p.toneladasJaNoArmazem,
        caminhoes: cotas.filter((c) => c.navioId === n.id && c.empresaId === p.empresaId && c.caminhao).map(viagem),
      })),
    })),
  })
})

// ---------- Locais: porto, terminais, triagens e transportadoras no mapa ----------

/** Tudo que tem ponto no mapa (o porto vê e corrige as localizações). */
porto.get('/locais', soAdmin, async (_req, res) => {
  const [terminais, triagens, transportadoras] = await Promise.all([
    prisma.terminal.findMany({ orderBy: { id: 'asc' }, select: { id: true, nome: true, endereco: true, lat: true, lng: true, triagemId: true, organizacaoId: true } }),
    prisma.triagem.findMany({ orderBy: { id: 'asc' }, include: { _count: { select: { terminais: true } } } }),
    prisma.transportadora.findMany({ orderBy: { nome: 'asc' }, select: { id: true, nome: true, cidade: true, endereco: true, lat: true, lng: true, organizacaoId: true } }),
  ])
  res.json({ porto: PORTO, terminais, triagens: triagens.map(({ _count, ...t }) => ({ ...t, terminais: _count.terminais })), transportadoras })
})

const ponto = { lat: z.coerce.number().min(-90).max(90), lng: z.coerce.number().min(-180).max(180), endereco: z.string().trim().max(200).optional() }

/**
 * Move um ponto (terminal, triagem ou transportadora). Terminal também troca a triagem por onde os caminhões passam;
 * triagem também muda a cerca. Mexer em terminal ou triagem recalcula rotas e horas de saída de quem ainda não saiu.
 */
porto.put(
  '/locais/:tipo/:id',
  soAdmin,
  acao(async (corpo, req) => {
    const id = idDe(req)
    const tipo = z.enum(['terminal', 'triagem', 'transportadora']).parse(req.params.tipo)
    let afetados: number[] = []
    if (tipo === 'terminal') {
      // a triagem do terminal é obrigatória: pode trocar, não pode tirar
      const d = z.object({ ...ponto, triagemId: z.coerce.number().int().positive('Todo terminal precisa de uma triagem').optional() }).parse(corpo)
      if (d.triagemId && !(await prisma.triagem.findUnique({ where: { id: d.triagemId } }))) throw erroHttp(400, 'Triagem não encontrada')
      await prisma.terminal.update({ where: { id }, data: d })
      afetados = [id]
    } else if (tipo === 'triagem') {
      const d = z.object({ ...ponto, raioKm: z.coerce.number().min(0.2).max(10).optional() }).parse(corpo)
      await prisma.triagem.update({ where: { id }, data: d })
      afetados = (await prisma.terminal.findMany({ where: { triagemId: id }, select: { id: true } })).map((t) => t.id)
    } else {
      await prisma.transportadora.update({ where: { id }, data: z.object(ponto).parse(corpo) })
    }
    for (const t of afetados) await replanejar(t, 'Localização alterada')
    await registrar('local', `Porto atualizou a localização (${tipo} ${id}).`, { tipo, id }, false)
    return { replanejados: afetados.length }
  }),
)

// ---------- Rotas: motorista → triagem → terminal ----------

/**
 * Trajeto completo de qualquer ponto (ex.: a posição do motorista) até o terminal, passando pela triagem dele.
 * `chegada` é quando ele deve entrar na triagem (padrão: agora + o tempo da viagem, ou seja, saindo já).
 */
porto.post('/rotas/trajeto', exige(), async (req, res) => {
  const d = z.object({ lat: ponto.lat, lng: ponto.lng, terminalId: z.coerce.number().int().positive(), chegada: z.coerce.date().optional() }).parse(req.body)
  const t = await prisma.terminal.findUnique({ where: { id: d.terminalId }, include: { triagem: true } })
  if (!t) throw erroHttp(404, 'Terminal não encontrado')
  const { triagem } = triagemDo(t)
  const origem = { lat: d.lat, lng: d.lng }
  let chegada = d.chegada
  if (!chegada) {
    const ida = await calcularRota(origem, triagem, relogio.agora()) // saindo agora: chega depois da viagem
    chegada = addMin(relogio.agora(), ida.tempoComTransitoMin)
  }
  const r = await trajetoCompleto(origem, triagem, t, chegada)
  res.json({
    terminal: { id: t.id, nome: t.nome, lat: t.lat, lng: t.lng },
    triagem: { ...triagem, nome: t.triagem?.nome ?? t.nome },
    ...r,
    // [lng, lat] para o mapa
    trechos: r.trechos.map((x) => ({ ...x, polyline: x.polyline.map(([lat, lng]) => [lng, lat]) })),
  })
})

// ---------- Geocodificação (cadastro: endereço → ponto no mapa) ----------

const cacheGeo = new Map<string, unknown>()
/** Nominatim (OpenStreetMap), limitado ao Brasil. Público: a tela de cadastro é antes do login. */
porto.get('/geocode', async (req, res) => {
  const q = z.string().trim().min(3).max(200).parse(req.query.q)
  const k = q.toLowerCase()
  if (!cacheGeo.has(k)) {
    const url = `https://nominatim.openstreetmap.org/search?format=jsonv2&limit=5&countrycodes=br&q=${encodeURIComponent(q)}`
    // política do Nominatim: User-Agent identificando o app (genérico, sem dados de ninguém)
    const r = (await buscarJson(url, 10_000, { headers: { 'User-Agent': 'RotaInteligente-prototipo/0.1' } })) as { display_name: string; lat: string; lon: string }[]
    cacheGeo.set(k, r.map((x) => ({ nome: x.display_name, lat: Number(x.lat), lng: Number(x.lon) })))
  }
  res.json(cacheGeo.get(k))
})

// ---------- Carrossel ----------

/**
 * Liga/desliga o carrossel de um caminhão (várias viagens no dia). Porto ou a transportadora dona dele.
 * Vale a partir das próximas cotas geradas (início do dia).
 */
porto.put(
  '/caminhoes/:id/carrossel',
  exige('admin', 'transportadora'),
  acao(async (corpo, req) => {
    const id = idDe(req)
    const { carrossel } = z.object({ carrossel: z.boolean() }).parse(corpo)
    const c = await prisma.caminhao.findUnique({ where: { id }, include: { transportadora: { select: { organizacaoId: true } } } })
    if (!c) throw erroHttp(404, 'Caminhão não encontrado')
    if (req.usuario?.perfil === 'transportadora' && c.transportadora?.organizacaoId !== req.usuario.organizacaoId) throw erroHttp(403, 'Este caminhão não é da sua transportadora')
    await prisma.caminhao.update({ where: { id }, data: { carrossel } })
    await registrar('carrossel', `${c.placa} ${carrossel ? 'entrou no' : 'saiu do'} carrossel (vale a partir do próximo dia).`, { caminhaoId: id }, false)
    return { carrossel }
  }),
)
