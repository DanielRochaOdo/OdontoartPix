# Leituras da sincronização geral

## Gravação dos vínculos e reaproveitamento com a migration 054

Na medição de 18/12/2026, a gravação dos vínculos e o reaproveitamento
responderam por 53,3% dos acessos a blocos da aplicação no trecho observado.
Esse percentual inclui trabalho necessário e depende do volume de cada lote.

A propagação da 046 atualiza os vínculos de uma parcela em vários lotes.
Como a instrução atribui o vencimento, cada vínculo aciona a função
`bind_campaign_batch_member_target_v1()`. A 054 mantém a gravação quando
falta preencher o vencimento ou quando o horário da transação é diferente.
Se ambos já estiverem corretos, o PostgreSQL mantém o bloqueio da parcela
e a função exige uma linha para a mesma chave de associado e código.
Os valores financeiros e o horário de consulta continuam nos vínculos.

A fila mantém o índice da 004 por lote, estado e datas de tentativa e consulta.
A 054 remove `campaign_batch_members_next_check_idx`,
`campaign_batch_members_claimable_idx` e `campaign_batch_members_local_claim_idx`.
As consultas de fila do sistema filtram por lote. A ordem de seleção, o
tratamento de retentativas e os índices opcionais da 050-A permanecem iguais.
Consultas externas que filtrem apenas por `next_check_at` podem perder
desempenho com a remoção do índice individual.

O reaproveitamento materializa os resultados confirmados para o lote e a
execução na própria instrução SQL. O vínculo atual precisa pertencer ao lote
e apontar para a parcela consultada. A preparação da fila também confere
a parcela antes de dispensar a reabertura. Assim, trocar a parcela após a
seleção inicial não transfere o resultado antigo à nova parcela.

### Comparação local com 9674f00

O ensaio usou cópias da mesma base sintética em PostgreSQL 17.12, com
1.500 parcelas, seis lotes, 9.000 vínculos e 37 linhas de histórico por
vínculo de origem. A 047, a 048 e os índices 050-A estavam ativos. Foram
cinco pares por cenário, alternando a ordem das versões e desfazendo cada
transação depois das conferências. As medianas abaixo usam as diferenças
de `shared_blks_hit + shared_blks_read` das instruções externas em
`pg_stat_statements`. As 15 gravações e as duas seleções de fila foram
medidas nos 15 pares.

| Operação | Blocos antes | Blocos depois | Tempo SQL antes | Tempo SQL depois |
|---|---:|---:|---:|---:|
| Gravação de 15 vínculos de origem e propagação | 8.091 | 7.007 | 51,64 ms | 45,76 ms |
| Reaproveitamento de 0 em 1.500 | 16 | 16 | 0,14 ms | 0,11 ms |
| Reaproveitamento de 1.200 em 1.500 | 55.464 | 48.185 | 168,18 ms | 150,38 ms |
| Reaproveitamento de 1.500 em 1.500 | 74.508 | 65.114 | 221,49 ms | 195,98 ms |
| Seleção de 80 itens iniciais e 20 retentativas | 304 | 304 | 0,41 ms | 0,43 ms |

As atualizações em `member_target_installments` durante as 15 gravações
caíram de 90 para 15. As versões selecionaram os mesmos IDs na mesma
ordem. As comparações dos vínculos, parcelas, lotes e projeção de progresso
coincidiram após normalizar os horários das transações. A auditoria dos
totais oficiais e auxiliares encontrou zero divergências. Em nove pares
adicionais sem a 050-A a seleção usou 253 blocos nas duas versões.

O ensaio isola operações do banco. O tempo do ciclo completo inclui chamadas
ao ERP, esperas e transições entre lotes. Após o deploy, identificar o novo
SQL por `with checked as materialized` e `served as`. Comparar acessos por
vínculo atualizado, a ordem das reservas, os tempos por lote e o volume de
novas parcelas em ciclos com carga semelhante. O identificador anterior
do SQL de reaproveitamento não cobre a nova consulta.

