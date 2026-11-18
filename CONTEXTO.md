# Contexto do projeto (handoff para continuar em outro PC)

Última atualização: 2026-11-17 (Porto, Terminal, localização e triagens). Leia este arquivo e depois `docs/PROMPT.md` (a especificação completa).

## O que é
Protótipo para o **Hackathon de São Francisco do Sul (SC)**, desafio "Logística – Rota Inteligente: do porto à rodovia".
**Rota Inteligente – Porto de São Francisco do Sul**: fila online por cotas para caminhões. O caminhão espera na origem
e só sai quando há capacidade real no terminal, com horário escalonado e hora de saída calculada pela rota com trânsito.
Pitch: *"O caminhão não espera na estrada. Espera onde está e sai na hora certa."*
Contexto do problema, referências (Carga Online/Paranaguá, STOP 5.0, Cheguei) e diferenciais estão em `docs/PROMPT.md`.

## Porto e Terminal (branch `feat/porto-terminal`, 2026-11-17)
### Fluxo das cotas (como o Carga Online de Paranaguá)
**Porto → Terminal → Transportadora → Caminhão.**
1. O **porto** dá a cada terminal uma **cota diária** (`Terminal.cotaDiaria`). No Carga Online, o porto calcula essa cota pela produtividade do terminal, ou seja, pela velocidade com que ele descarrega e embarca.
2. O **terminal** divide essa cota entre as **transportadoras** (`CotaTransportadora`). A soma não pode passar da cota diária, e o backend recusa se passar.
3. Ao gerar as cotas do dia (`gerarCotasDoTerminal`), o terminal nunca passa de `min(capacidade, cotaDiaria)`. Cada cota vai para o primeiro caminhão da fila (FIFO) cuja transportadora ainda tem saldo (`proximoCaminhao` em `services/cotas.ts`, com teste). A cota que sobra sem caminhão vai para o pool.
4. Se o terminal ainda não fez a divisão, a fila não tem limite por transportadora. Mudanças na divisão valem para as cotas geradas no próximo dia (08:00).

Sobre o Carga Online:
- O caminhão só sai da origem com agendamento de dia e hora. O motorista recebe o aviso por SMS.
- O Pátio de Triagem só aceita caminhões liberados pelo sistema.
- Para liberar, a carga precisa estar cadastrada, o terminal precisa ter espaço no armazém e precisa haver navio nomeado.
- O teto diário passou de 1,6 mil para 2,3 mil caminhões em 2025. Desde 2011 não há fila na BR-277.

### Modelo
- `Transportadora`: nome, `cnpj` (único), rntrc, cidade, telefone, email.
- `Caminhao.transportadoraId`: o caminhão pertence a uma transportadora. `Caminhao.empresaId` continua sendo o dono da carga.
- Exclusão em cascata: apagar a transportadora apaga os caminhões dela, as rotas e a divisão de cotas. As cotas `atribuida` desses caminhões voltam ao pool (`disponivel`, sem caminhão), e `Cota.caminhao` passa a usar `onDelete: SetNull`.
- O seed cria 4 transportadoras (cotas 12/10/10/8) e reparte os caminhões de cada empresa em rodízio. **No recomeço das 18h, as transportadoras, a cota diária e a divisão são preservadas.** Só a simulação recomeça.

### API (`src/routes/porto.ts`)
- `GET/POST /api/transportadoras`, `PUT/DELETE /api/transportadoras/:id`. O DELETE é em cascata e devolve `{ caminhoesRemovidos, cotasDevolvidas }`.
- `PUT /api/terminais/:id/cota-diaria { cotaDiaria }` (porto): recusa um valor menor que a soma já dividida pelo terminal.
- `PUT /api/terminais/:id/distribuicao { itens: [{ transportadoraId, quantidade }] }` (terminal): substitui a divisão inteira.
- `GET /api/porto/painel`: devolve os terminais (cota diária, cotas de hoje, pool, divisão com `usadasHoje`) e os navios com os pedidos (`Participacao`: toneladas feitas e caminhões com cota e seus status).
- `GET /api/mapa/estado` agora traz `transportadoras` e `caminhoes[].transportadoraId`.
- **Sem login** nesta branch. A `feat/login-registro` traz `exige('admin')`. Ao juntar as duas, é preciso proteger estas rotas e decidir se a `Transportadora` vira a `Organizacao` do tipo transportadora daquela branch.

