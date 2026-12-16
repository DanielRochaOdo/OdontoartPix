# Reincidência de atraso e evolução da carteira

O Dashboard mostra a evolução dos últimos 30 dias e a média de pagamento por dia.
Em Resumo e Análise → Evolução da carteira, o período pode ser de 30, 60, 90 ou
180 dias. Pontualidade de pagamentos → Reincidência mostra os associados com
duas ou mais parcelas atrasadas e permite consultar as parcelas de cada associado.

Os filtros usam as parcelas canônicas vinculadas às campanhas e lotes atualmente
selecionados. Uma parcela conta uma vez, mesmo presente em mais de um lote.
Campanha e lote precisam corresponder ao mesmo vínculo. Registros removidos e
associados excluídos ficam fora do recorte. Por isso, remover vínculos ou mudar os
filtros também muda o conjunto de parcelas usado para consultar o histórico.

## Cálculo e cobertura

- Reincidência: vencimentos até hoje, limitados pelo período escolhido. Quitações
  após o vencimento e parcelas vencidas com saldo contam como atraso. Um pagamento
  parcial com saldo vencido conta somente como parcela em aberto. Acordos,
  exclusões e registros sem datas suficientes ficam fora. A situação é a atual.
- Recebido no dia: soma do valor pago das parcelas, na data informada pelo ERP.
  Inclui pagamentos parciais. O ERP conserva um valor acumulado e uma data por
  parcela; pagamentos em etapas são associados a essa data, sem inventar um
  extrato bancário. Valores sem data válida são informados à parte e não entram
  na série, no recebido do período nem na média. Acordos e exclusões não são caixa.
- Média diária: total recebido no período dividido por todos os dias corridos
  exibidos, inclusive os dias sem recebimento. Arredondamento apenas na exibição.
- Saldo pendente: saldo residual canônico, incluindo pagamentos parciais.
  Saldo em acordo: valor restante das parcelas com situação `agreed`.
- Histórico de saldos: começa na aplicação da migration 051. Dias anteriores
  aparecem sem saldo (`null`), nunca com zero ou com saldo reconstruído de datas
  fictícias. O dia atual mostra a última observação. Dias posteriores sem mudança
  mantêm o último saldo observado. A variação é a diferença entre saldos observados;
  recebimentos, acordos, exclusões e ajustes podem ocorrer em datas distintas.
- Entradas: valor inicial das parcelas canônicas criadas depois da ativação.
  O saldo inicial de parcelas já existentes não é tratado como entrada do dia.

## Implementação

As APIs autenticadas `/api/reports/portfolio-evolution` e
`/api/reports/late-recurrence` aceitam administrador, operador e visualizador.
Validam filtros antes do SQL e usam parâmetros. As agregações ficam no PostgreSQL.
A evolução retorna até 180 pontos; a reincidência retorna dez associados por página,
com até 200 parcelas por associado. A tela informa esse limite de detalhamento.

`portfolio_daily_balances` conserva no máximo uma observação por parcela e dia
com mudança de saldo. O trigger compara os saldos antes de escrever: consultas
ao ERP sem alteração não atualizam a tabela. Não há novo agendamento, acesso ao
ERP ou alteração do cálculo financeiro operacional.

## Desempenho de Pontualidade

A visão geral carrega os indicadores e as formas de pagamento. Ao abrir os
filtros complementares, a tela solicita o catálogo atual de Associados em uma
única consulta. O gráfico mensal é carregado ao acessar Reincidência.

Datas repetidas são convertidas uma vez por texto dentro de cada consulta.
Em Reincidência, o banco calcula os totais do recorte inteiro e consulta os
detalhes só para os dez associados da página. Os resultados anteriores ficam
ocultos durante uma nova consulta ou em caso de erro. A busca espera 200 ms
após a digitação. Os demais filtros e a paginação iniciam a consulta de imediato.

## Ativação em produção

A migration `051_portfolio_daily_balances.sql` cria as tabelas
`portfolio_history_settings` e `portfolio_daily_balances`, o trigger
`trg_track_portfolio_daily_balance` e as funções SQL
`track_portfolio_daily_balance_v1()` e `portfolio_report_date_v1(text)`.
A migration `052_portfolio_report_date_parallel.sql` atualiza
`portfolio_report_date_v1(text)`. A validação do calendário evita a subtransação
do bloco de exceções, incompatível com a execução paralela do PostgreSQL.
Os formatos do ERP e a data de início da captura permanecem os mesmos.

O administrador do banco aplica a 051 e a 052 porque a criação do trigger e a
substituição da função exigem privilégios do proprietário. A aplicação acessa
as tabelas de histórico com permissão de leitura.

No terminal Bash do servidor, sem sincronização ou jobs pendentes:

```bash
sudo bash -e <<'DEPLOY'
git -C /opt/odontopix/app switch main
git -C /opt/odontopix/app pull --ff-only origin main
bash /opt/odontopix/app/deploy/production/docker-safe-deploy.sh
DEPLOY
```

O script constrói a imagem, cria e confere o backup e aplica em ordem somente as
migrations pendentes. A 051 adquire os locks de migração e worker, recusa trabalho
pendente e confere os saldos iniciais. A 052 verifica o inventário até a 051 e
substitui a função em uma transação própria, sem recalcular saldos.
O script executa o migrador normal e o preflight na imagem nova, troca somente o
app e verifica sua saúde.

Em uma nova tentativa após falha na publicação, as imagens 50 e 51 são compatíveis
com o schema 52. A imagem 50 também é compatível com o schema 51. O script confere
o inventário completo e a saúde da aplicação nesses casos. A imagem nova sempre
passa pelo preflight completo.

Reverter a imagem da aplicação é compatível com as novas tabelas. Preserve o
histórico já coletado: rollback de código não exige apagar tabelas nem reverter
dados financeiros. Para desativar a captura, a remoção do trigger é uma operação
administrativa separada; o aplicativo antigo não consulta essas tabelas.

## Verificação

`src/__tests__/portfolio-reports.test.ts` cobre ausência de histórico, saldo de
abertura, dias sem movimento, denominador da média, validação de filtros e,
com PostgreSQL de teste, datas reais, deduplicação, parciais, filtros combinados,
paginação, exclusão lógica e ausência de escrita em leituras financeiras repetidas.
Os dados de demonstração e o servidor de prévia continuam somente em `.local`.