## Consulta de progresso global com a migration 053

Na medição de 17/12/2026 no servidor Linux físico, o progresso global foi
consultado 449 vezes em 513 segundos. Uma única aba visível pode gerar esse
volume durante a sincronização. O indicador e o cartão já compartilham a
leitura sem filtro na mesma aba. A frequência de atualização permanece igual.

A tabela `dashboard_progress_links` guarda uma linha por parcela com pelo
menos um vínculo não excluído. A lista contém os IDs dos lotes desses
vínculos. A migration 023 garante a unicidade de cada par de parcela e lote.
A função `track_dashboard_progress_links_v1()` mantém a lista na mesma
transação da inclusão, alteração ou exclusão. Atualizar apenas o estado de
processamento, o valor ou a data da consulta não regrava essa lista.

A consulta verifica se o primeiro lote ainda está ativo em uma campanha ativa.
Se necessário, verifica os demais lotes da parcela. A mesma instrução SQL
confere o estado financeiro atual e as consultas bem-sucedidas da execução.
Não se armazenam saldos nem resultados do indicador. Os filtros de campanha
e lote continuam lendo diretamente os vínculos selecionados.

### Comparação local com 6596861

O PostgreSQL 17.12 local continha 306.762 vínculos, 98.762 parcelas e 61 lotes.
A carga inicial agrupou 305.001 vínculos em 97.001 linhas e ocupou 15 MB,
incluindo o índice. Cada cenário teve dois aquecimentos e nove pares de
medições em ordem alternada, com JIT local desligado e transação de leitura.
Os acessos a blocos compartilhados vêm de um plano executado por versão e
cenário. Os tempos são medianas das consultas com a transação.

| Cenário | Acessos antes | Acessos com 053 | Tempo antes | Tempo com 053 |
|---|---:|---:|---:|---:|
| Após VACUUM ANALYZE | 3.882 | 3.259 | 571 ms | 273 ms |
| Após 40 mil atualizações | 26.704 | 3.259 | 762 ms | 311 ms |
| Após novo ANALYZE | 26.704 | 3.259 | 581 ms | 230 ms |

As leituras retornaram 21.600 de 58.201 parcelas, iguais à consulta
independente. Em uma transação que ocultou os 20 lotes mais frequentes na
primeira posição da lista, 73.542 parcelas exigiram conferir os demais lotes.
As duas versões retornaram 21.600 de 52.891 e a transação foi desfeita.

Os blocos incluem acessos em memória. Na primeira leitura após o VACUUM,
os blocos fora do cache do PostgreSQL passaram de 223 para 1.411. Após as
40 mil atualizações, passaram de 10.900 para 1.413. Esses valores dependem
do conteúdo do cache e da ordem das consultas. O ganho da consulta global
não estima o ganho do ciclo completo.

### Verificação após o deploy

Compare o número de chamadas, os blocos por chamada e os blocos fora do cache
por chamada em janelas com a mesma quantidade de telas visíveis. Identifique
o novo SQL pela referência a `dashboard_progress_links`. O identificador
da consulta anterior mudou. Acompanhe também o custo de importações e
exclusões, que passam a atualizar as listas de lotes.

Para auditar a correspondência dos vínculos, execute esta consulta de
leitura fora do intervalo de medição. Ela percorre as duas tabelas e deve
retornar zero divergências. Uma diferença exige investigar a origem antes
de usar a contagem para comparar o desempenho.

```sql
select count(*) as divergencias
from (
  select target_id, batch_id
  from (
    select target_installment_ref_id as target_id, batch_id, 1 as delta
      from public.campaign_batch_members
     where deleted_at is null and target_installment_ref_id is not null
    union all
    select target_installment_ref_id, unnest(batch_ids), -1
      from public.dashboard_progress_links
  ) links
  group by target_id, batch_id
  having sum(delta) <> 0
) differences;
```