### Frontend
- **/porto**: menu lateral com quatro páginas:
  - **Fila no mapa**: todos os caminhões, com filtro por transportadora, pelos 10, 50 ou 100 primeiros da fila, por etapa e por placa. A lista mostra a posição real na fila, e o mapa enquadra os filtrados.
  - **Pedidos e navios**: progresso de cada navio e de cada pedido, com a barra de etapas dos caminhões e a divisão por transportadora.
  - **Transportadoras**: CRUD com máscara de CNPJ e confirmação da exclusão em cascata.
  - **Cotas dos terminais**: o porto define a cota diária e vê a divisão.
- **/terminal**: seletor do terminal e três páginas:
  - **Fila no mapa**: só os caminhões do terminal.
  - **Cotas e imprevistos**: divide a cota entre as transportadoras com +/−, o botão "Dividir pela frota" e as ações pausar/retomar.
  - **Pedidos e navios**: só os navios do terminal.
- Componentes: `FilaMapa.vue`, `PainelLayout.vue`, `stores/painel.ts`, que recarrega o painel a cada 5 s. A ordem da fila fica em `ordemDaFila` (`status.ts`): primeiro quem está descarregando, depois chamado, pátio, estrada, liberado, sem cota e perdeu a vaga. Dentro de cada etapa, ordena pela janela.
- Windows: se o `vite` não subir com erro do `rolldown`, rode `npm i --no-save @rolldown/binding-win32-x64-msvc@<versão do rolldown>`. O lockfile foi gerado em outro sistema.

## Localização, triagens e login (2026-11-17, mesma branch)
A branch `feat/login-registro` (login, pedido de cadastro, aprovação pelo porto) foi juntada nesta. Agora tudo que aparece no mapa tem localização própria, e a rota do caminhão passa pela triagem do terminal dele.

### Cadastro → aprovação → operação
- O pedido de cadastro (`POST /api/auth/cadastro`) agora exige **`lat`/`lng`** e aceita `endereco`. A tela de cadastro tem um seletor no mapa (`SeletorLocal.vue`): busca o endereço pelo `GET /api/geocode?q=` (Nominatim, só Brasil) e permite clicar ou arrastar o ícone.
- Quando o porto aprova (`/admin/cadastros/:id/aprovar`), `services/entidades.ts` cria a entidade da operação com aquele ponto, na mesma transação do usuário:
  - cliente vira `Empresa`;
  - transportadora vira `Transportadora`;
  - terminal vira `Terminal`, usando a triagem mais perto;
  - triagem vira `Triagem`.

  Todas ficam com `organizacaoId` (único) e os mapas recarregam.
- No recomeço das 18h, o seed só apaga o que não tem `organizacaoId`, então as entidades aprovadas ficam. Terminais aprovados que usavam a triagem do seed voltam a usá-la.

### Modelo
- `Triagem` (nova): nome, endereço, lat/lng, `raioKm` (cerca virtual) e vagas. **Substitui a constante `PATIO`**, que saiu do `config.ts`. A triagem do seed fica em `TRIAGEM_SEED` (`dados-seed.ts`).
- `Terminal.triagemId`: por onde passam os caminhões do terminal. Também ganhou `endereco` e `organizacaoId`.
- `Transportadora`: `endereco`, `lat`, `lng` (garagem) e `organizacaoId`.
- `Empresa.organizacaoId`; `Organizacao`: `endereco`, `lat`, `lng`.
- Porto: ponto fixo `PORTO` no `config.ts` (aproximado, a equipe ajusta).

### Rotas: origem → triagem → terminal
- 1º trecho: a rota de cada caminhão vai da origem até a **triagem do terminal dele** (`replanejar` em `plano.ts`).
- 2º trecho: triagem → terminal, quando o caminhão é chamado. `caminhoTriagemTerminal` em `routing.ts` resolve esse trecho assim:
  - a dupla do seed usa o caminho salvo nas rotas demo;
  - uma dupla nova começa em linha reta e troca pelo caminho do OSRM quando ele responde (uma busca por dupla, em memória).
- Terminal sem triagem: a cerca e a espera ficam no próprio terminal (`triagemDo`).
- Motor (`sim/motor.ts`):
  - cada terminal tem a própria triagem (cerca com o `raioKm` dela, vagas e caminho até o terminal);
  - chegar ao fim da rota também conta como entrar na cerca, porque o porto pode mover a triagem com o caminhão já na estrada.
- `POST /api/rotas/trajeto { lat, lng, terminalId, chegada? }` (logado): trajeto completo de qualquer ponto, como a posição do motorista. Devolve os dois trechos (km, minutos e polyline em [lng, lat]), a hora de saída e a chegada na triagem.
- Mexer no local de um terminal ou de uma triagem recalcula rotas e horas de saída de quem ainda não saiu.

