import { type Request, Router } from 'express'
import { z } from 'zod'
import { prisma } from '../db'
import { diaDe } from '../services/agenda'
import { iaLigada, perguntarJson, perguntarTexto } from '../services/ia'
import { erro, exige, idDe } from './auth'

// Funções de IA que só sugerem ou escrevem (quem usa confere e confirma). Nenhuma muda pedido, rota, janela ou fila.
export const ia = Router()
const orgDe = (req: Request) => req.usuario!.organizacaoId!
const hoje = () => new Date().toLocaleDateString('sv-SE', { timeZone: 'America/Sao_Paulo' }) // AAAA-MM-DD

ia.get('/ia/status', exige(), (_req, res) => {
  res.json({ ligada: iaLigada() })
})

// ---------- 1. Cliente: texto do pedido (email, booking) → campos do "Novo pedido" ----------
const textoOuNulo = z.union([z.string(), z.number()]).transform(String).nullable().optional()
ia.post('/ia/pedido', exige('cliente'), async (req, res) => {
  const { texto } = z.object({ texto: z.string().trim().min(10, 'Cole o texto do pedido').max(4000) }).parse(req.body)
  const terminais = await prisma.terminal.findMany({ select: { id: true, nome: true } })
  const r = await perguntarJson(
    'Você lê pedidos de transporte de carga para o Porto de São Francisco do Sul (Brasil) e extrai os campos. ' +
      'Campos: codigoCliente (código/booking do pedido), tipoOperacao ("exportacao" ou "importacao"), produto, toneladas (número), ' +
      'navio, origem (cidade de onde a carga sai, ou para onde vai na importação), prazo (AAAA-MM-DD), terminal (um dos nomes da lista). ' +
      'Use null no que não estiver no texto. Não invente.',
    `Terminais: ${terminais.map((t) => t.nome).join('; ')}\nHoje: ${hoje()}\nTexto do pedido:\n${texto}`,
    z.object({
      codigoCliente: textoOuNulo,
      tipoOperacao: z.enum(['exportacao', 'importacao']).nullable().optional(),
      produto: textoOuNulo,
      toneladas: z.coerce.number().positive().max(500_000).nullable().optional().catch(null),
      navio: textoOuNulo,
      origem: textoOuNulo,
      prazo: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional().catch(null),
      terminal: textoOuNulo,
    }),
  )
  const t = r.terminal ? terminais.find((x) => x.nome.toLowerCase().includes(r.terminal!.toLowerCase()) || r.terminal!.toLowerCase().includes(x.nome.toLowerCase())) : null
  res.json({ ...r, terminalId: t?.id ?? null })
})

// ---------- 2. Operador: sugestão de rodízio (o cálculo de rota continua sendo o do sistema) ----------
ia.post('/ia/rodizio/:id', exige('transportadora', 'operador'), async (req, res) => {
  const p = await prisma.pedido.findFirst({
    where: { id: idDe(req), transportadoraId: orgDe(req), ...(req.usuario!.perfil === 'operador' ? { operadorId: req.usuario!.id } : {}) },
    include: { cargas: true, terminal: true },
  })
  if (!p) throw erro(404, 'Pedido não encontrado')
  const falta = Math.max(0, p.toneladas - p.cargas.reduce((s, c) => s + c.toneladas * c.voltas, 0))
  if (falta <= 0) throw erro(400, 'Este pedido já está todo dividido')
  const [frota, motoristas] = await Promise.all([
    prisma.veiculo.findMany({ where: { organizacaoId: orgDe(req) }, select: { capacidadeToneladas: true } }),
    prisma.usuario.count({ where: { organizacaoId: orgDe(req), perfil: 'motorista' } }),
  ])
  // ocupação do terminal nos próximos 3 dias, por hora (para a IA fugir das janelas cheias)
  const ocupacao: Record<string, number> = {}
  if (p.terminal) {
    const ag = await prisma.agendamento.findMany({
      where: { terminalId: p.terminal.id, janelaInicio: { gte: diaDe(new Date()), lt: new Date(Date.now() + 3 * 86_400_000) } },
      select: { janelaInicio: true },
    })
    for (const a of ag) {
      const k = a.janelaInicio.toLocaleString('sv-SE', { timeZone: 'America/Sao_Paulo' }).slice(0, 13)
      ocupacao[k] = (ocupacao[k] ?? 0) + 1
    }
  }
  const capMedia = frota.length ? frota.reduce((s, v) => s + v.capacidadeToneladas, 0) / frota.length : 37
  const r = await perguntarJson(
    'Você planeja o rodízio de caminhões de uma transportadora até um terminal do porto. Escolha quantos caminhões (caminhoes), ' +
      'quantas voltas cada um faz (voltas), a primeira saída (inicio, AAAA-MM-DDTHH:mm, no futuro, entre 05:00 e 14:00) e as horas de uma volta ' +
      '(horasPorVolta: ida + descarga + volta + carregamento). As toneladas por viagem (falta ÷ (caminhoes × voltas)) não podem passar da ' +
      'capacidade média do caminhão. Não use mais caminhões do que a frota nem mais que os motoristas, quando eles existirem. Evite as horas ' +
      'em que o terminal já está cheio e respeite o prazo. Explique a escolha em uma frase curta em português (motivo).',
    JSON.stringify({
      hoje: hoje(),
      faltaToneladas: falta,
      capacidadeMediaToneladas: Math.round(capMedia),
      caminhoesNaFrota: frota.length || 'não cadastrada',
      motoristas,
      prazo: p.prazo?.toISOString().slice(0, 10) ?? null,
      origem: p.origem,
      terminal: p.terminal?.nome ?? null,
      descargaPorHora: p.terminal?.capacidadeDescargaPorHora ?? 10,
      ocupacaoPorHora: ocupacao,
    }),
    z.object({
      caminhoes: z.coerce.number().int().min(1).max(300),
      voltas: z.coerce.number().int().min(1).max(50),
      inicio: z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/),
      horasPorVolta: z.coerce.number().min(0.5).max(72),
      motivo: z.string().max(400).default(''),
    }),
  )
  // a saída sugerida não pode estar no passado
  let inicio = r.inicio.slice(0, 16)
  if (new Date(inicio) < new Date()) {
    const amanha = new Date(Date.now() + 86_400_000).toLocaleDateString('sv-SE', { timeZone: 'America/Sao_Paulo' })
    inicio = `${amanha}T06:00`
  }
  res.json({ ...r, inicio, porViagem: Math.ceil((falta / (r.caminhoes * r.voltas)) * 100) / 100 })
})

