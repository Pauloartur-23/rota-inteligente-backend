# Contexto do projeto (handoff para continuar em outro PC)

Última atualização: 2026-11-17. Leia este arquivo e depois `docs/PROMPT.md` (a especificação completa).

## O que é
Protótipo para o **Hackathon de São Francisco do Sul (SC)**, desafio "Logística – Rota Inteligente: do porto à rodovia".
**Rota Inteligente – Porto de São Francisco do Sul**: fila online por cotas para caminhões. O caminhão espera na origem
e só sai quando há capacidade real no terminal, com horário escalonado e hora de saída calculada pela rota com trânsito.
Pitch: *"O caminhão não espera na estrada. Espera onde está e sai na hora certa."*
Contexto do problema, referências (Carga Online/Paranaguá, STOP 5.0, Cheguei) e diferenciais estão em `docs/PROMPT.md`.

## Como foi a conversa até aqui
1. Começamos com um mapa de teste (Vue + MapLibre + deck.gl, caminhões 3D placeholder, WebSocket simulando 9 caminhões em São Paulo). Funcionou.
2. Você colou o prompt do hackathon (full-stack). Eu respondi duas dúvidas e você decidiu:
   - **Mapa**: usar a base que já fizemos (**MapLibre + deck.gl**, estilo claro do OpenFreeMap, caminhões 3D), em vez de Leaflet. O template da página do mapa não veio no texto (ficou o marcador "[COLE AQUI...]"). Se você tiver um template, cole e ajustamos a página do mapa.
   - **Texto cortado**: o roteiro do modo apresentação terminava em "7. Um caminh." Completei como: *um caminhão atrasa, perde a vaga e a cota passa para o próximo caminhão da mesma empresa*.
3. Reorganizei o projeto como monorepo (`/backend`, `/frontend`), instalei as dependências e comecei o backend.

## Estado atual
### Pronto
- Monorepo com npm workspaces (`package.json` raiz: `dev`, `seed`, `test`, `gerar-rotas-demo`, `build`).
- `backend/prisma/schema.prisma`: **todos os modelos** do prompt (Terminal, Navio, Participacao, Empresa, Caminhao, Rota, Cota, Evento, UsoApi). SQLite em `prisma/dev.db`. Acrescentei `Terminal.pausaAte`, `Caminhao.terminalId/heading/statusDesde/esperaPatioMin`, `Rota.trechos`.
- `backend/src/`: `config.ts` (constantes e pátio), `db.ts`, `tz.ts` (fuso America/Sao_Paulo), `util.ts` (geodésia, polyline, simplificação, lotes), `relogio.ts` (relógio simulado), `eventos.ts` (Socket.IO + registro de Evento). `backend/.env.example`.
- `frontend/package.json` com as dependências (Vue 3, Pinia, Vue Router, Tailwind 4, MapLibre, deck.gl, qrcode, socket.io-client). `frontend/public/models/` reservado para os `.glb`.
- Dependências instaladas e `prisma generate` rodou (Prisma 6.19.3).

### Falta fazer (nesta ordem)
**Backend** (`backend/src/`)
1. `services/cotas.ts` + testes Vitest (`cotas.test.ts`): capacidade, saldo (ceil(t/37)), divisão proporcional com sobras para o maior saldo, FIFO por `ordemFila`, pool, pausa zera capacidade, vários navios por atracação. Endpoint de explicação passo a passo.
2. `services/routing.ts`: interface `calcularRota` e adaptadores `TomTomAdapter`, `OsrmAdapter`, `DemoAdapter`; cache por (origem arredondada, destino, faixa de 15 min); contador `UsoApi` (econômico a 2.200, OSRM a 2.450); geocodificação (TomTom, reserva Nominatim); incidentes de trânsito com cache de 5 min. `scripts/gerar-rotas-demo.ts` e `data/rotas-demo.json` com trânsito simulado.
3. Escalonamento de janelas (1 h, máx. capacidade/h), hora de saída = partida − 15 min, tolerância 60 min (`perdeu_vaga`, cota passa para o próximo da empresa ou pool), geofence de 2 km, recálculo de rotas (15 min antes de sair, 10 min a caminho; mudança > 5 min notifica).
4. Laço principal (`loop.ts`): tick de 1 s real = 1 min simulado, movimento sobre a polyline, status, emite `clock:tick` e `state:update`.
5. API Express + Zod + Socket.IO (`index.ts`, `routes/`): todos os endpoints do prompt (clock, terminais, navios, empresas, caminhões, cotas, rotas, fila, geocode, trânsito, guarita, pátio, painel, mapa, demo, seed). Pausar/retomar terminal recalcula janelas e rotas.
6. `seed.ts` e `seed-cli.ts`: terminal, 2 navios, empresas A–E, 60 caminhões (origens Joinville, Jaraguá do Sul, Mafra, Canoinhas, Ponta Grossa). O `npm run seed` já aponta para `src/seed-cli.ts`.
7. `POST /api/demo/rodar`: roteiro automático (cotas → rotas → saídas escalonadas → chuva às 15h pausa o terminal → recálculo e alertas → trânsito na BR-280 antecipa saídas → um caminhão perde a vaga e a cota passa para o próximo → pool).