## Reserva da fila na sincronização geral

Na primeira passagem da janela V2 com persistência agrupada, cada reposição
usa até 20 vagas já livres. O worker não espera o grupo encher. A reserva
inicial respeita a concorrência configurada. O limite de itens do ciclo
continua compartilhado com as retentativas, que repõem uma vaga por vez.
O tamanho dos grupos de gravação continua independente desse limite.

Ao assumir uma tarefa, o worker verifica no catálogo do PostgreSQL se o índice
`campaign_batch_members_claim_primary_order_050a_idx` pertence à tabela de
vínculos e está válido e disponível. A métrica `primaryClaimIndexReady`
informa o resultado dessa verificação. O plano efetivamente usado depende do
PostgreSQL. A aplicação não cria índices ao iniciar.

Em reservas de mais de um item da fila principal V2, com esse índice e uma
sincronização geral do dashboard sem alvo individual ou reprocessamento
filtrado, o worker desestimula a ordenação explícita com `enable_sort=off`.
Uma ordenação ainda necessária pode ter custo estimado alto e ativar a
compilação. Por isso, a mesma operação usa `jit=off` localmente. As duas
opções valem apenas na transação da reserva. O worker restaura os valores
anteriores antes de atualizar os vínculos. Saídas sem reserva e falhas
encerram a transação por commit ou rollback. O JIT global permanece intacto.

O controle continua bloqueando a tarefa antes dos vínculos e verificando
responsável, estado e pedido de parada. Ele também recusa reservas quando
a consulta já vê a sincronização em `cancelling` ou `cancelled`, mesmo
antes de o coordenador registrar a parada na tarefa. O worker conclui o
trabalho já reservado. A consulta não bloqueia a linha da sincronização.

### Verificação local em 17/12/2026

Com PostgreSQL 17.12, esquema 52 e ambos os índices 050-A, a fila passou de
poucos itens pendentes nas estatísticas para 6.762 vínculos elegíveis.
O plano anterior coletava e ordenava toda a fila para atender aos limites
de 8, 20 e 80. O plano ordenado parou depois de encontrar as vagas pedidas.
As medianas de sete medições alternadas por limite contam apenas os blocos
compartilhados da seleção. Os identificadores e a ordem coincidiram nas
56 comparações.

| Vagas | Acessos anteriores | Acessos após a mudança |
|---:|---:|---:|
| 1 | 9 | 9 |
| 8 | 28.097 | 51 |
| 20 | 28.109 | 123 |
| 80 | 28.169 | 485 |

Ajustar e restaurar os parâmetros acrescenta duas consultas por reserva
preenchida nesse caminho. Uma reserva individual não recebe o ajuste.
Para avaliar o efeito no ciclo, medir separadamente as chamadas e os blocos
da seleção, o tempo do controle da tarefa e a duração total da rechecagem.
Os números da tabela não estimam a redução de leituras do banco inteiro.

### Rechecagem agendada com ERP simulado

Quatro cópias da mesma base aquecida executaram a referência `de202c3` e a
nova versão em ordem A, B, B, A. Cada execução consultou 320 alvos, com 28
parcelas por resposta, e reaproveitou 640 resultados em três lotes. O perfil
usou 80 vagas e grupos de gravação de até 15. Os totais abaixo somam as duas
execuções de cada versão.

| Medição | Referência | Nova versão |
|---|---:|---:|
| Chamadas de seleção | 44 | 28 |
| Blocos no controle da tarefa | 688 | 496 |
| Blocos na seleção | 23.010 | 4.229 |
| Blocos na atualização dos vínculos reservados | 42.094 | 43.352 |
| Blocos nas três consultas da reserva | 65.792 | 48.077 |

