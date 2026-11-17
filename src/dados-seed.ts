// Dados de exemplo do prompt (docs/PROMPT.md, "Seed"). Coordenadas aproximadas: a equipe ajusta para os pontos reais.

export const TERMINAL_SEED = {
  nome: 'Terminal Graneleiro SFS',
  lat: -26.24,
  lng: -48.638,
  capacidadeDescargaPorHora: 10,
  vagasPatio: 40,
}

export const CIDADES = {
  joinville: { nome: 'Joinville', lat: -26.3045, lng: -48.8487 },
  jaragua: { nome: 'Jaraguá do Sul', lat: -26.4851, lng: -49.0713 },
  mafra: { nome: 'Mafra', lat: -26.1114, lng: -49.8054 },
  canoinhas: { nome: 'Canoinhas', lat: -26.1766, lng: -50.39 },
  pontaGrossa: { nome: 'Ponta Grossa', lat: -25.095, lng: -50.1619 },
}

/** Centro de Araquari (Nominatim): o trecho urbano da BR-280 usado no trânsito simulado. */
export const ARAQUARI = { lat: -26.3703, lng: -48.7211 }

// Cada empresa despacha da própria cidade: soja vem do interior (cheia), fertilizante é buscado perto do porto (vazio).
export const EMPRESAS_SEED = [
  { nome: 'Empresa A', tipo: 'exportador', cidade: CIDADES.pontaGrossa },
  { nome: 'Empresa B', tipo: 'cooperativa', cidade: CIDADES.canoinhas },
  { nome: 'Empresa C', tipo: 'exportador', cidade: CIDADES.mafra },
  { nome: 'Empresa D', tipo: 'importador', cidade: CIDADES.joinville },
  { nome: 'Empresa E', tipo: 'importador', cidade: CIDADES.jaragua },
] as const

export const NAVIOS_SEED = [
  {
    nome: 'MV Babitonga Star',
    tipoOperacao: 'exportacao',
    produto: 'Soja',
    toneladasTotais: 60000,
    atracaEmDias: 2,
    status: 'programado',
    // [empresa, toneladas no navio, toneladas já no armazém]
    participacoes: [['Empresa A', 30000, 20000], ['Empresa B', 18000, 3000], ['Empresa C', 12000, 2000]],
  },
  {
    nome: 'MV Ilha Bela',
    tipoOperacao: 'importacao',
    produto: 'Fertilizante',
    toneladasTotais: 20000,
    atracaEmDias: -1, // já atracado: a carga está sendo retirada
    status: 'atracado',
    // [empresa, toneladas no navio, toneladas já retiradas]
    participacoes: [['Empresa D', 12000, 0], ['Empresa E', 8000, 0]],
  },
] as const

export const CAMINHOES_POR_EMPRESA = 12
