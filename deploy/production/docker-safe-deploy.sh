#!/usr/bin/env bash
# Deploy no servidor Linux físico. Recria somente o app e preserva o contêiner do banco.
set -Eeuo pipefail
umask 077
[ "${EUID}" -eq 0 ] || { echo "Execute como root" >&2; exit 1; }

ROOT="${ODONTOPIX_ROOT:-/opt/odontopix}"
APP="${ROOT}/app"
COMPOSE="${ROOT}/compose.yaml"
TIMER=odontopix-worker.timer
SERVICE=odontopix-worker.service
MAINT=/run/odontopix-worker-maintenance
HEALTH=http://127.0.0.1:3100/api/health/db

cd "${ROOT}"
for cmd in docker git python3 flock curl systemctl; do
  command -v "${cmd}" >/dev/null || { echo "Comando ausente: ${cmd}" >&2; exit 1; }
done
test -f "${COMPOSE}"
test -f "${APP}/Dockerfile"

exec 9>/run/lock/odontopix-safe-deploy.lock
flock -n 9 || { echo "Outro deploy esta em andamento" >&2; exit 1; }
[ ! -e "${MAINT}" ] || { echo "Trava de manutencao presente: ${MAINT}" >&2; exit 1; }
systemctl is-active --quiet "${TIMER}" || {
  echo "Timer inativo antes do deploy; corrigir primeiro" >&2; exit 1;
}

OLD_IMAGE=""
NEW_IMAGE=""
BACKUP_COMPOSE=""
OVERRIDE=""
ADMIN_SQL=""
MARKED=0
SWITCH_STARTED=0
COMPOSE_CHANGED=0

cleanup() {
  rc=$?
  trap - EXIT
  [ -z "${OVERRIDE}" ] || rm -f "${OVERRIDE}"
  [ -z "${ADMIN_SQL}" ] || rm -f "${ADMIN_SQL}"
  [ "${rc}" -ne 0 ] || return 0
  echo "[SAFE_DEPLOY_FAILED] exit=${rc}" >&2
  [ "${MARKED}" -eq 1 ] || return 0
  if [ "${COMPOSE_CHANGED}" -eq 1 ] && [ -f "${BACKUP_COMPOSE}" ]; then
    cp -a "${BACKUP_COMPOSE}" "${COMPOSE}"
  fi
  if [ "${SWITCH_STARTED}" -eq 1 ]; then
    docker compose -f "${COMPOSE}" up -d --no-deps --no-build --force-recreate app || true
  fi
  running="$(docker inspect odontopix-app-1 --format '{{.Config.Image}}' 2>/dev/null || true)"
  if [ "${running}" = "${OLD_IMAGE}" ] \
     && curl -fsS --max-time 5 "${HEALTH}" >/dev/null; then
    if systemctl start "${TIMER}" && systemctl is-active --quiet "${TIMER}"; then
      rm -f "${MAINT}/deployment"
      rmdir "${MAINT}" || true
      echo "[SAFE_DEPLOY_ROLLBACK_OK] timer=active" >&2
      return 0
    fi
  fi
  echo "ATENCAO: trava ${MAINT} preservada. Verifique a aplicacao antes de restaurar o worker." >&2
}
trap cleanup EXIT

active_syncs() {
  docker exec odontopix-db-1 sh -lc \
    'exec psql -X -v ON_ERROR_STOP=1 -A -t -U "${POSTGRES_USER:-postgres}" -d "${POSTGRES_DB:-postgres}" -c "select count(*) from general_sync_runs where status in ('"'"'queued'"'"','"'"'running'"'"','"'"'paused'"'"','"'"'cancelling'"'"')"' |
    tr -d '[:space:]'
}
ensure_idle() {
  n="$(active_syncs)"
  [[ "${n}" =~ ^[0-9]+$ ]] || { echo "Falha na consulta de sincronizacoes" >&2; exit 1; }
  [ "${n}" -eq 0 ] || { echo "${n} sincronizacao(oes) ativa(s); deploy recusado para preservar leituras" >&2; exit 1; }
}
ensure_idle

# Nao consome recursos de build enquanto houver sincronizacao em curso.
echo "=== CODIGO E BUILD: SEM PARAR WORKER ==="
git -C "${APP}" switch main
git -C "${APP}" pull --ff-only origin main
# 048 requires admin installation with all writers drained. Never allow the
# ordinary runtime migration/cutover path to cross that schema boundary.
SCHEMA_VERSION="$(docker exec odontopix-db-1 sh -lc \
  'exec psql -X -v ON_ERROR_STOP=1 -A -t -U "${POSTGRES_USER:-postgres}" -d "${POSTGRES_DB:-postgres}" -c "select max(version) from public.schema_migrations having min(version)=1 and max(version)=count(*)"' | tr -d '[:space:]')"
