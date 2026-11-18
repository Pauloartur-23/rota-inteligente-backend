import { MS_POR_MINUTO, PORTO } from '../config'
import { prisma } from '../db'
import { relogio } from '../relogio'
import { hojeAs, type LatLng } from '../util'
import { lerVagas } from '../sim/motor'
import { calcularRota, linhaBr280, provedorAtivo, triagemDo } from './routing'
import { filaSemSistema } from './semSistema'

const lngLat = (p: LatLng[]) => p.map(([lat, lng]) => [lng, lat] as [number, number])

/** Tudo o que o mapa da operação precisa (linhas em [lng, lat], prontas para o deck.gl). */
export async function estadoDoMapa() {
  const [terminais, triagens, navios, empresas, transportadoras, caminhoes] = await Promise.all([
    prisma.terminal.findMany({ orderBy: { id: 'asc' }, include: { triagem: true } }),
    prisma.triagem.findMany({ orderBy: { id: 'asc' } }),
    prisma.navio.findMany({ orderBy: { previsaoAtracacao: 'asc' }, include: { participacoes: { select: { empresaId: true } } } }),
    prisma.empresa.findMany({ orderBy: { nome: 'asc' } }),
    prisma.transportadora.findMany({ orderBy: { nome: 'asc' }, select: { id: true, nome: true, cidade: true, lat: true, lng: true } }),
    prisma.caminhao.findMany({
      orderBy: { id: 'asc' },
      // todas as cotas do dia, pela janela (carrossel: o mesmo caminhão em mais de um lugar da fila)
      include: { rota: true, cotas: { where: { status: { in: ['atribuida', 'usada', 'expirada'] } }, orderBy: [{ janelaInicio: 'asc' }, { id: 'asc' }] } },
    }),
  ])

  // Vários caminhões da mesma cidade usam a mesma polyline: envia cada linha uma vez só.
  const indice = new Map<string, number>()
  const linhas: [number, number][][] = []
  const linhaDe = (json: string) => {
    let i = indice.get(json)
    if (i === undefined) {
      i = linhas.push(lngLat(JSON.parse(json) as LatLng[])) - 1
      indice.set(json, i)
    }
    return i
  }

  // "Sem sistema": todos saem às 08:00 ao mesmo tempo; o tempo de viagem vem da rota da empresa (sem trânsito).
  const viagem = new Map<number, number>()
  const destinoSemSistema = terminais[0] ? triagemDo(terminais[0]).triagem : PORTO
  for (const c of caminhoes) if (c.rota && !viagem.has(c.empresaId)) viagem.set(c.empresaId, c.rota.tempoSemTransitoMin)
  for (const e of empresas) {
    if (viagem.has(e.id)) continue
    try {
      viagem.set(e.id, (await calcularRota(e, destinoSemSistema, relogio.agora())).tempoSemTransitoMin)
    } catch {
      // sem rota para esta origem: os caminhões dela ficam fora da comparação
    }
  }

  return {
    relogio: relogio.info(),
    msPorMinuto: MS_POR_MINUTO,
    provedor: provedorAtivo(),
    porto: PORTO,
    triagens: triagens.map((t) => ({
      id: t.id,
      nome: t.nome,
      endereco: t.endereco,
      lat: t.lat,
      lng: t.lng,
      raioKm: t.raioKm,
      vagasPatio: t.vagasPatio,
      atendimentosSimultaneos: t.atendimentosSimultaneos,
      vagas: lerVagas(t.estadoVagas, t.atendimentosSimultaneos),
    })),
    br280: lngLat(linhaBr280()),
    terminais: terminais.map((t) => ({
      id: t.id,
      nome: t.nome,
      lat: t.lat,
      lng: t.lng,
      status: t.status,
      motivoPausa: t.motivoPausa,
      pausaAte: t.pausaAte,
      capacidadeDescargaPorHora: t.capacidadeDescargaPorHora,
      triagemId: t.triagemId,
      // 2º trecho do trajeto: triagem → terminal (o 1º é a rota de cada caminhão, origem → triagem)
      caminhoTriagem: lngLat(triagemDo(t).caminhoTriagem),
      vagasPatio: t.vagasPatio,
    })),
    navios: navios.map((n) => ({
      id: n.id,
      nome: n.nome,
      terminalId: n.terminalId,
      tipoOperacao: n.tipoOperacao,
      produto: n.produto,
      status: n.status,
      empresaIds: n.participacoes.map((p) => p.empresaId),
    })),
    transportadoras,
    empresas: empresas.map((e) => ({ id: e.id, nome: e.nome, tipo: e.tipo, cidade: e.cidade, lat: e.lat, lng: e.lng })),
    // Sem motorista nem código de acesso: o mapa também é visto pelo público.
    caminhoes: caminhoes.map((c) => {
      // viagem atual: a 1ª atribuída; sem nenhuma, a última do dia
      const cota = c.cotas.find((x) => x.status === 'atribuida') ?? c.cotas[c.cotas.length - 1]
      return {
        id: c.id,
        placa: c.placa,
        empresaId: c.empresaId,
        transportadoraId: c.transportadoraId,
        terminalId: c.terminalId,
        triagemId: terminais.find((t) => t.id === c.terminalId)?.triagemId ?? null, // a triagem é a do terminal de destino
        vagaTriagem: c.vagaTriagem,
        navioId: cota?.navioId ?? null,
        origemNome: c.origemNome,
        status: c.status,
        statusDesde: c.statusDesde,
        lat: c.posLat,
        lng: c.posLng,
        heading: c.heading,
        progresso: c.progressoRota,
        horaSaidaReal: c.horaSaidaReal,
        horaChegadaPatio: c.horaChegadaPatio,
        esperaPatioMin: c.esperaPatioMin,
        cota: cota ? { janelaInicio: cota.janelaInicio, janelaFim: cota.janelaFim, horaSaidaSugerida: cota.horaSaidaSugerida, status: cota.status } : null,
        // triagem → garagem (volta da última viagem): o mapa desenha a volta pela estrada, igual ao motor
        garagem: c.garagemPolyline ? linhaDe(c.garagemPolyline) : null,
        cotas: c.cotas.map((x) => ({ id: x.id, janelaInicio: x.janelaInicio, horaSaidaSugerida: x.horaSaidaSugerida, status: x.status })),
        carrossel: c.carrossel,
        rota: c.rota
          ? {
              linha: linhaDe(c.rota.polyline),
              trechos: JSON.parse(c.rota.trechos),
              provedor: c.rota.provedor,
              distanciaKm: c.rota.distanciaKm,
              tempoSemTransitoMin: c.rota.tempoSemTransitoMin,
              tempoComTransitoMin: c.rota.tempoComTransitoMin,
              atrasoTransitoMin: c.rota.atrasoTransitoMin,
              chegadaPrevista: c.rota.chegadaPrevista,
            }
          : null,
      }
    }),
    linhas,
    semSistema: {
      saida: hojeAs(8),
      // fila parada na BR-280 a cada minuto depois das 08:00 (14 h de dia simulado)
      fila: filaSemSistema(
        caminhoes.flatMap((c) => (viagem.has(c.empresaId) ? [viagem.get(c.empresaId)!] : [])),
        terminais[0]?.capacidadeDescargaPorHora ?? 10,
        14 * 60,
      ),
    },
  }
}