**Frontend** (`frontend/`): ainda **não existe código** além do `package.json`.
- Base: `vite.config.ts` (plugins vue + tailwind, `optimizeDeps.exclude: ['maplibre-gl']`, proxy `/api` e `/socket.io` para `localhost:3001`), `index.html`, `tsconfig`, `main.ts`, router, Pinia, cliente Socket.IO.
- Cabeçalho: seletor de perfil (Porto, Empresa A–E, Guarita, Motorista, Público), relógio com Play/Pause/+15 min/+1 h/Modo tempo real, indicador do provedor de rotas, sino de alertas.
- 7 páginas: Porto, Empresa (fila arrastável), Planejar minha saída (mobile-first), Motorista (QR code), Guarita/Pátio, Painel público, Mapa da operação (filtros, popups, banner de pausa, camada "sem sistema", trânsito/incidentes, caminhões 3D).

**Final**: `README.md` (npm install, seed, dev, chave TomTom), verificação ponta a ponta com o modo apresentação, ajuste das coordenadas reais do pátio (hoje aproximadas em `backend/src/config.ts`).

## Decisões técnicas e armadilhas (economizam tempo)
- **Prisma fixado em ^6.** O Prisma 7 mudou a configuração do datasource; o schema atual é do formato 6.
- **Vitest 3**, não 5: o npm 10.8 quebra (`edgesOut`) ao resolver o Vitest 5.
- `npm install` pode dar `ECONNRESET` baixando o Prisma; use `--fetch-retries=5`.
- **MapLibre + Vite**: precisa de `optimizeDeps.exclude: ['maplibre-gl']`, senão o worker não carrega (tela preta/branca). Importar com `import * as maplibregl from 'maplibre-gl'`.
- **Mapa base**: `https://tiles.openfreemap.org/styles/positron` (grátis, sem token). O CARTO foi bloqueado pelo filtro de rede do PC onde começamos; no outro PC talvez funcione, mas o OpenFreeMap é seguro. Zoom máximo dos tiles é 14 (o MapLibre amplia sozinho).
- **Navegador embutido do Claude Desktop não tem WebGL2**: páginas com MapLibre/deck.gl ficam pretas nele. Teste no Chrome/Firefox real, ou com `google-chrome --headless=new --use-angle=swiftshader --enable-unsafe-swiftshader` via DevTools (aguarde ~20 s).
- Placeholder dos caminhões: `SimpleMeshLayer` com `CubeGeometry`. Quando houver `.glb`, trocar por `ScenegraphLayer` (em `frontend/public/models/`); conferir a orientação (heading) com o modelo real.
- Serviços testados como acessíveis: OSRM público, Nominatim, tiles do OSM, OpenFreeMap, npm. A TomTom precisa da chave (`backend/.env`, `TOMTOM_API_KEY`); sem ela o sistema usa OSRM/demo.
- Rota real Joinville → porto (OSRM): ~46,5 km, ~57 min, passando pela BR-280 (~22,6 km).
- Evite `pkill -f` e laços `pgrep -f` no shell (matam o próprio shell ou nunca terminam). Pare processos por PID/porta.
- Fuso: `tz.ts` define `America/Sao_Paulo`; importe-o primeiro no `index.ts`.

## Como retomar no outro PC
```bash
git clone <url-do-repositório> && cd <pasta>
npm install --fetch-retries=5      # roda prisma generate no backend
cp backend/.env.example backend/.env   # opcional: coloque a TOMTOM_API_KEY
```
Depois abra o Claude Code na pasta e diga: *"Leia CONTEXTO.md e docs/PROMPT.md e continue de onde paramos, na ordem de 'Falta fazer'."*