### API nova ou protegida
- `GET /api/locais` e `PUT /api/locais/:tipo/:id { lat, lng, endereco?, triagemId? (terminal), raioKm? (triagem) }`: só admin.
- `GET /api/mapa/estado` agora traz:
  - `porto`;
  - `triagens[]`;
  - `terminais[].triagemId` e `terminais[].caminhoTriagem` (2º trecho em [lng, lat]);
  - `transportadoras[].lat/lng/cidade`.

  O campo `patio` saiu: use `triagens`.
- Acesso por perfil:
  - CRUD de transportadoras e cota diária: `admin`;
  - divisão das cotas e pausar/retomar: `terminal` (só o terminal da própria organização) ou `admin`;
  - painel: `terminal` ou `admin`.

### Frontend
- `src/marcadores.ts`: ícones de porto, terminal, triagem, transportadora e cliente, os mesmos em todos os mapas, mais `camadasDosLocais` (cercas das triagens e o trecho triagem → terminal em verde). O mapa da operação e a fila usam esse módulo.
- **/porto/locais** (Locais e rotas):
  - mapa com todos os ícones e legenda;
  - lista para mover cada ponto e trocar a triagem de cada terminal;
  - "Simular trajeto do motorista": clica na origem e vê o trecho azul (origem → triagem) e o verde (triagem → terminal), com km, tempo e hora de saída.
- **/porto/cadastros**: a tela de aprovação da branch de login, agora no menu do porto. `/admin` redireciona para ela.
- `/porto` exige o perfil admin; `/terminal` exige terminal ou admin. O usuário do terminal fica no terminal dele; o admin escolhe.
- O CSS `.pagina-simples` (telas de login) não se aplica dentro de `.seletor-local`.

## Volta, carrossel e movimento suave (2026-11-17, mesma branch)
### Velocidade
O relógio simulado anda **1 minuto a cada 2 s reais** (`MS_POR_MINUTO` em `config.ts`). Antes era 1 s. O dia de 08:00 às 18:00 leva cerca de 20 min. O dia também recomeça assim que nenhum caminhão tem mais o que fazer (depois das 09:00), então o mapa nunca fica parado.

### Filas no mapa e vista inclinada
- Os mapas começam inclinados (45°, `INCLINACAO` em `MapaBase.vue`), e a vista "Região" e o "Enquadrar filtrados" mantêm essa inclinação.
- `movimento.ts` desenha **sem caminhão em cima de caminhão**. O espaço mínimo é o comprimento do caminhão *na tela* no zoom atual (`pxPorMetro`), vezes 1,15.
  - Na estrada, no mesmo caminho, quem vem atrás espera o da frente.
  - Onde rotas diferentes entram na mesma estrada (mesmo sentido, ±35°), quem tem mais estrada pela frente espera.
  - Parados a menos de 600 m uns dos outros (garagem, triagem, berços) formam fileiras de 4, virados para leste, com a fila crescendo para oeste.
  - De perto, quando o caminhão fica menor que a vaga de 45 m, as vagas do servidor são usadas como estão.
  - É só desenho: o servidor segue com a posição real.

### Modelo do porto e Minha conta
- `public/models/porto-low-poly.glb`: aparece no ponto do porto e em cada terminal, com uns 500 m de largura e no mínimo cerca de 60 px de longe (`camadasDosLocais` em `marcadores.ts`). Os rótulos ficam ao lado. `LUZES` foi exportado de `marcadores.ts` para a página Locais.
- **/conta**: cabeçalho com iniciais, perfil e organização; atalhos por perfil; "Meus dados" (nome editável, email só pelo porto); "Segurança" (trocar senha); Sair.
- API nova: `PATCH /api/auth/eu { nome }` e `POST /api/auth/senha { atual, nova }`. A senha nova precisa ter 8 caracteres ou mais. Ao trocar a senha, as outras sessões do usuário são encerradas.

### Desenho das rotas, cores e cerca
- As rotas do OSRM são simplificadas com tolerância de **2 m** (`buscarRotaOsrm`). Antes eram 15 m, e as rotatórias viravam quadrados. `data/rotas-demo.json` foi gerado de novo com essa tolerância e já inclui as garagens.
- Triagem → terminal: o caminho do OSRM vale assim que ele responde. O salvo nas rotas demo só é usado enquanto isso ou no modo `ROTAS_PROVEDOR=demo`.
- A cerca da triagem do seed caiu para **1 km**, que também é o padrão de uma triagem nova (`RAIO_CERCA_KM` e o default do schema).
- Cada transportadora tem uma cor de rota (`coresDasTransportadoras` em `status.ts`, ordem pelo id).
  - O mapa da operação mostra a legenda.
  - Na Fila no mapa, filtrar uma transportadora mostra só as rotas dela, de todos os caminhões dela no mapa, saindo ou não.