[[ "${SCHEMA_VERSION}" =~ ^[1-9][0-9]*$ ]] || { echo "Inventario de migrations ausente ou incompleto" >&2; exit 1; }
HAS_048=0
[ ! -f "${APP}/db/migrations/048_grouped_incremental_batch_totals_pilot.sql" ] || HAS_048=1
SCHEMA_DECISION="$(bash "${APP}/deploy/production/guard-048-deploy.sh" "${SCHEMA_VERSION}" "${HAS_048}")"
MIGRATION_051="${APP}/db/migrations/051_portfolio_daily_balances.sql"
MIGRATION_052="${APP}/db/migrations/052_portfolio_report_date_parallel.sql"
MIGRATION_053="${APP}/db/migrations/053_dashboard_progress_links.sql"
MIGRATION_054="${APP}/db/migrations/054_reduce_sync_link_writes.sql"
for migration in "${MIGRATION_051}" "${MIGRATION_052}" "${MIGRATION_053}" "${MIGRATION_054}"; do
  [ -s "${migration}" ] || { echo "Migration ausente ou vazia: ${migration}" >&2; exit 1; }
done
if [ "${SCHEMA_DECISION}" = verify-running-image ]; then
  # A failed cut may leave compatible migrations 051–054 ahead of the app.
  RUNNING_VERSION=""
  if [[ "${SCHEMA_VERSION}" =~ ^5[1-4]$ ]]; then
    RUNNING_VERSION="$(docker exec odontopix-app-1 node -e '
      const fs = require("node:fs");
      const versions = fs.readdirSync("db/migrations").filter(f => /^\d+_.*\.sql$/.test(f)).map(f => Number(f.split("_")[0])).sort((a,b) => a-b);
      if (!versions.length || !versions.every((v,i) => v === i+1)) throw new Error("Inventario de migrations da imagem invalido");
      console.log(versions.length);
    ')"
  fi
  case "${RUNNING_VERSION}:${SCHEMA_VERSION}" in
    50:51|50:52|51:52|50:53|51:53|52:53|50:54|51:54|52:54|53:54)
      curl -fsS --max-time 5 "${HEALTH}" >/dev/null
      echo "[PORTFOLIO_IMAGE_COMPATIBLE] Imagem ${RUNNING_VERSION} em schema ${SCHEMA_VERSION}; preflight completo sera feito na imagem nova."
      ;;
    *)
      docker exec odontopix-app-1 npm run preflight:production || {
        echo "[048_INCOMPATIBLE_RUNNING_IMAGE] Recupere a imagem compativel sem reiniciar o worker." >&2
        exit 1
      }
      ;;
  esac
fi
REV="$(git -C "${APP}" rev-parse --short=12 HEAD)"
NEW_IMAGE="odontopix-app:${REV}"
OLD_IMAGE="$(docker inspect odontopix-app-1 --format '{{.Config.Image}}')"
CURRENT="$(docker compose -f "${COMPOSE}" config --format json |
  python3 -c 'import json,sys; print(json.load(sys.stdin)["services"]["app"]["image"])')"
[ "${CURRENT}" = "${OLD_IMAGE}" ] || {
  echo "Compose aponta para ${CURRENT}, mas app roda ${OLD_IMAGE}. Resolva inconsistencia." >&2
  exit 1
}
docker build -t "${NEW_IMAGE}" -f "${APP}/Dockerfile" "${APP}"


echo "=== BACKUP ANTES DAS MIGRATIONS ==="
mkdir -p "${ROOT}/backups"
DUMP="${ROOT}/backups/pre-${REV}-$(date +%Y%m%d-%H%M%S).dump"
docker exec odontopix-db-1 sh -lc \
  'exec pg_dump -Fc -U "${POSTGRES_USER:-postgres}" -d "${POSTGRES_DB:-postgres}"' > "${DUMP}"
test -s "${DUMP}"
docker exec -i odontopix-db-1 pg_restore -l < "${DUMP}" >/dev/null

