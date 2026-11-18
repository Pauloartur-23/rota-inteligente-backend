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
O relógio simulado começa andando quando o servidor sobe (1 s real = 1 min simulado). Às 18h o dia recomeça às 08:00.

## Scripts
- `npm test`: testes (Vitest) de cotas, escalonamento, motor da simulação e fila "sem sistema"
- `npm run gerar-rotas-demo`: recalcula `data/rotas-demo.json` pelo OSRM (precisa de internet); essas rotas são a reserva offline

## API
- `GET /api/mapa/estado`: terminais, triagens, navios, empresas, caminhões, rotas e comparação "sem sistema"
- `POST /api/terminais/:id/pausar { motivo }` e `POST /api/terminais/:id/retomar`
- `POST /api/triagens/:id/ler { codigo }`: lê o QR do motorista (código de acesso da cota) e põe o caminhão na primeira vaga livre
- `POST /api/triagens/:id/liberar/:caminhaoId`: a triagem libera o caminhão em atendimento para o terminal (a vaga fica livre)
- `POST /api/triagens/:id/vagas/:vaga { estado }`: `disponivel`, `pausada` ou `indisponivel` (vaga ocupada só volta a disponível depois de liberar o caminhão)
- `GET /api/transito/incidentes` e `GET /api/transito/tiles/:z/:x/:y`: TomTom, só com `TOMTOM_API_KEY`
- Socket.IO: `state:update` (a cada minuto simulado) e `alerta`

## Documentos
- `docs/PROMPT.md`: especificação completa do hackathon
- `CONTEXTO.md`: histórico e decisões técnicas
- `DADOS-POR-PERFIL.md`: quais dados cada perfil (motorista, cliente, transportadora, porto) vai ver