As duas consultas de configuração registraram zero acessos a blocos
compartilhados. A reserva usou 26,9% menos blocos. O tempo médio do processo
caiu de 27,28 s para 25,78 s. Em uma série anterior com bases diferentes,
o tempo médio aumentou 7,5%. As consultas de preparação e reaproveitamento
dos lotes também variaram, embora seu código tenha permanecido igual.
Não extrapolar o tempo nem a redução total de acessos para produção.

Os históricos, valores por plano, parcelas, vínculos, totais dos lotes e
saldos diários coincidiram. Em teste separado, o pedido de cancelamento foi
feito após 20 consultas iniciadas. O worker concluiu os 80 itens reservados
e deixou os outros 240 intactos.

## Resultado e limites da medição de 16/12/2026

A versão de referência foi `4d12c57`. A amostra no Linux usou PostgreSQL 17.12,
schema 52, com 047 e 048 ativas. Foram lidas estatísticas durante 121 segundos
de uma sincronização agendada em curso. Não houve reset de estatísticas, alteração
de configuração, disparo de sincronização ou deploy. As 47 chamadas de progresso
somaram 7.047.611 acessos a blocos já em memória e 236.592 blocos lidos pelo
PostgreSQL. A tabela de histórico registrou 55.790 inserções e 55.790 exclusões.
A janela inclui outros usuários. A leitura de blocos pelo PostgreSQL pode usar
o cache do sistema operacional.

Uma segunda coleta somente de leitura no Linux comparou a referência com a
primeira proposta de progresso, antes do ajuste para `VACUUM`. No mesmo
snapshot, ambas retornaram 9.384 de 50.059. A referência fez 69.717 acessos em
210,327 ms e a primeira proposta fez 69.562 em 81,985 ms. Houve uma execução
por versão, em ordem fixa, com possível efeito de cache. A medição da versão
revisada foi local.

A comparação abaixo usou PostgreSQL 16.16 local, dados sintéticos, ERP HTTP
simulado e o worker real. Seis sincronizações agendadas em cópias da mesma
base, na ordem A, B, B, A, A, B. Cada uma consultou 320 parcelas e reaproveitou
640 vínculos, distribuídos por três lotes. Cada resposta teve 28 parcelas.
Foram usados os índices 050-A, 047/048 ativas, grupo de 15, até 80 consultas
simultâneas, 160 itens por ciclo e recálculo final 044. Medianas das três
execuções de cada versão, sem telas conectadas. A duração inclui iniciar o
processo do worker. Os blocos e o WAL vêm das diferenças de
`pg_stat_statements` de nível superior no banco dedicado.

| Medida por sincronização | Referência | Otimizada | Redução |
|---|---:|---:|---:|
| Acessos a blocos compartilhados | 570.439 | 248.700 | 56,4% |
| Duração mediana | 14,904 s | 12,444 s | 16,5% |
| WAL gerado | 13.374.423 bytes | 5.221.356 bytes | 61,0% |
| Reservas por ciclo cheio nessa carga | 81 | 11 | 86,4% |

A série exploratória anterior, sem os índices administrativos e sem agrupar
as reservas, apresentou variação nos acessos totais. A redução da gravação do
histórico, sozinha, foi insuficiente para demonstrar ganho na execução inteira.
Não extrapolar a mediana do laboratório para uma sincronização de produção.

## Como o sistema preserva os resultados

- O progresso global verifica a existência de ao menos um vínculo ativo de cada
  parcela atualmente em aberto, com lote e campanha ativos. Os filtros continuam
  usando a seleção por campanha e lote. O numerador depende da consulta
  confirmada na mesma execução. Não se somam lotes para contar parcelas únicas.
- O cartão sem filtros e o indicador global compartilham a consulta de atividade
  na mesma aba. Eventos sucessivos agendam no máximo uma atualização por segundo
  por escopo durante a observação contínua. Uma mudança durante a consulta gera
  uma nova leitura. Ao voltar à aba, a tela consulta novamente. Falhas de
  progresso não são convertidas em zero ou em contagens operacionais.
