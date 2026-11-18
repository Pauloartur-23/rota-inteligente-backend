# Dados por perfil

A tela do mapa mostra só o mapa. Os dados que apareciam nos painéis ficam no backend e voltam para a interface do perfil certo quando ela for feita: o que o porto precisa ver não é o que o motorista precisa ver.

**Login (a fazer):** cada perfil entra na própria interface. Hoje não há autenticação; a API devolve tudo para quem pedir.

## Perfis

| Perfil | Quem é | Interface (futura) |
|---|---|---|
| Motorista | dirige um caminhão | a própria viagem: "saia às HH:MM", rota, QR code |
| Cliente | dono da carga (exportador, importador, cooperativa; hoje as Empresas A–E) | cotas recebidas, saldo no navio, fila dos caminhões |
| Transportadora | dona dos caminhões | frota, motoristas, status de cada viagem |
| Porto | autoridade portuária (admin) | `/porto`: transportadoras (CRUD), cota diária de cada terminal, fila no mapa, pedidos e navios |
| Terminal | operador do terminal | `/terminal`: divide a cota entre as transportadoras, pausa/retoma, fila e navios dele |

**Cotas:** porto → terminal (`Terminal.cotaDiaria`) → transportadora (`CotaTransportadora`) → caminhão (FIFO). Detalhes em `CONTEXTO.md`, seção "Porto e Terminal".

**Localização:** porto (fixo em `config.ts`), terminais, triagens, transportadoras e clientes têm lat/lng; o ponto vem do pedido de cadastro e vira entidade quando o porto aprova. A rota do caminhão é origem → triagem do terminal → terminal.

**Modelo:** `Transportadora` existe e `Caminhao.transportadoraId` aponta para ela; `Caminhao.empresaId` continua sendo o dono da carga (cliente). Ainda falta: Motorista como entidade (hoje é texto em `Caminhao.motorista`) e o login (branch `feat/login-registro`).

## De onde vêm os dados

Tudo sai de `GET /api/mapa/estado` (`src/services/mapa.ts`). As mudanças a cada minuto chegam pelo Socket.IO no evento `state:update` (`src/loop.ts`), e os avisos no evento `alerta` (`src/eventos.ts`).

## Quem vê o quê

✔ = vê · parcial = só o que é dele · — = não vê

| Dado | Origem (campo) | Motorista | Cliente | Transportadora | Porto |
|---|---|---|---|---|---|
| Posição e status do caminhão | `caminhoes[].lat/lng/status` | o dele | os dele | os dela | ✔ |
| Placa | `caminhoes[].placa` | o dele | os dele | os dela | ✔ |
| Janela de chegada | `caminhoes[].cota.janelaInicio/Fim` | o dele | os dele | os dela | ✔ |
| Hora de saída sugerida e real | `cota.horaSaidaSugerida`, `horaSaidaReal` | ✔ (destaque) | os dele | os dela | ✔ |
| Chegada prevista | `rota.chegadaPrevista` ou progresso × `rota.tempoComTransitoMin` | ✔ | os dele | os dela | ✔ |
| Rota desenhada, distância e tempo | `linhas[rota.linha]`, `rota.distanciaKm/tempo*` | ✔ | — | os dela | ✔ |
| Atraso por trânsito | `rota.atrasoTransitoMin`, `rota.trechos` | ✔ | — | os dela | ✔ |
| Código de acesso da guarita | `Cota.codigoAcesso` (fora da API do mapa) | ✔ (QR code) | — | — | guarita |
| Chegada e espera no pátio | `horaChegadaPatio`, `esperaPatioMin` | o dele | — | os dela | ✔ |
| Navio e operação (exportação/importação) | `navios[]`, `navioId` | ✔ | ✔ | ✔ | ✔ |
| Cotas por empresa e saldo no navio | `Cota`, `Participacao` (fora da API do mapa) | — | as dele | — | ✔ |
| Cota diária do terminal e divisão por transportadora | `GET /api/porto/painel` | — | — | a dela | ✔ (terminal: a dele) |
| Pedidos e progresso dos navios | `GET /api/porto/painel` (`navios[].pedidos`) | — | os dele | — | ✔ (terminal: os dele) |
| Status do terminal e pausa | `terminais[].status/motivoPausa/pausaAte` | aviso de pausa | aviso | aviso | ✔ (pausa/retoma) |
| Capacidade e vagas do pátio | `terminais[].capacidadeDescargaPorHora/vagasPatio` | — | — | — | ✔ |
| Contagem por status | calculada de `caminhoes[].status` | — | os dele | os dela | ✔ |
| Comparação "sem sistema" | `semSistema.fila` (fila por minuto desde 08:00) | — | — | — | ✔ e painel público |
| Provedor de rotas | `provedor` (osrm, demo ou tomtom) | — | — | — | ✔ |
| Alertas (pausa, recálculo, vaga perdida) | evento `alerta` | os dele | os dele | os dela | ✔ |

## O que saiu da tela do mapa (para trazer de volta)

- **Painel "Caminhões":** busca, etapas, contagem por status, filtros por empresa e navio, lista. Vai para Porto, Transportadora e Cliente, cada um filtrado.
- **Cartão do terminal com pausar/retomar:** vai para Porto. Os endpoints continuam: `POST /api/terminais/:id/pausar { motivo }` e `/retomar`.
- **Cartão do caminhão selecionado com "Seguir caminhão":** vai para Motorista e Transportadora.
- **Banner de terminal pausado:** vai para todos, como aviso.
- **Cartão "sem sistema":** vai para Porto e para o painel público.
- **Barra superior:** relógio, play, +15 min, +1 h, tempo real, reiniciar, provedor e sino. Foi removida no front e no back. O relógio agora roda sozinho desde que o servidor sobe, e às 18h o dia recomeça às 08:00.

Os formatadores (`hora`, `previsaoChegada`, `resumo`, `operacao`) e as cores de status continuam em `frontend/src/status.ts`.