### Origem = garagem da transportadora
No seed, cada caminhão **sai da garagem da transportadora dele e volta para ela** (`origemLat/Lng` = lat/lng da transportadora; sem garagem marcada, sai da empresa). Antes ele saía da cidade da empresa (cliente) e as transportadoras eram distribuídas em rodízio, então um caminhão da Babitonga (SFS) saía de Ponta Grossa. As vagas na origem formam uma grade por lugar (`arrumarParados`), porque caminhões de empresas diferentes dividem a mesma garagem. `gerar-rotas-demo` também calcula as rotas a partir das garagens, mas `data/rotas-demo.json` ainda não foi gerado de novo, então sem internet os caminhões da Babitonga (SFS) ficam sem rota.

### Volta
Depois de descarregar, o caminhão fica `retornando` (no front, **Voltando**, roxo) e volta pelas mesmas estradas: terminal → triagem (caminho do chamado, ao contrário) e daí:
- **para a origem**, se ainda tem viagem marcada hoje: ao chegar vira `liberado` e espera a hora de saída da próxima cota;
- **para a garagem da transportadora**, se foi a última viagem: o caminho triagem → garagem é calculado no plano (`Caminhao.garagemPolyline`; sem rota, volta para a origem). Ao chegar fica `concluido`, estacionado lá.

O tempo da volta é a distância dividida por `VELOCIDADE_VOLTA_KMH` (55). A rota da volta está em `rotaDeVolta`, em `sim/motor.ts`, e o mapa monta a mesma no front.

### Carrossel (`Caminhao.carrossel`)
Um caminhão em carrossel faz várias viagens no dia, até `VIAGENS_MAX_CARROSSEL` (3). Ele ocupa mais de um lugar na fila, por exemplo 1º agora e 42º na volta.
- **Cotas** (`gerarCotasDoTerminal`): cada cota vai primeiro para um caminhão livre da fila da empresa. Sem caminhão livre, vai para o caminhão em carrossel com menos viagens, respeitando a divisão por transportadora.
- **Janelas** (`replanejar` + `escalonar`): cada viagem tem a sua cota e a sua janela. A próxima viagem só pode sair depois do ciclo: chegada da anterior + `MIN_PATIO_DESCARGA` (40) + volta + `MIN_CARREGAMENTO` (45).
  - A viagem em andamento fica fixa.
  - As futuras são replanejadas.
  - A rota da ida só é regravada com o caminhão na origem.
- **Perdeu a vaga:** as próximas viagens do carrossel daquele caminhão também expiram.
- **Seed:** as Empresas D (Joinville) e E (Jaraguá), perto do porto, têm 4 caminhões em carrossel cada, no lugar de 12. Os de D fazem duas viagens: janela das 10h e depois a das 14h.
- **API:** `PUT /api/caminhoes/:id/carrossel { carrossel }` (admin ou a transportadora dona dele) vale a partir das próximas cotas geradas. No front há um botão no cartão do caminhão na Fila no mapa, para o admin.
- **Estado do mapa:** `caminhoes[].cotas[]` (todas as viagens do dia), `carrossel` e `garagem` (índice em `linhas`). O painel de pedidos traz uma entrada por viagem, com o status dela, e `atual` indica a viagem em andamento.

### Fila por cota
`ordemDaFila` (`status.ts`) devolve **um lugar por cota**, não por caminhão. As viagens futuras entram como liberadas, pela janela. Na lista aparece "↻ 2ª" e o cartão mostra "1º e 42º na fila". Quem volta para a garagem não está mais na fila, mas continua no mapa e no fim da lista, sem número.

### Movimento no mapa (`src/movimento.ts`)
Os caminhões não deslizam mais em linha reta entre duas posições: isso cortava curvas, saía da estrada e parava quando a atualização atrasava.
- O front anda com cada caminhão **pelo próprio caminho**, quadro a quadro: ida (`linhas[rota.linha]`), chamado (`terminais[].caminhoTriagem`) e volta (montada igual ao motor), a partir do progresso que o servidor manda a cada minuto simulado.
- O rumo sai do trecho da estrada.
- As camadas dos caminhões não usam mais `transitions`. O id delas muda quando o conjunto de caminhões muda (`chaveIds`), para nenhum caminhão deslizar até o lugar de outro, por exemplo quando o dia recomeça.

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
