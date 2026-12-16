# Leituras da sincronização geral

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
  e a separação entre primeira passagem e retentativas. Na persistência agrupada
  reúne até oito vagas já liberadas, sem aguardar a formação de um grupo.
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
4. Em caso de divergência, preservar a evidência e interromper a promoção. O
   rollback usa a imagem anterior, sem mudança de schema. Esta entrega não
   requer migration, alteração de Functions, de índices ou de flags em produção.