- A consulta de atividades seleciona a execução pelo UUID antes de construir os
  quatro tipos de evento definidos na view da 012. Os 12 eventos mais recentes
  usam o UUID como desempate para horários idênticos.
- O worker preserva as consultas ao ERP, as regras de paginação, a prioridade
  e a separação entre primeira passagem e retentativas. Na versão medida em
  16/12, a persistência agrupada reunia até oito vagas já liberadas.
- Na transação que detém a reserva, o histórico e os planos são comparados com a
  resposta atual. Linhas ausentes são removidas, novas são inseridas e mudanças
  são gravadas. Linhas preservadas mantêm seu ID e a data de criação. A
  parcela-alvo é atualizada mesmo quando o vínculo já contém os mesmos dados,
  para manter os gatilhos de captura dos campos canônicos. O horário da consulta
  continua no vínculo. O perfil opcional de gravação agora mede `historySync`
  e `planSync` em vez de separar exclusão e inserção.
- Na preparação agendada, o sistema evita reabrir um vínculo concluído e já
  atendido na mesma execução quando não há reserva nem reprocessamento a
  preservar. O contador de reaproveitamento considera os vínculos atualizados
  de outros lotes. O encerramento da fila filtra uma vez o escopo e as situações
  financeiras, preservando as contagens e a próxima tentativa.

## Verificação por etapa

Cada linha mede apenas a etapa indicada. As reduções não são somáveis.

| Cenário | Acessos antes | Acessos depois | Tempo SQL ou de preparação antes e depois |
|---|---:|---:|---:|
| Atividades, 1.000 execuções e 42.000 lotes históricos | 2.126 | 48 | 536,536 ms → 0,637 ms |
| Fila, lote misto | 50.375 | 2.034 | 55,115 ms → 26,104 ms |
| Preparação agendada, 800 de 1.000 vínculos reaproveitados | 107.699 | 63.557 | 697,4 ms → 264,4 ms |

### Progresso global antes e depois de VACUUM

A primeira proposta aumentou os acessos de 4.456 para 11.875 (+166,5%)
logo após o `VACUUM`. O plano de referência leu o índice sem consultar
linhas na tabela. A primeira proposta percorreu toda a tabela de vínculos.
Na revisão, uma única instrução consulta o catálogo uma vez e seleciona
uma das duas formas de calcular o progresso. Os três acessos adicionais ao
catálogo levaram a uma diferença de +0,07% em relação à referência.

O ensaio local usou 98.762 parcelas, 306.762 vínculos e 61 lotes. A tabela
mostra medianas de cinco medições por versão após aquecimento em ordem
alternada, com `EXPLAIN (ANALYZE, BUFFERS, TIMING OFF)`. Os acessos somam
blocos compartilhados encontrados em memória e lidos pelo PostgreSQL. As três
consultas retornaram **21.600 de 58.201** nos seis cenários. Em cada plano da
revisão apenas um ramo acessou os vínculos.

| Etapa | Acessos na referência | Primeira proposta | Revisão | Variação sobre a referência | Tempo da referência → revisão |
|---|---:|---:|---:|---:|---:|
| Após `VACUUM ANALYZE` | 4.456 | 11.875 | 4.459 | +0,07% | 302,278 → 285,577 ms |
| 2.000 vínculos alterados | 63.354 | 11.875 | 11.878 | −81,3% | 355,672 → 274,670 ms |
| 12.000 vínculos alterados | 222.359 | 11.875 | 11.878 | −94,7% | 452,044 → 259,624 ms |
| Após `ANALYZE` | 11.854 | 11.875 | 11.878 | +0,20% | 713,222 → 310,202 ms |
| Após novo `VACUUM` | 4.456 | 11.875 | 4.459 | +0,07% | 290,794 → 284,278 ms |
| 12.000 alterações na própria transação | 191.847 | 11.875 | 11.878 | −93,8% | 417,469 → 233,950 ms |

