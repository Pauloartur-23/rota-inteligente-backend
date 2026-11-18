import 'dotenv/config'

export const PORT = Number(process.env.PORT) || 3001
export const TOMTOM_API_KEY = process.env.TOMTOM_API_KEY?.trim() || ''
// Versão de teste para apresentação: o site mostra botões que entram em cada perfil sem senha (nunca ligar em produção)
export const MODO_DEMO = process.env.MODO_DEMO?.trim() === '1'
// Simulação contínua: a triagem atende e libera sozinha quem espera no pátio há N min (vazio = só pelo operador, na tela)
export const SIMULAR_TRIAGEM_MIN = process.env.SIMULAR_TRIAGEM?.trim() ? Number(process.env.SIMULAR_TRIAGEM) : undefined
export const ROTAS_PROVEDOR = process.env.ROTAS_PROVEDOR?.trim() || '' // "demo" força o modo offline

// Porto de São Francisco do Sul (cais público, aproximado). Os terminais e as triagens ficam no banco, com localização própria.
export const PORTO = { nome: 'Porto de São Francisco do Sul', lat: -26.2417, lng: -48.6436 }
export const RAIO_CERCA_KM = 1 // padrão da cerca de uma triagem nova (km)

// Triagem: padrão até o cadastro da triagem definir quantos caminhões ela atende ao mesmo tempo.
// Só o operador libera o caminhão (botão "Liberar caminhão"); não há liberação automática.
export const ATENDIMENTOS_TRIAGEM_PADRAO = 2

export const HORAS_OPERACAO = 8
// Velocidade da simulação: milissegundos reais por minuto simulado (2000 = metade da velocidade de antes)
export const MS_POR_MINUTO = 2000
export const TON_POR_CAMINHAO = 37
export const MARGEM_SAIDA_MIN = 15
export const TOLERANCIA_MIN = 60
export const PAUSA_PADRAO_MIN = 120

// Simulação do pátio: berços de descarga em paralelo por terminal
export const BERCOS_DESCARGA = 2
export const MIN_CHAMADO_ATE_DESCARGA = 5

// Volta e carrossel
export const VELOCIDADE_VOLTA_KMH = 55 // caminhão vazio/carregado voltando: tempo da volta = distância / velocidade
export const MIN_CARREGAMENTO = 45 // tempo para carregar de novo na origem antes da próxima viagem
export const MIN_PATIO_DESCARGA = 40 // estimativa do planejador: espera na triagem + ida ao terminal + descarga
export const VIAGENS_MAX_CARROSSEL = 3 // viagens por dia de um caminhão em carrossel

// Cota diária gratuita da TomTom (2.500 rotas/dia)
export const LIMITE_ECONOMICO = 2200
export const LIMITE_TOMTOM = 2450
