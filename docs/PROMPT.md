# Especificação completa (prompt original do hackathon)

> Texto colado pela equipe. Duas observações sobre ele:
> - O marcador "[COLE AQUI O CÓDIGO OU A DESCRIÇÃO DO TEMPLATE]" da página do mapa ficou vazio. Decisão: usar a base já feita (MapLibre + deck.gl, caminhões 3D, estilo claro do OpenFreeMap) em vez de Leaflet.
> - O texto terminava em "7. Um caminh.". Completado como: *um caminhão atrasa, perde a vaga e a cota passa para o próximo caminhão da mesma empresa* (depois, o pool).
> - Mudança de stack frente ao texto: mapa com **MapLibre + deck.gl** (não Leaflet/vue-leaflet). Todo o resto segue o prompt.

---

# CONTEXTO DO PROJETO

## Quem somos e para que é
Somos uma equipe participando do Hackathon de São Francisco do Sul (SC). O desafio escolhido é:
"Logística – Rota Inteligente: do porto à rodovia: propor soluções para mapear e otimizar o transporte de cargas e pessoas entre rodovias e portos, reduzindo filas, tempos de espera, custos e impactos no trânsito por meio de dados e planejamento inteligente."

Este código é um PROTÓTIPO para demonstração aos jurados. Ele precisa funcionar de ponta a ponta com dados simulados, ser visualmente claro e permitir uma apresentação ao vivo em poucos minutos. Não é um sistema de produção: priorize clareza, funcionamento e boa demonstração, não escala.

## O problema real
- O Porto de São Francisco do Sul é o maior de Santa Catarina em volume de carga. Movimenta principalmente granéis (soja, milho, fertilizantes) e aço.
- A BR-280 é o ÚNICO acesso rodoviário ao porto, ainda em pista simples. A duplicação do trecho Araquari–São Francisco está parada desde 2022.
- Chegam em média cerca de 1.100 caminhões por dia. O porto poderia receber cerca de 1.500, mas a rodovia limita a cerca de 1.000.
- Formam-se filas de caminhões na BR-280 e na SC-415, com pontos críticos perto dos terminais e no trevo BR-280/SC-415. O Ministério Público de SC abriu inquérito sobre esses engarrafamentos.
- A mesma rodovia é usada por moradores, trabalhadores e turistas (a SC-415 recebe mais de 200 mil turistas no verão).

## A causa principal (descoberta na pesquisa)
A fila aparece na estrada, mas nasce no porto: o caminhão sai da origem SEM saber se o terminal pode recebê-lo naquele momento. É um descompasso entre a chegada dos caminhões e a capacidade real do porto. Os gatilhos são:
1. Chegada desordenada: cada exportador despacha quando quer ("demanda precipitada", nas palavras do próprio porto).
2. Chuva e neblina paralisam a operação de granéis. O navio atrasa, o armazém enche, e quem já está na estrada fica parado.
3. Fila de navios: a espera média de navios de fertilizante é de 12 dias, chegando a 17.
4. Pico de safra (março e abril): todos mandam carga ao mesmo tempo.
5. Os pátios de espera são privados e fragmentados, e não há um sistema único e público que coordene todos os terminais.

## Referências que funcionaram (nossa inspiração)
- Carga Online (Porto de Paranaguá, PR): sistema público feito pela empresa de TI do governo (Celepar). O caminhão só sai da origem se houver cota, ou seja, espaço no armazém e navio programado. As cotas vão para os terminais conforme a produtividade de cada um. Acabou com as filas na BR-277 em 2011; hoje o pátio recebe mais de 2.500 caminhões por dia sem fila na rodovia.
- STOP 5.0 (Rosário, Argentina): turnos obrigatórios com faixa horária para caminhões de grãos, controle num anel de 30 km e multa para quem chega fora de hora. Cerca de 90% dos caminhões já chegam com turno.
- Cheguei (Rumo + nstech, Rondonópolis-MT): fila virtual com cerca eletrônica (GPS). O motorista vê a posição em tempo real e espera fora do terminal. A espera caiu de 11 para 2 horas.
- Port Botany (Sydney) e Vancouver: multas por atraso para os dois lados e painéis públicos com o tempo de espera por terminal.