// ---------- 3. Avisos: a IA escreve o aviso para os motoristas a partir de uma frase ----------
ia.post('/ia/aviso', exige('transportadora', 'operador'), async (req, res) => {
  const { situacao } = z.object({ situacao: z.string().trim().min(5, 'Diga o que aconteceu').max(1000) }).parse(req.body)
  const org = await prisma.organizacao.findUnique({ where: { id: orgDe(req) }, select: { nome: true } })
  const r = await perguntarJson(
    'Você escreve avisos curtos para motoristas de caminhão, em português do Brasil, linguagem simples e direta, sem jargão. ' +
      'Diga o que mudou, o que o motorista deve fazer e até quando. No máximo 4 frases. Devolva assunto (até 80 caracteres) e mensagem.',
    `Transportadora: ${org?.nome ?? ''}\nO que aconteceu: ${situacao}`,
    z.object({ assunto: z.string().min(1).max(120), mensagem: z.string().min(1).max(2000) }),
  )
  res.json(r)
})

// ---------- 5. Terminal: resumo do dia da Agenda ----------
ia.get('/ia/resumo-dia', exige('terminal'), async (req, res) => {
  const t = await prisma.terminal.findUnique({ where: { organizacaoId: orgDe(req) } })
  if (!t) throw erro(403, 'Sua conta não está ligada a um terminal')
  const { dia } = z.object({ dia: z.iso.date().optional() }).parse(req.query)
  const ini = dia ? new Date(dia + 'T00:00:00') : diaDe(new Date())
  const lista = await prisma.agendamento.findMany({
    where: { terminalId: t.id, chegadaPrevista: { gte: ini, lt: new Date(+ini + 86_400_000) } },
    select: { janelaInicio: true, chegadaPrevista: true, status: true, carga: { select: { toneladas: true, pedido: { select: { codigo: true, produto: true, transportadora: { select: { nome: true } } } } } } },
  })
  if (!lista.length) {
    res.json({ resumo: 'Nenhum caminhão agendado para este dia.' })
    return
  }
  const hora = (d: Date) => d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', timeZone: 'America/Sao_Paulo' })
  const porHora: Record<string, number> = {}
  const porStatus: Record<string, number> = {}
  const porTransp: Record<string, number> = {}
  const porProduto: Record<string, number> = {}
  for (const a of lista) {
    porHora[hora(a.janelaInicio)] = (porHora[hora(a.janelaInicio)] ?? 0) + 1
    porStatus[a.status] = (porStatus[a.status] ?? 0) + 1
    const tr = a.carga.pedido.transportadora?.nome ?? 'sem transportadora'
    porTransp[tr] = (porTransp[tr] ?? 0) + 1
    porProduto[a.carga.pedido.produto] = (porProduto[a.carga.pedido.produto] ?? 0) + a.carga.toneladas
  }
  const resumo = await perguntarTexto(
    'Você resume o dia de um terminal do porto para o gerente, em português do Brasil, em 3 a 5 frases curtas, sem listas nem markdown. ' +
      'Destaque o total de chegadas, o horário de pico, janelas cheias (iguais à descarga por hora), o que ainda falta chegar e algo que mereça atenção. ' +
      'Use só os números dados.',
    JSON.stringify({
      terminal: t.nome,
      dia: ini.toLocaleDateString('pt-BR'),
      descargaPorHora: t.capacidadeDescargaPorHora,
      chegadas: lista.length,
      toneladas: lista.reduce((s, a) => s + a.carga.toneladas, 0),
      primeiraChegada: hora(lista.map((a) => a.chegadaPrevista).sort((a, b) => +a - +b)[0]),
      chegadasPorJanela: porHora,
      etapas: porStatus, // agendado = a caminho, na_triagem, liberado, no_terminal, concluido
      porTransportadora: porTransp,
      toneladasPorProduto: porProduto,
    }),
  )
  res.json({ resumo })
})