Uma segunda conexão atualizou `last_checked_at` por ordem de ID e confirmou
primeiro 2.000 e depois mais 10.000 alterações. A última etapa mediu mudanças
ainda abertas na própria conexão e terminou com `ROLLBACK`. No teste inicial
as alterações eram revertidas entre cenários, o que explica a diferença de
metodologia em relação à medição anterior. O laboratório usou `pg_visibility`
em uma cópia descartável só para conferir as páginas visíveis.

Com todas as páginas visíveis, a revisão e a referência gravaram 307 blocos
temporários e registraram mediana de zero blocos compartilhados lidos fora
do cache do PostgreSQL. A primeira proposta foi mais rápida nesse cenário
(261,777 ms no primeiro `VACUUM`), com mais acessos. Durante as 12.000
alterações confirmadas, a revisão fez 1.980 leituras fora do cache do
PostgreSQL e a referência fez zero. A queda de acessos totais não garante a
mesma queda de leituras físicas.

O sistema usa a estimativa de visibilidade de `pg_class`, a coleta de
estatísticas, as linhas mortas, as inserções desde o último `VACUUM` e as
mudanças da própria transação para escolher o caminho. As estatísticas de
outra conexão podem demorar a refletir gravações. Isso pode alterar o custo.
Os valores financeiros vêm das tabelas atuais no mesmo snapshot em ambos os
caminhos. A leitura também retornou 21.600 de 58.201 com um perfil sem
superusuário em uma transação somente de leitura, sem `pg_visibility`.
O aplicativo dispensa essa extensão e não armazena os resultados em cache.
O endpoint global só faz essa contagem quando encontra sincronização ativa.

No teste de navegador com uma e depois três telas visíveis, a API, a conferência
independente no PostgreSQL e o percentual exibido coincidiram, inclusive com
filtro de campanha. Foram testados repetição, retorno HTTP 503 e interrupção do
worker após confirmação parcial. As quatro execuções terminaram com 138 sucessos,
276 reaproveitamentos e sem divergências nos nove lotes e 390 vínculos.

### Picos de progresso com gravações entre duas análises

Na coleta da versão `45b0313` entre 15h29min13s e 15h39min56s, o progresso
global respondeu por 29,3% dos acessos a blocos da aplicação. Na última janela
de 124 segundos, a participação chegou a 52,5%. Em 19 chamadas consecutivas,
a média foi de 260.139 acessos por chamada. A coleta mostrou variação na
visibilidade de `campaign_batch_members`, sem registrar o plano desse instante.

O laboratório reproduziu um pico semelhante no PostgreSQL 17.12. A cópia
sintética tinha 98.762 parcelas, 306.762 vínculos e 61 lotes. A tabela de
vínculos usou `fillfactor=33` apenas na cópia para ocupar 24.834 páginas,
próximo das 23.305 observadas no servidor. Uma segunda conexão atualizou
`last_checked_at` por ordem de UUID. Após 1.000 alterações e um `ANALYZE`,
o catálogo indicava 23.856 páginas totalmente visíveis. Outras 39.000
alterações confirmadas reduziram esse valor para 4.449 no mapa de visibilidade.
O catálogo ainda indicava 23.856. Nesse cenário, o plano anterior acessou
o índice parcial e precisou buscar 251.978 linhas na tabela.

A consulta global agora escolhe entre três caminhos em uma única instrução.

- Com visibilidade completa e sem sinais de gravação, mantém o caminho
  indexado usado após `VACUUM`.
- Com poucas modificações, preserva a escolha do PostgreSQL entre consultar
  o índice e percorrer a tabela.
- Para alterações dispersas, estima uma página afetada por modificação
  desde o último `ANALYZE`, incluindo as mudanças da própria transação.
  Multiplica esse valor pela média de linhas por página. Quando a estimativa
  de buscas alcança o número de páginas da tabela, agrupa os testes de
  vínculo ativo e lote válido sob `IS TRUE`. Isso evita que o índice parcial
  de vínculos ativos seja escolhido com base na estimativa antiga. Esse
  caminho também atende tabelas sem estimativas utilizáveis.