## Nossa solução
Uma fila online por cotas, coordenada de forma neutra para todos os terminais de São Francisco do Sul:
1. O terminal informa a capacidade real (caminhões por hora, vagas no pátio, navio programado).
2. O sistema divide as cotas entre as empresas donas da carga do navio, PROPORCIONAL AO QUE CADA UMA AINDA PRECISA TRAZER (não por ordem de cadastro, para evitar que uma empresa monopolize as cotas).
3. Cada empresa ordena os próprios caminhões nas cotas que recebeu.
4. O sistema escalona a chegada em janelas por hora e calcula a "hora de sair" de cada caminhão pela rota real, com trânsito.
5. O caminhão espera na origem, não na rodovia.
6. Se chover ou o navio atrasar, o terminal aperta "pausar", e todos os horários são recalculados na hora.
7. Um painel público mostra a situação em tempo real para o porto, a prefeitura e a população.

Frase do pitch: "O caminhão não espera na estrada. Espera onde está e sai na hora certa."

## Nossos diferenciais (o protótipo precisa deixar isso evidente)
- Neutro e multi-terminal, não um app de uma única empresa.
- A cota segue a capacidade REAL e o saldo de carga de cada empresa no navio, não quem chega primeiro.
- Reage a imprevistos (chuva, atraso de navio) em tempo real.
- Calcula a hora de saída pela rota real com trânsito.
- Transparência: painel público e explicação do cálculo de cada cota.
- Funciona para exportação (o caminhão chega cheio) e importação (o caminhão chega vazio para buscar).

## Atores e glossário
- Porto / Autoridade portuária (SCPAR): dona da infraestrutura. Define a programação dos navios e o acesso.
- Terminal: o armazém onde a carga é recebida e de onde é embarcada no navio.
- Armador: dono do navio. Não participa do sistema.
- Exportador / Importador / Trading / Cooperativa: donos da carga. Recebem as cotas e cadastram os caminhões.
- Motorista: recebe o horário e o código de acesso.
- Guarita / Pátio de triagem: valida o código, organiza a espera e chama para a descarga.
- Cota: o direito de UM caminhão (uma viagem) chegar ao porto numa janela de horário.
- Janela: intervalo de 1 hora para a chegada.
- Saldo: o quanto uma empresa ainda precisa trazer (ou retirar) para o navio.
- Pool: cotas não usadas que voltam para redistribuição.

## O que NÃO fazer
- Não fazer uma fila única por ordem de cadastro entre empresas.
- Não colocar todos os caminhões no mesmo horário de chegada.
- Não depender de serviços pagos. A única chave de API é a gratuita da TomTom, e o sistema precisa funcionar sem ela (modo reserva).
- Não complicar com login real, pagamentos ou integrações externas obrigatórias.

---

# PROMPT

Crie um protótipo full-stack chamado "Rota Inteligente – Porto de São Francisco do Sul".

## Objetivo
Sistema de fila online por cotas para caminhões que levam ou buscam carga no porto. O caminhão espera na origem (empresa) e só sai quando há capacidade real no terminal, com horário de chegada escalonado e hora de saída calculada pela rota real com trânsito. Isso evita filas na BR-280.