# Each transaction verifies its predecessor under the migration lock.
apply_admin_migration() {
  local version="$1" sql_file="$2"
  if (( SCHEMA_VERSION >= version )); then
    echo "[0${version}_MIGRATION_SKIPPED] Migration ja aplicada."
    return 0
  fi
  ensure_idle
  if [ "${version}" = 51 ]; then
    ADMIN_SQL="$(mktemp /tmp/odontopix-051-XXXXXXXX.sql)"
    bash "${APP}/scripts/051-maintenance-sql.sh" > "${ADMIN_SQL}"
    test -s "${ADMIN_SQL}"
    sql_file="${ADMIN_SQL}"
  fi
  echo "=== MIGRATION 0${version} COM ADMINISTRADOR DO BANCO ==="
  docker exec -i odontopix-db-1 sh -lc \
    'exec psql -X -v ON_ERROR_STOP=1 --single-transaction -f - -U "${POSTGRES_USER:-postgres}" -d "${POSTGRES_DB:-postgres}"' < "${sql_file}"
  echo "[0${version}_MIGRATION_APPLIED] Migration aplicada."
}
apply_admin_migration 51 "${MIGRATION_051}"
apply_admin_migration 52 "${MIGRATION_052}"
apply_admin_migration 53 "${MIGRATION_053}"
apply_admin_migration 54 "${MIGRATION_054}"

OVERRIDE="$(mktemp /tmp/odontopix-image-XXXXXXXX.yaml)"
printf 'services:\n  app:\n    image: %s\n' "${NEW_IMAGE}" > "${OVERRIDE}"
echo "=== MIGRATIONS E PREFLIGHT NA IMAGEM NOVA, TIMER CONTINUA ATIVO ==="
docker compose -f "${COMPOSE}" -f "${OVERRIDE}" run \
  --rm --no-deps --entrypoint npm app run db:migrate
docker compose -f "${COMPOSE}" -f "${OVERRIDE}" run \
  --rm --no-deps --entrypoint npm app run preflight:production

# Se uma nova sincronizacao iniciou durante o preflight, recusar o corte.
ensure_idle
echo "=== CORTE CONTROLADO, SEM TOCAR NO POSTGRESQL ==="
BACKUP_COMPOSE="${ROOT}/compose.yaml.bak-${REV}-$(date +%Y%m%d-%H%M%S)"
cp -a "${COMPOSE}" "${BACKUP_COMPOSE}"
mkdir "${MAINT}"
MARKED=1
printf 'commit=%s\nstarted=%s\n' "${REV}" "$(date -Is)" > "${MAINT}/deployment"
systemctl stop "${TIMER}"

for i in $(seq 1 120); do
  state="$(systemctl show -p ActiveState --value "${SERVICE}")"
  if [ "${state}" = inactive ] || [ "${state}" = failed ]; then break; fi
  sleep 3
done
state="$(systemctl show -p ActiveState --value "${SERVICE}")"
[ "${state}" = inactive ] || [ "${state}" = failed ] || {
  echo "Worker ainda em ciclo, abortando antes da troca" >&2; exit 1;
}
# Apos parar o timer, checar novamente (o ultimo ciclo pode iniciar uma onda).
ensure_idle

echo "=== RECRIAR SOMENTE APP ==="
grep -Fq "${OLD_IMAGE}" "${COMPOSE}"
sed -i "s|${OLD_IMAGE}|${NEW_IMAGE}|g" "${COMPOSE}"
COMPOSE_CHANGED=1
FINAL="$(docker compose -f "${COMPOSE}" config --format json |
  python3 -c 'import json,sys; print(json.load(sys.stdin)["services"]["app"]["image"])')"
[ "${FINAL}" = "${NEW_IMAGE}" ]
SWITCH_STARTED=1
docker compose -f "${COMPOSE}" up -d --no-deps --no-build --force-recreate app

test "$(docker inspect odontopix-app-1 --format '{{.Config.Image}}')" = "${NEW_IMAGE}"
HEALTH_OK=0
for i in $(seq 1 30); do
  if curl -fsS --max-time 5 "${HEALTH}" >/dev/null; then HEALTH_OK=1; break; fi
  sleep 3
done
[ "${HEALTH_OK}" -eq 1 ]

echo "=== RESTAURAR TIMER ==="
systemctl start "${TIMER}"
systemctl is-active --quiet "${TIMER}"
rm -f "${MAINT}/deployment"
rmdir "${MAINT}"
MARKED=0
echo "[SAFE_DEPLOY_OK] imagem=${NEW_IMAGE} backup=${DUMP} timer=active"
