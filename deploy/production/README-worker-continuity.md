# Continuidade do processamento no servidor Linux físico

O servidor Linux físico usa o checkout em `/opt/odontopix/app` e o Compose
em `/opt/odontopix/compose.yaml`. Os contêineres são `odontopix-app-1` e
`odontopix-db-1`. O systemd controla `odontopix-worker.timer` e `odontopix-worker.service`.

## Perfil oficial de produção

Para o perfil Agressivo homologado, consulte
[consolidação das configurações](../../docs/production-processing-profile.md).
O ambiente versionado e o drop-in permanente são instalados em janela
controlada; não reutilize overrides experimentais de /run após a consolidação.

## Deploy seguro

Execute APENAS quando nao houver sincronizacao geral ativa:

```bash
sudo bash -e <<'DEPLOY'
git -C /opt/odontopix/app switch main
git -C /opt/odontopix/app pull --ff-only origin main
bash /opt/odontopix/app/deploy/production/docker-safe-deploy.sh
DEPLOY
```

O script atualiza main e constrói a imagem com o timer ATIVO, sem derrubar
o processamento. Verifica o estado das sincronizacoes antes das migrations,
gera backup PostgreSQL pg_dump -Fc, valida o indice do backup, executa
migrations e preflight em container temporario da NOVA imagem e revalida
se uma onda automatica iniciou durante o preparo.

Após validar o backup e antes de `db:migrate`, o script aplica as migrations
administrativas pendentes em ordem.
A 051 cria o trigger dos saldos e exige o schema 50 completo, as travas de
migração e do worker e ausência de sincronizações ou jobs pendentes. A 052
atualiza a função de datas criada pela 051 e exige o schema 51 completo.
A 053 (`053_dashboard_progress_links.sql`) exige o schema 52 completo e cria
a tabela `public.dashboard_progress_links` para o progresso global do painel.
Ela usa as travas da migração e do worker. Se um processamento ou uma
exclusão estiver em curso, aguarde a conclusão antes de repetir o deploy.
Durante a carga inicial e a instalação dos gatilhos, as leituras de
`campaign_batch_members` continuam e as gravações aguardam o fim da transação.
O aplicativo recebe apenas leitura na nova tabela. A migration recusa
permissões administrativas herdadas pela conta `odontoart_pix_app`.

A 054 (`054_reduce_sync_link_writes.sql`) exige o schema 53 completo e
verifica o índice `campaign_batch_members_retry_queue_idx` da 004.
Ela evita regravar a mesma parcela sem alteração durante a transação e
remove três índices redundantes da fila. Os índices opcionais da 050-A
permanecem intactos. A remoção pode bloquear brevemente leituras e gravações
em `campaign_batch_members`. Se a transação da 054 falhar, o script encerra
o deploy antes de trocar a imagem ou de interromper o timer.

Cada migration usa uma transação separada com o administrador do PostgreSQL.

Se o deploy falhar, corrija a causa e repita o comando. O script confere o
inventário de migrations e pula as já aplicadas. A verificação de saúde
substitui o preflight da imagem anterior apenas nas seguintes combinações.

| Schema já aplicado | Imagens anteriores compatíveis |
|---|---|
| 51 | 50 |
| 52 | 50 e 51 |
| 53 | 50, 51 e 52 |
| 54 | 50, 51, 52 e 53 |

A nova imagem sempre passa pelo preflight completo antes da troca.

Somente na etapa final cria a trava de manutencao
/run/odontopix-worker-maintenance, para o watchdog nao religar o worker
durante a troca. Para o timer, espera ate o worker atual terminar,
revalida a ausencia de sincronizacao ativa, substitui SOMENTE o app com
docker compose up -d --no-deps --no-build --force-recreate app, confirma
a imagem e executa health check antes de reativar o timer.

Em erro apos a troca, faz rollback SOMENTE do app e do Compose anterior.
So reativa o timer se a imagem anterior estiver saudavel. Se o rollback
nao for saudavel, deixa a manutencao marcada e o timer parado para analise.
Nao usar docker compose down. Nunca recriar ou reiniciar o banco.

ATENCAO: reverter imagem nao reverte migration aplicada. Mudancas
incompativeis de schema exigem plano de migration proprio.

## Watchdog independente

Apos o merge e atualizacao do checkout, instalar no HOST:

```bash
sudo ENABLE_WATCHDOG=true bash /opt/odontopix/app/deploy/production/install-worker-watchdog.sh
systemctl is-active odontopix-worker-watchdog.timer
```

Roda com Python padrao fora do app a cada 60 segundos. Verifica
o estado do timer, Docker, health HTTP e heartbeats em PostgreSQL.
Se o timer estiver inativo, SOMENTE o reativa caso esteja enabled,
NAO exista trava de manutencao e o app esteja saudavel.
Se estiver disabled, em manutencao, com container parado ou sem health,
nao reativa. Uma sincronizacao sem heartbeat E sem progresso por
mais de cinco minutos gera alerta de diagnostico, sem restart.

O monitor registra eventos JSONL em
/var/log/odontopix/worker-incidents.jsonl e no journal systemd.
O log e rotacionado diariamente por 30 dias. Os eventos incluem
timer_inactive, timer_recovered, timer_restored_externally,
timer_recovery_blocked, timer_recovery_failed, worker_service_failure,
sync_without_progress e sync_activity_restored.

Monitoramento a cada 60s pode nao detectar paradas mais curtas.
Os tempos relatados medem a indisponibilidade OBSERVADA do timer,
e nao equivalem necessariamente a intervalos sem HTTP para o ERP.

## Relatorio operacional

```bash
journalctl -u odontopix-worker-watchdog.service -n 80 --no-pager
python3 /opt/odontopix/app/deploy/production/worker-incidents-report.py
systemctl status odontopix-worker.timer --no-pager
```

## Manutencao manual

Antes de parar intencionalmente:

```bash
sudo mkdir /run/odontopix-worker-maintenance
sudo systemctl stop odontopix-worker.timer
```

Ao finalizar, depois de validar o app:

```bash
curl -fsS http://127.0.0.1:3100/api/health/db
sudo systemctl start odontopix-worker.timer
sudo rmdir /run/odontopix-worker-maintenance
```

O watchdog NAO remove trava de manutencao antiga automaticamente,
pois pode indicar deploy incompleto. Investigue antes de remover.
Para desativacao intencional e duradoura, utilize
systemctl disable --now odontopix-worker.timer (o watchdog respeita disabled).

O servidor Linux físico usa unidades diferentes das antigas unidades
`odontoart-pix-worker` do manual de instalação local. Não instale dois timers.