## Stack
- Monorepo com /frontend e /backend, e um README com instruções para rodar (npm install, seed, dev) e para configurar a chave da TomTom.
- Frontend: Vue 3 (Composition API, <script setup>) + TypeScript + Vite + Pinia + Vue Router + Tailwind.
- Mapa: ~~Leaflet com @vue-leaflet/vue-leaflet~~ **(decisão: MapLibre GL + deck.gl, estilo claro OpenFreeMap)** com camada opcional de trânsito da TomTom.
- Backend: Node.js + TypeScript + Express + Prisma + SQLite (arquivo local, sem instalar banco).
- Tempo real: Socket.IO. Toda mudança no servidor emite eventos, e o frontend atualiza sem recarregar.
- QR code: biblioteca "qrcode" no frontend.
- Validação das entradas da API com Zod.
- Variáveis de ambiente no backend (.env): TOMTOM_API_KEY, PORT.

## Relógio simulado (no backend)
- O backend mantém um relógio simulado: 1 segundo real = 1 minuto simulado quando em "play".
- Endpoints: POST /api/clock/play, /pause, /advance { minutos }, /reset.
- Botão "Modo tempo real" para usar o horário real (necessário quando a rota com trânsito da TomTom estiver ativa).
- Todo cálculo usa esse relógio. A cada tick, o backend atualiza os status e as posições dos caminhões e emite "clock:tick" e "state:update".

## Modelo de dados (Prisma)
- Terminal: id, nome, lat, lng, capacidadeDescargaPorHora (10), vagasPatio (40), status ("operando" | "pausado"), motivoPausa.
- Navio: id, nome, terminalId, tipoOperacao ("exportacao" | "importacao"), produto, toneladasTotais, previsaoAtracacao, status.
- Participacao: id, navioId, empresaId, toneladasNoNavio, toneladasJaNoArmazem (na importação: toneladasJaRetiradas).
- Empresa: id, nome, tipo ("exportador" | "importador" | "cooperativa"), cidade, lat, lng.
- Caminhao: id, placa, motorista, telefone, empresaId, origemNome, origemLat, origemLng, distanciaKm, capacidadeToneladas (37), pesoKg (padrão 57000), comprimentoM (padrão 19.8), ordemFila, status ("na_fila_empresa" | "liberado" | "a_caminho" | "no_patio" | "chamado" | "descarregando" | "concluido" | "atrasado" | "perdeu_vaga"), posLat, posLng, progressoRota (0 a 1), horaSaidaReal, horaChegadaPatio.
- Rota: id, caminhaoId, provedor ("tomtom" | "osrm" | "demo"), distanciaKm, tempoSemTransitoMin, tempoComTransitoMin, atrasoTransitoMin, partidaCalculada, chegadaPrevista, polyline (JSON), calculadaEm.
- Cota: id, navioId, empresaId, caminhaoId (opcional), janelaInicio, janelaFim, horaSaidaSugerida, codigoAcesso (6 caracteres), status ("disponivel" | "atribuida" | "usada" | "expirada" | "devolvida_pool").
- Evento: id, hora, tipo, descricao, refs (JSON).
- UsoApi: data, provedor, requisicoes (controle da cota diária da TomTom).

## Algoritmo de cotas (backend, módulo /services/cotas.ts, com testes unitários em Vitest)
1. Capacidade do período: cotasDoDia = capacidadeDescargaPorHora × horas de operação restantes (padrão 8 h), limitada por vagasPatio. Terminal pausado = 0.
2. Saldo em caminhões por empresa no navio:
   - Exportação: ceil((toneladasNoNavio − toneladasJaNoArmazem) / 37)
   - Importação: ceil((toneladasNoNavio − toneladasJaRetiradas) / 37)
3. Divisão proporcional: floor(cotasDoDia × saldoEmpresa / soma dos saldos). Sobras do arredondamento vão para quem tem o maior saldo. Nunca passar do saldo da empresa.
4. Dentro da empresa: FIFO pela ordemFila (a empresa pode reordenar).
5. Pool: cota não atribuída até 1 h antes da janela é redistribuída entre as empresas do mesmo navio que ainda têm saldo.
6. Empresa com saldo zero sai da divisão.
7. Vários navios: prioridade para a atracação mais próxima.
8. Endpoint GET /api/cotas/explicacao/:navioId retorna o cálculo passo a passo (para transparência na tela).
Testes obrigatórios: a soma das cotas ≤ capacidade; nenhuma empresa recebe mais que o saldo; pausa zera a capacidade; o pool redistribui corretamente.

