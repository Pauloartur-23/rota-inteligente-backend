import type { Organizacao, Prisma } from '@prisma/client'
import { RAIO_CERCA_KM } from '../config'
import { distKm, erroHttp } from '../util'

type Tx = Prisma.TransactionClient

/**
 * Ao aprovar um cadastro, o porto cria a entidade da operação com a localização pedida no cadastro:
 * cliente → Empresa, transportadora → Transportadora, terminal → Terminal (usa a triagem mais perto), triagem → Triagem.
 * Fica ligada à organização (organizacaoId), sobrevive ao recomeço do dia e aparece no mapa.
 */
export async function criarEntidadeAprovada(tx: Tx, o: Organizacao) {
  if (o.lat == null || o.lng == null) throw erroHttp(409, 'O cadastro não tem localização: peça para refazer o pedido com o ponto no mapa')
  const local = { lat: o.lat, lng: o.lng }
  const dados = JSON.parse(o.dados) as Record<string, string | number | undefined>
  const organizacaoId = o.id
  switch (o.tipo) {
    case 'cliente':
      return tx.empresa.create({ data: { nome: o.nome, tipo: String(dados.tipoCliente ?? 'exportador'), cidade: String(dados.cidade ?? ''), ...local, organizacaoId } })
    case 'transportadora': {
      if (await tx.transportadora.findUnique({ where: { cnpj: o.documento } })) throw erroHttp(409, `Já existe uma transportadora com o CNPJ ${o.documento}`)
      return tx.transportadora.create({
        data: {
          nome: o.nome,
          cnpj: o.documento,
          rntrc: String(dados.rntrc ?? ''),
          cidade: String(dados.cidade ?? ''),
          telefone: o.telefone,
          email: o.email,
          endereco: o.endereco,
          ...local,
          organizacaoId,
        },
      })
    }
    case 'terminal': {
      // os caminhões do terminal novo passam pela triagem mais próxima dele (o porto pode trocar em Locais)
      const triagens = await tx.triagem.findMany()
      const perto = triagens.sort((a, b) => distKm(a, local) - distKm(b, local))[0]
      if (!perto) throw erroHttp(409, 'Cadastre e aprove um pátio de triagem antes: todo terminal precisa de uma triagem')
      return tx.terminal.create({
        data: {
          nome: o.nome,
          endereco: o.endereco,
          ...local,
          capacidadeDescargaPorHora: Number(dados.capacidadeDescargaPorHora) || 10,
          triagemId: perto.id,
          organizacaoId,
        },
      })
    }
    case 'triagem':
      return tx.triagem.create({
        data: { nome: o.nome, endereco: o.endereco, ...local, vagasPatio: Number(dados.vagasPatio) || 40, raioKm: Number(dados.raioKm) || RAIO_CERCA_KM, organizacaoId },
      })
    default:
      throw erroHttp(400, `Tipo de cadastro desconhecido: ${o.tipo}`)
  }
}
