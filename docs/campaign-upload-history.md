# Histórico de uploads por lote

## Escopo

Botão ao lado de Baixar modelo XLSX na página Campanhas. Uma entrada por ID
de lote (nome do lote em destaque, campanha como contexto); uploads adicionais
são selecionáveis por data/hora e usuário. O nome do arquivo não é armazenado
nem exibido. Lista, uploads e linhas têm paginação de 50, filtros e consulta
pontual de outros lotes. A interface não chama o ERP ou o worker.

- Base atual: vínculos ativos, informação reconstruída do banco, inclusive
  lotes anteriores à migration. Não é o arquivo original e pode refletir
  alterações, exclusões e novos vínculos.
- Upload registrado: cópia dos sete campos reconhecidos pelo parser da
  primeira aba/dados lidos, na ordem de inspeção, inclusive duplicadas e
  rejeitadas, com resultado individual. Não é um armazenamento binário do
  XLSX nem preserva fórmulas, formatação, abas extras ou colunas alheias ao
  modelo. O fluxo atual de CSV/TXT e suas limitações não são alterados.
- A gravação ocorre na transação já existente, inclusive quando nenhum
  vínculo novo é inserido mas a importação é concluída. Erros de validação
  que impedem iniciar a importação (ex.: arquivo sem linhas válidas) e
  transações revertidas não geram recibo de sucesso.
- PAGO = SIM exclusivamente se canonical.payment_status = 'paid',
  inclusive saldo residual. NÃO abrange unpaid, agreed, excluded e
  sem confirmação (explicitamente identificado; não equivale a dívida).
  Contadores da modal são linhas, não totais financeiros únicos globais.
- Outros lotes = vínculos ativos da mesma parcela canônica, por ID, sem
  o lote de origem; nomes de lotes iguais em campanhas diferentes são
  preservados. Linhas sem identidade resolvida nunca são associadas apenas
  por CPF ou número da parcela; resolução exige associado e parcela únicos.
- Acesso de leitura com os papéis de leitura já existentes e no-store.
  Dados originais com CPF permanecem no arquivo de histórico mesmo após
  exclusão do lote; esta retenção foi prevista no planejamento e exige
  política de retenção/LGPD apropriada. Nenhum log contém as linhas.
  Não há endpoint de exclusão de recibo nesta entrega.

## Banco e implantação

Migration 049 aditiva, cria somente duas tabelas de histórico e índices
destas; nenhum backfill ou escrita financeira. Não confundir migration
049 com experimentos de desempenho 049-A/B, que permanecem inalterados.
Gravação em blocos de 500 na mesma transação. Nenhum FK operacional
impede exclusões ou apaga os recibos; referência histórica pode ficar
sem correspondência. Não se altera perfil, systemd, ERP, regras de
importação, totalizadores, triggers, 050-A, SingleFlight ou scheduler.

CI deve validar migration, preflight, typecheck, testes PostgreSQL e build.
Antes de qualquer deploy: backup validado, sincronização drenada, manutenção,
migration da imagem nova, preflight, auditoria financeira antes/depois e
teste controlado de upload. Medir impacto de gravação com lote representativo
e EXPLAIN das consultas. Não há merge ou implantação autorizados neste PR.
Como o preflight rejeita migrations desconhecidas, rollback de imagem
após aplicar 049 requer runbook explícito de compatibilidade; não apagar
recibos, restaurar dump ou remover versão da migration automaticamente.

Exportação XLSX enriquecida e download do binário original não fazem parte
desta entrega; permanecem complementos possíveis.