## Escalonamento de chegada
- Janelas de 1 h, cada uma com no máximo capacidadeDescargaPorHora caminhões.
- A hora de saída de cada caminhão vem do módulo de rotas (abaixo): horaSaidaSugerida = partida calculada pela rota com trânsito − 15 min de margem.
- Cerca virtual (geofence) de 2 km em torno do pátio: ao entrar, o status muda automaticamente para "no_patio" e é registrada a horaChegadaPatio.
- Tolerância de 60 min após a janela: depois disso, o status vira "perdeu_vaga" e a cota passa para o próximo caminhão da mesma empresa; se não houver, vai para o pool.
- Movimento simulado: quando o caminhão está "a_caminho", a cada tick progressoRota avança conforme o tempo de viagem da rota, e posLat/posLng são interpolados sobre a polyline.

## Módulo de construção de rotas com trânsito real

### Provedor
- Principal: TomTom Routing API + Traffic API (plano gratuito: 2.500 requisições/dia de rotas e 50.000 tiles/dia, sem cartão).
- A chave fica SOMENTE no backend (.env: TOMTOM_API_KEY). O frontend nunca chama a TomTom direto; tudo passa pelo backend (proxy).
- Reserva: se não houver chave, se der erro ou se a cota acabar, usar OSRM público (router.project-osrm.org, sem trânsito) e mostrar na tela o selo "estimativa sem trânsito".
- Uma camada de serviço /services/routing.ts com interface única (calcularRota) e três adaptadores (TomTomAdapter, OsrmAdapter, DemoAdapter), para trocar de provedor sem mexer no resto.

### Fluxo "Marcar saída e entrar na fila"
1. O usuário (motorista ou empresa) define o ponto de saída de três formas:
   a) "Usar minha localização" (Geolocation API do navegador);
   b) clicando no mapa;
   c) digitando um endereço (geocodificação pela TomTom Search API, com Nominatim/OpenStreetMap como reserva).
2. Escolhe o terminal de destino e informa a placa.
3. O backend coloca o caminhão na fila da empresa e o associa a uma cota (algoritmo de cotas).
4. Com a janela de chegada definida, o backend chama a TomTom calculateRoute com:
   - travelMode=truck, vehicleCommercial=true, vehicleWeight (kg), vehicleLength (m)
   - traffic=true
   - arriveAt = início da janela de chegada (a TomTom calcula considerando o trânsito previsto para aquele horário)
   - routeType=fastest, computeTravelTimeFor=all
5. Da resposta, salvar na tabela Rota: distância (km), tempo sem trânsito, tempo com trânsito, atraso causado pelo trânsito, horário de partida calculado e a geometria da rota (polyline).
6. horaSaidaSugerida = horário de partida retornado − 15 min de margem.
7. Mostrar ao usuário: "Saia às HH:MM", a rota desenhada no mapa, o tempo de viagem e o atraso por trânsito ("+12 min de trânsito na BR-280").

### Recálculo automático
- Enquanto o caminhão ainda não saiu: recalcular a rota a cada 15 min de tempo real (ou quando a janela mudar por pausa ou chuva). Se a hora de saída mudar mais de 5 min, notificar o motorista ("Saia 10 min mais cedo: trânsito em Araquari").
- Depois que saiu ("a_caminho"): recalcular a previsão de chegada a cada 10 min, usando a posição atual como origem.
- Controle de cota: contador diário de requisições à TomTom (tabela UsoApi). Ao chegar a 2.200, entrar em modo econômico (recálculo a cada 30 min) e, a 2.450, passar para o OSRM.
- Cache de rotas por (origem arredondada a 3 casas decimais, destino, faixa de 15 min) para não repetir chamadas.