A distribuição das gravações e o atraso das estatísticas podem alterar a
escolha. Em todos os caminhos, a consulta conta as parcelas e as conferências
da execução diretamente nas tabelas, com a mesma visão transacional.
Os filtros de campanha e lote mantêm a consulta anterior.

| Cenário local | Acessos por consulta em `45b0313` | Acessos na revisão |
|---|---:|---:|
| Após `VACUUM ANALYZE` | 3.882 | 3.882 |
| 100 alterações | 5.121 | 5.121 |
| 1.000 alterações e `ANALYZE` | 15.808 | 15.808 |
| 40.000 alterações, antes de novo `ANALYZE` | 255.690 | 26.704 |
| Após novo `ANALYZE` | 26.704 | 26.704 |
| Após novo `VACUUM` | 3.882 | 3.882 |
| 30.000 alterações abertas na própria transação | 223.694 | 26.704 |

Medianas de cinco medições após aquecimento em ordem alternada com
`EXPLAIN (ANALYZE, BUFFERS, TIMING OFF)`. Os sete cenários retornaram
21.600 de 58.201, iguais à consulta independente. Cada plano executou apenas
um caminho de leitura dos vínculos. No pico, a mediana de tempo da primeira
rodada foi de 1.401 ms para 1.415 ms. Na repetição com nove medições por
versão, foi de 1.049 ms para 323 ms. Juntando as 14 medições por versão, a
mediana caiu de 1.107 ms para 366 ms e as leituras fora do cache do
PostgreSQL passaram de 68.686 para 10.640 por chamada. O tempo variou entre
rodadas. É preciso medir novamente a duração de ciclos completos no servidor.

Na rota `/api/processing/active`, cada pedido passa pela autenticação.
As leituras globais de tarefas e da execução ativa são compartilhadas
separadamente enquanto cada consulta está em andamento no mesmo processo.
Uma conclusão ou falha libera a próxima consulta. A contagem financeira
continua separada por execução e filtros. A frequência de atualização da
tela foi mantida.

No teste HTTP local com o aplicativo compilado e três perfis de acesso, 20
pedidos concorrentes geraram duas consultas de tarefas, duas de execução
ativa e uma de progresso, além das consultas de autenticação. Os 20 pedidos
retornaram 21.600 de 58.201. Um pedido simultâneo sem sessão recebeu HTTP
401. O pedido autorizado seguinte refez as três leituras. O compartilhamento
depende da sobreposição efetiva das consultas.

Em outro teste, a confirmação de um pagamento por uma segunda conexão
preservou a contagem na transação de leitura já aberta. A leitura seguinte
retornou 21.599 de 58.200. Ao reverter o pagamento, os dois indicadores
voltaram aos valores iniciais. O teste de navegador com três telas, incluindo
uma filtrada, conferiu painel, API e banco antes, durante e após a execução.
Os cenários de repetição, HTTP 503 e interrupção do worker terminaram sem
divergências nos nove lotes e 390 vínculos sintéticos.

### Progresso global após alterações confirmadas em 17/12/2026

No laboratório Linux com PostgreSQL 17.12, uma leitura após 40 mil atualizações
removeu as versões antigas das linhas. O contador de linhas mortas caiu de
40 mil para zero. O catálogo ainda indicava 24.834 páginas visíveis, enquanto
o mapa de visibilidade indicava 4.607. O plano anterior consultou a tabela
250.043 vezes para conferir a visibilidade das entradas do índice.

