# Rota Inteligente – Backend

API e simulação do protótipo do Hackathon de São Francisco do Sul (SC): fila online por cotas para os caminhões do porto.
*"O caminhão não espera na estrada. Espera onde está e sai na hora certa."*

O frontend fica em [HackSFS/rota-inteligente-frontend](https://github.com/HackSFS/rota-inteligente-frontend).

## Rodar
```bash
npm install --fetch-retries=5
npx prisma generate               # o npm 11 bloqueia o postinstall do Prisma
cp .env.example .env              # opcional: TOMTOM_API_KEY
npm run seed                      # cria o banco SQLite (prisma/dev.db) e os dados de exemplo
npm run dev                       # API e Socket.IO em http://localhost:3001
```
O relógio simulado começa andando quando o servidor sobe (2 s reais = 1 min simulado, `MS_POR_MINUTO`). Às 18h o dia recomeça às 08:00.

## Scripts
- `npm test`: testes (Vitest) de cotas, escalonamento, motor da simulação e fila "sem sistema"
- `npm run gerar-rotas-demo`: recalcula `data/rotas-demo.json` pelo OSRM (precisa de internet); essas rotas são a reserva offline

## API
- `GET /api/mapa/estado`: terminais, navios, empresas, caminhões, rotas e comparação "sem sistema"
- `POST /api/terminais/:id/pausar { motivo }` e `POST /api/terminais/:id/retomar`
- Triagem (perfil triagem da própria triagem, ou admin): `POST /api/triagens/:id/ler { codigo }` lê o QR do motorista (código de acesso da cota) e põe o caminhão na primeira vaga livre; `POST /api/triagens/:id/liberar/:caminhaoId` libera para o terminal; `POST /api/triagens/:id/vagas/:vaga { estado }` marca a vaga como `disponivel`, `pausada` ou `indisponivel`. Nada é automático: o terminal só chama quem a triagem liberou
- Porto e terminal: `GET/POST/PUT/DELETE /api/transportadoras` (delete em cascata), `PUT /api/terminais/:id/cota-diaria`, `PUT /api/terminais/:id/distribuicao` e `GET /api/porto/painel`
- Locais e rotas: `GET /api/locais`, `PUT /api/locais/:tipo/:id` (admin), `POST /api/rotas/trajeto { lat, lng, terminalId }` (origem → triagem → terminal) e `GET /api/geocode?q=`
- Cliente: `GET /api/pedidos/:codigo` (aberto, como código de rastreio): o pedido (carga do cliente num navio) e as viagens dos caminhões dele. O código (`PED-XXXXX`) aparece em Porto > Pedidos e navios
- `GET /api/transito/incidentes` e `GET /api/transito/tiles/:z/:x/:y`: TomTom, só com `TOMTOM_API_KEY`

### Rotas (src/services/routing.ts)
Ordem dos provedores: **TomTom** (só com `TOMTOM_API_KEY`: rota de caminhão de 57 t e 19,8 m, trânsito previsto para o horário da chegada e trechos coloridos pela gravidade) → **OSRM** público (sem trânsito) → **Demo** (rotas salvas + trânsito simulado, sem internet). Se um falha, o próximo assume. `ROTAS_PROVEDOR=demo` força só a Demo.
Cota gratuita da TomTom: a partir de 2.200 rotas no dia o cache vale 30 min (modo econômico) em vez de 10; a partir de 2.450 o sistema passa para o OSRM.
- Socket.IO: `state:update` (a cada minuto simulado) e `alerta`

### Login e cadastro
Perfis: `admin` (porto), `cliente`, `transportadora`, `terminal`, `triagem`, `operador` e `motorista`. As rotas protegidas pedem `Authorization: Bearer <token>`.

- `POST /api/auth/cadastro`: a entidade pede cadastro com os dados do tipo dela (fica `pendente`)
- `POST /api/auth/login { email, senha }` → `{ token, usuario }`; `GET /api/auth/eu`; `POST /api/auth/sair`
- `GET /api/admin/cadastros?status=pendente`, `POST /api/admin/cadastros/:id/aprovar` e `/recusar { motivo }` (admin). Ao aprovar, login e senha gerada vão por email
- `GET` e `POST /api/transportadora/equipe` (transportadora): cadastra operadores e motoristas, que também recebem login e senha por email; `DELETE /api/transportadora/equipe/:id` apaga
- Área da transportadora em `src/routes/transportadora.ts`: viagens (rota, atribuir motorista), equipe (situação, reenviar acesso), alertas, comparação com e sem sistema, perfil (editar contato), frota e registro de atividades. O operador vê e atribui motoristas; só a transportadora cadastra, apaga e edita
- `POST /api/auth/senha { atual, nova }`: qualquer usuário troca a própria senha

Os caminhões do seed são repartidos entre as transportadoras aprovadas (`src/services/transportadoras.ts`), de novo a cada seed e a cada transportadora aprovada.

O primeiro admin é criado ao subir o servidor (`ADMIN_EMAIL` e `ADMIN_SENHA` no `.env`; sem senha, uma é gerada e mostrada no console). Os emails saem pela API da Brevo (`BREVO_API_KEY` e `EMAIL_REMETENTE`, um remetente verificado na Brevo); sem a chave, aparecem só no console do servidor. O mapa ainda é público.

## Documentos
- `docs/PROMPT.md`: especificação completa do hackathon
- `CONTEXTO.md`: histórico e decisões técnicas
- `DADOS-POR-PERFIL.md`: quais dados cada perfil (motorista, cliente, transportadora, porto) vai ver

## Deploy no Render
O `render.yaml` já descreve o serviço (Render > **New > Blueprint** > este repositório, branch `dev`).
- Build: `npm ci --include=dev`. Start: `npx prisma db push --skip-generate --accept-data-loss && npm start`.
- Preencha no painel: `ADMIN_SENHA`, `TOMTOM_API_KEY`, `FRONTEND_URL` (endereço do site na Vercel) e, se quiser, `BREVO_API_KEY`, `EMAIL_REMETENTE` e `TESTE_SENHA`.
- SQLite no disco do serviço: no plano grátis o banco recomeça a cada deploy ou reinício (o seed recria o dia sozinho; cadastros aprovados se perdem). O serviço grátis dorme após 15 min sem acesso e leva ~1 min para acordar.