### Trânsito no mapa
- Camada de trânsito ao vivo da TomTom (Traffic Flow raster tiles) sobre o mapa base, com um botão para ligar e desligar.
- Ícones de incidentes da TomTom (Traffic Incidents API) no trecho BR-101/BR-280/SC-415, atualizados a cada 5 min (bounding box limitada à região, para economizar cota).
- Rota de cada caminhão colorida por trecho conforme a velocidade (verde, amarelo, vermelho), quando o provedor fornecer.

### Modo demonstração offline
- Se não houver chave ou rede, o DemoAdapter usa rotas salvas em /backend/data/rotas-demo.json (geradas uma vez quando houver internet) e um "trânsito simulado" (por exemplo, +20 min na BR-280 entre 17h e 19h, e +10 min no trecho urbano de Araquari entre 7h e 9h), para a apresentação nunca travar.
- Script npm run gerar-rotas-demo que calcula e salva as rotas das cidades do seed até o porto.

## Imprevistos
- POST /api/terminais/:id/pausar { motivo } e /retomar.
- Pausa: caminhões que não saíram têm as janelas empurradas, e a rota e a hora de saída são recalculadas. Os que estão a caminho seguem para o pátio.
- Toda ação gera um Evento e um alerta via socket.

## API REST
- GET/POST/PATCH /api/terminais, /api/navios, /api/navios/:id/participacoes, /api/empresas, /api/caminhoes
- POST /api/cotas/gerar/:navioId · GET /api/cotas?empresaId=&navioId= · GET /api/cotas/explicacao/:navioId
- PATCH /api/caminhoes/:id/ordem · POST /api/caminhoes/:id/sair
- POST /api/rotas/calcular { origem: {lat,lng}, terminalId, chegadaDesejada } → { distanciaKm, tempoSemTransitoMin, tempoComTransitoMin, atrasoTransitoMin, partidaSugerida, polyline, provedor }
- POST /api/fila/entrar { placa, empresaId, origem: {lat,lng}, terminalId } → cria/atualiza o caminhão, atribui a cota, calcula a rota e retorna o horário de saída
- GET /api/geocode?q=endereco
- GET /api/transito/incidentes (região do porto, com cache de 5 min)
- GET /api/rotas/uso (requisições usadas hoje e provedor ativo)
- POST /api/guarita/validar { codigo } → { resultado: "ok" | "tolerancia" | "invalido", caminhao, cota }
- POST /api/patio/:caminhaoId/chamar · /concluir (concluir atualiza a Participacao)
- GET /api/painel/resumo
- GET /api/mapa/estado (terminais, pátio, caminhões com posição e status, rotas)
- POST /api/demo/rodar · POST /api/seed/reset

## Páginas do frontend
No topo: seletor de perfil (Porto | Empresa A/B/C/D/E | Guarita | Motorista | Público), o relógio simulado com Play/Pause/+15 min/+1 h/Modo tempo real, um indicador do provedor de rotas ativo (TomTom, OSRM ou Demo) e um sino de alertas.

1. Porto – "Capacidade e navios": CRUD de terminais e navios, tabela de participações, ajuste de capacidade, Pausar/Retomar, gráfico de divisão de cotas e linha do tempo das janelas.
2. Empresa – "Minhas cotas": cotas recebidas com o cálculo explicado, cadastro de caminhões (com ponto de saída no mapa), fila arrastável, status de cada caminhão e a hora de saída de cada um.
3. Planejar minha saída (mobile-first, para motorista ou empresa):
   - Mapa em tela cheia, botão "Usar minha localização", campo de endereço e seleção do terminal.
   - Botão "Entrar na fila".
   - Resultado em destaque: posição na fila, janela de chegada, "SAIA ÀS HH:MM", tempo com trânsito, atraso de trânsito e a rota desenhada.
   - Se o terminal pausar ou o trânsito mudar: alerta em tempo real com o novo horário.
