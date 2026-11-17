import 'dotenv/config'

export const PORT = Number(process.env.PORT) || 3001
export const TOMTOM_API_KEY = process.env.TOMTOM_API_KEY?.trim() || ''
export const ROTAS_PROVEDOR = process.env.ROTAS_PROVEDOR?.trim() || '' // "demo" força o modo offline

// Pátio de triagem perto do fim da BR-280 no Rocio Grande (aproximado: a equipe ajusta para o ponto real).
export const PATIO = { nome: 'Pátio de triagem – Rocio Grande', lat: -26.2725, lng: -48.6415 }
export const RAIO_CERCA_KM = 2

export const HORAS_OPERACAO = 8
export const TON_POR_CAMINHAO = 37
export const MARGEM_SAIDA_MIN = 15
export const TOLERANCIA_MIN = 60
export const PAUSA_PADRAO_MIN = 120

// Simulação do pátio: berços de descarga em paralelo por terminal
export const BERCOS_DESCARGA = 2
export const MIN_CHAMADO_ATE_DESCARGA = 5

// Cota diária gratuita da TomTom (2.500 rotas/dia)
export const LIMITE_ECONOMICO = 2200
export const LIMITE_TOMTOM = 2450
