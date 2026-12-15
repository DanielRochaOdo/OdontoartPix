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

## Ativação em produção

Migration nova: `051_portfolio_daily_balances.sql`. Cria as tabelas
`portfolio_history_settings` e `portfolio_daily_balances`, o trigger
`trg_track_portfolio_daily_balance` e as funções SQL
`track_portfolio_daily_balance_v1()` e `portfolio_report_date_v1(text)`.
Não há SQL Functions ou Edge Functions criadas fora de migration.

A migration deve rodar com o proprietário de `member_target_installments` ou
com o administrador do banco. O usuário de runtime pode não ter esse privilégio.
Ela concede apenas leitura das novas tabelas à role `odontoart_pix_app`; a
captura usa a função de trigger com privilégio do proprietário da migration.

1. Atualizar o checkout de produção para o commit aprovado.
2. Seguir o procedimento de backup e janela sem processamento do
   [deploy seguro](../deploy/production/README-worker-continuity.md).
3. Aplicar as migrations como proprietário/administrador, com o runner
   `npm run db:migrate`, usando conexão administrativa protegida. Não alterar
   permanentemente a credencial de runtime para uma conta administrativa.
4. Executar o deploy seguro usual. O runner de runtime reconhecerá a 051 como
   aplicada; o preflight, build e health check devem passar antes da troca.
5. Conferir as duas novas telas, os filtros e o início informado do histórico.

A migration é transacional, com limite de espera por lock de 5 segundos e de
execução de 120 segundos. Se houver disputa por lock, a transação é revertida;
investigue a atividade antes de repetir. O banco não precisa ser reiniciado.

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
