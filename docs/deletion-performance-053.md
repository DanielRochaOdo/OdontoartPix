# 053 — Exclusões de lotes e campanhas

Incidente: lote de 10.640 parcelas, DELETE ativo por mais de 5m36s, DataFileRead, advisory lock 17483621/20260821. Não prova ausência de índice nem identifica trigger culpado.

## Fase 1: diagnóstico
A consulta deploy/production/diagnose-deletion-053.sql é somente leitura. Executar via psql no banco alvo; revisar FKs sem índice candidato e triggers DELETE. Índice candidato não garante uso pelo planner. Não executar DDL automaticamente.

No laboratório isolado com dados representativos, comparar lotes de 1k, 5k, 10k e 20k, com parcelas compartilhadas e pagamentos. Usar EXPLAIN (ANALYZE, BUFFERS, WAL) DELETE somente em cópia descartável; registrar tempo de commit e triggers diferidas separadamente, buffers, WAL e tamanho de índices. Restaurar fixture entre repetições; medir pelo menos três execuções por cenário. Testar também campanha com vários lotes. Meta inicial 15s para 10k, não comprovada.

O log SAFE_DELETION_TIMING mede duração da transação inclusive commit/rollback, sem dados pessoais. A mensagem de conflito não atribui a trava exclusivamente ao worker. Nenhuma mudança de schema, trava, cascata ou regra financeira nesta entrega.

## Critérios antes de otimizar
Comparar contagem e valores por parcela canônica após filtros, vínculos sobreviventes, pagamentos, histórico ERP, projeções e recibos do PR 183. Testar rollback, concorrência com worker e duas exclusões, e falha no meio da transação. Nenhum índice ou trigger deve ser alterado sem evidência e plano reversível.

## Fase 2
Após benchmark, decidir se exclusão assíncrona é necessária. Progresso deve refletir trabalho real; não liberar trava antes de commit nem expor estados financeiros parciais. Persistência idempotente e autorização administrativa obrigatórias. Não implementada nesta entrega.