A consulta global passou a verificar o volume de alterações antes de confiar
na visibilidade indicada pelo catálogo. Há um caso em que os sinais divergem.
Um `VACUUM` mais recente que o último `ANALYZE` pode restaurar a visibilidade
e manter alto o contador de alterações. Se a tabela aparenta estar limpa,
a consulta verifica até 128 entradas do índice por UUID de parcela da 023.
Ela compara os acessos à tabela por entrada com o custo estimado de percorrer
todas as páginas. A distribuição dessas entradas e o atraso das estatísticas
podem afetar a escolha. A contagem sempre considera todas as parcelas elegíveis
na mesma visão transacional. A aplicação continua sem depender de `pg_visibility`.

O ensaio comparou a seleção de plano da versão `36540dd` com a revisão,
ambas com JIT desativado na consulta. A base sintética tinha 98.762 parcelas,
306.762 vínculos e 61 lotes. Os acessos incluem blocos em memória e vieram
de um `EXPLAIN (ANALYZE, BUFFERS, TIMING OFF)` por versão em cada cenário.
As medianas incluem a transação da aplicação. A ordem das chamadas foi
alternada após dois aquecimentos por versão.

| Cenário local | Pares | Acessos antes → depois | Mediana antes → depois |
|---|---:|---:|---:|
| Após `VACUUM ANALYZE` | 10 | 4.339 → 4.339 | 234,0 → 248,5 ms |
| 40 mil alterações com as versões antigas já removidas | 12 | 254.382 → 26.704 | 973,7 → 246,8 ms |
| Após `ANALYZE` | 4 | 26.704 → 26.704 | 260,9 → 218,5 ms |
| Outras 40 mil alterações | 4 | 26.704 → 26.704 | 203,2 → 215,3 ms |
| Após `VACUUM` isolado | 6 | 4.339 → 4.343 | 257,3 → 250,7 ms |
| Novas 40 mil alterações após o `VACUUM` isolado | 6 | 255.787 → 26.746 | 824,9 → 237,5 ms |
| Após novo `VACUUM` seguido de `ANALYZE` | 4 | 4.339 → 4.339 | 244,3 → 241,9 ms |
| 100 alterações | 8 | 5.571 → 5.571 | 236,7 → 240,3 ms |
| 1.000 alterações acumuladas | 4 | 16.428 → 16.428 | 248,3 → 251,3 ms |

As nove comparações retornaram 21.600 parcelas conferidas de 58.201 em aberto.
Nos dois picos a revisão foi mais rápida nos 18 pares. Os outros cenários
apresentaram variação de tempo nas duas direções.

Em uma comparação separada com o mesmo SQL final, a mediana de dez pares
caiu de 377,7 para 207,5 ms ao dispensar a compilação de 264 funções.
O progresso sem filtros usa `SET LOCAL jit = off` em uma transação somente
de leitura. O teste na mesma conexão confirmou a restauração do JIT após
sucesso e erro. Os filtros por lote e campanha continuam usando a configuração
da sessão. Os ganhos dos dois ensaios não se somam.

## Conferência após uma implantação autorizada

1. Comparar execuções normais com volume, proporção de reaproveitamento e telas
   abertas semelhantes. Registrar os horários de início e fim, sem resetar os
   contadores. Identificar as consultas pela estrutura do SQL de cada versão.
2. Medir deltas de chamadas, tempo, `shared_blks_hit`, `shared_blks_read` e
   `wal_bytes` por banco, usuário, identificador da consulta e nível.
   Manter consultas internas separadas das externas. Conferir CPU, espera de
   disco e bloqueios no mesmo intervalo. Distinguir linhas sequenciais de blocos.
3. Normalizar por parcela confirmada e conferir a duração total, o número de
   chamadas do ERP, retentativas, itens em erro e vínculos reaproveitados. Auditar
   os totais oficiais e auxiliares com o worker ocioso antes de qualquer reparo.
4. Em caso de divergência, preservar a evidência e interromper a promoção.
   A troca de imagem não desfaz uma migration já confirmada. Para a 054,
   conferir a função de vínculo e os índices da fila separadamente da versão
   do aplicativo. O procedimento de implantação está no
   [guia de continuidade do worker](../deploy/production/README-worker-continuity.md).