4. Motorista – "Minha viagem" (mobile-first, acesso pela placa): "Saia às HH:MM" em destaque, contagem regressiva, janela, terminal, rota no mapa, atraso de trânsito, botão "Saí da empresa", QR code, aviso de pausa com o novo horário.
5. Guarita / Pátio: validação do código (verde, amarelo ou vermelho), lista do pátio com o tempo de espera, botões Chamar e Concluir.
6. Painel público – "Termômetro do porto": cards (na fila online, a caminho, no pátio, descarregando, concluídos), espera média no pátio, status dos terminais, situação do trânsito na BR-280, "Caminhões que deixaram de esperar na BR-280 hoje" e gráfico "sem sistema × com sistema".
7. Mapa – "Mapa da operação" (ver abaixo).

## Página do mapa
O template original não foi fornecido. **Decisão:** usar a base já construída (MapLibre + deck.gl, estilo claro tipo Uber, caminhões 3D com placeholders até chegarem os `.glb`) e integrar os dados e funcionalidades abaixo.

Funcionalidades:
- Mapa centralizado na região entre São Francisco do Sul e Joinville, com zoom que permita ver as origens distantes.
- Marcadores fixos: terminal(is), pátio de triagem com o círculo da cerca virtual de 2 km, empresas de origem.
- Rotas reais de cada caminhão desenhadas como polylines (do módulo de rotas), com destaque no trecho da BR-280.
- Camada de trânsito ao vivo (TomTom) e ícones de incidentes, com botão para ligar e desligar.
- Caminhões como ícones/modelos que se movem em tempo real (Socket.IO), coloridos por status: cinza = na fila da empresa, azul = liberado, laranja = a caminho, amarelo = no pátio, verde = descarregando ou concluído, vermelho = atrasado ou perdeu a vaga.
- Ao clicar num caminhão: popup com placa, empresa, status, janela, hora de saída, previsão de chegada e atraso por trânsito.
- Painel lateral com filtros (por empresa, status e navio), contadores por status e lista clicável (clicar centraliza o mapa no caminhão).
- Banner vermelho no topo quando o terminal estiver pausado, com o motivo.
- Camada opcional "sem sistema": simula todos os caminhões chegando ao mesmo tempo e mostra a fila acumulando na BR-280 (para comparação no pitch).

## Seed (dados de exemplo)
- Terminal Graneleiro SFS (lat -26.2400, lng -48.6380), com 10 caminhões por hora e 40 vagas. Pátio de triagem perto do acesso da BR-280 no Rocio Grande. (Coordenadas aproximadas: a equipe vai ajustar para os pontos reais.)
- Navio "MV Babitonga Star", exportação de soja, 60.000 t: Empresa A 30.000 t no navio / 20.000 t no armazém; Empresa B 18.000 / 3.000; Empresa C 12.000 / 2.000.
- Navio "MV Ilha Bela", importação de fertilizante, 20.000 t, para os importadores D (12.000 t) e E (8.000 t).
- 60 caminhões com origens em Joinville (-26.3045, -48.8487), Jaraguá do Sul (-26.4851, -49.0713), Mafra (-26.1114, -49.8054), Canoinhas (-26.1766, -50.3900) e Ponta Grossa (-25.0950, -50.1619).

## Modo apresentação (POST /api/demo/rodar)
Roteiro automático:
1. Gera as cotas.
2. Calcula as rotas e as horas de saída (TomTom ou rotas demo).
3. Os caminhões saem escalonados e se movem no mapa.
4. Às 15h, chuva pausa o terminal.
5. As janelas, as rotas e as horas de saída são recalculadas, e os alertas aparecem.
6. Um aumento de trânsito na BR-280 antecipa a hora de saída de alguns caminhões ("Saia 10 min mais cedo").
7. *(texto cortado no original; completado:)* Um caminhão atrasa e perde a vaga; a cota passa para o próximo caminhão da mesma empresa e, se não houver, vai para o pool.
