// Dados de exemplo do prompt (docs/PROMPT.md, "Seed"). Coordenadas aproximadas: a equipe ajusta para os pontos reais.

// Pátio de triagem perto do fim da BR-280 no Rocio Grande (aproximado: a equipe ajusta para o ponto real).
export const TRIAGEM_SEED = { nome: 'Pátio de triagem – Rocio Grande', endereco: 'BR-280, Rocio Grande, São Francisco do Sul', lat: -26.2725, lng: -48.6415, raioKm: 1, vagasPatio: 80 }

export const TERMINAL_SEED = {
  endereco: 'Porto de São Francisco do Sul',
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
  // D e E ficam perto do porto (~1 h): poucos caminhões em carrossel fazem várias viagens no dia
  { nome: 'Empresa D', tipo: 'importador', cidade: CIDADES.joinville, caminhoes: 4, carrossel: true },
  { nome: 'Empresa E', tipo: 'importador', cidade: CIDADES.jaragua, caminhoes: 4, carrossel: true },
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

// Transportadoras (donas dos caminhões; lat/lng = garagem, aproximada) e quanto da cota diária do terminal cada uma recebe (soma = 40).
// Os caminhões de cada empresa são repartidos entre elas em rodízio.
export const TRANSPORTADORAS_SEED = [
  { nome: 'Transportes Babitonga', cnpj: '12.345.678/0001-01', rntrc: '048123456', cidade: 'São Francisco do Sul', lat: -26.258, lng: -48.626, cota: 12 },
  { nome: 'Rodo Norte SC', cnpj: '23.456.789/0001-02', rntrc: '048234567', cidade: 'Joinville', lat: -26.27, lng: -48.846, cota: 10 },
  { nome: 'Expresso Planalto', cnpj: '34.567.890/0001-03', rntrc: '041345678', cidade: 'Ponta Grossa', lat: -25.08, lng: -50.15, cota: 10 },
  { nome: 'Log Sul Cargas', cnpj: '45.678.901/0001-04', rntrc: '047456789', cidade: 'Mafra', lat: -26.115, lng: -49.795, cota: 8 },
] as const
