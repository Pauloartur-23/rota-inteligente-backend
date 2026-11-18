// Calcula (OSRM, com internet) as rotas das cidades do seed até o pátio e salva em data/rotas-demo.json,
// para o modo demonstração funcionar offline. Uso: npm run gerar-rotas-demo
import '../tz'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { ARAQUARI, CIDADES, TERMINAL_SEED, TRANSPORTADORAS_SEED, TRIAGEM_SEED as PATIO } from '../dados-seed'
import { ARQUIVO_DEMO, buscarRotaOsrm, marcarTrechos } from '../services/routing'
import { sleep } from '../util'

// Cidades das empresas e garagens das transportadoras (os caminhões saem das garagens). Joinville primeiro: dá a BR-280.
const ORIGENS = [...Object.values(CIDADES), ...TRANSPORTADORAS_SEED.map((t) => ({ nome: t.nome, lat: t.lat, lng: t.lng }))]
const brutas = []
for (const c of ORIGENS) {
  const r = await buscarRotaOsrm(c, PATIO)
  console.log(`${c.nome.padEnd(15)} ${r.distanciaKm.toFixed(1).padStart(6)} km  ${r.duracaoMin.toFixed(0).padStart(4)} min`)
  brutas.push(r)
  await sleep(1100) // política do OSRM público: no máximo 1 requisição por segundo
}
const patioTerminal = await buscarRotaOsrm(PATIO, TERMINAL_SEED)

// Trecho crítico: a BR-280 que a rota de Joinville percorre até o porto (a última faixa contínua).
const jlle = brutas[0]
const ult = jlle.faixasBr280[jlle.faixasBr280.length - 1]
if (!ult) throw new Error('A rota de Joinville não passou pela BR-280: confira o OSRM')
const br280 = jlle.polyline.slice(ult[0], ult[1] + 1)

const rotas = brutas.map((r) => marcarTrechos(r, br280, ARAQUARI))
for (const [i, r] of rotas.entries()) {
  const nome = ORIGENS[i].nome
  const km = (f: [number, number][]) => f.reduce((s, [a, b]) => s + (b - a), 0)
  console.log(`${nome.padEnd(15)} vértices ${r.polyline.length}, trecho crítico ${r.br280.length} faixa(s)/${km(r.br280)} seg, Araquari ${r.araquari.length}`)
}

mkdirSync(dirname(ARQUIVO_DEMO), { recursive: true })
writeFileSync(ARQUIVO_DEMO, JSON.stringify({ geradoEm: new Date().toISOString(), br280, patioTerminal: patioTerminal.polyline, rotas }))
console.log(`Salvo em ${ARQUIVO_DEMO}`)
