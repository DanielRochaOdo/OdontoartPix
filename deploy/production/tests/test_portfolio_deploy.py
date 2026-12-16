"""Execute the real deploy flow with isolated service/command substitutes."""
import os
from pathlib import Path
import subprocess
import tempfile
import unittest

REPO = Path(__file__).resolve().parents[3]
BASH = "C:/Program Files/Git/bin/bash.exe" if os.name == "nt" else "bash"

STUB = r'''#!/usr/bin/env bash
set -euo pipefail
event() { echo "$1" >> "${ODONTOPIX_ROOT}/events"; }
case "$(basename "$0")" in
git)
  [[ "$*" != *rev-parse* ]] || echo abcdef123456
  ;;
flock) : ;;
curl) event health ;;
python3) sed -n 's/.*"image":"\([^"]*\)".*/\1/p' ;;
systemctl)
  case "$1" in
    stop|start) event "timer-$1" ;;
    show) echo inactive ;;
    is-active) : ;;
    *) exit 90 ;;
  esac
  ;;
docker)
  case "$1" in
    build) event build ;;
    inspect) cat "${ODONTOPIX_ROOT}/running" ;;
    compose)
      case " $* " in
        *" config "*)
          img="$(sed -n 's/.*image: //p' "${ODONTOPIX_ROOT}/compose.yaml")"
          printf '{"services":{"app":{"image":"%s"}}}\n' "${img}"
          ;;
        *" up "*)
          event cutover
          sed -n 's/.*image: //p' "${ODONTOPIX_ROOT}/compose.yaml" > "${ODONTOPIX_ROOT}/running"
          ;;
        *" run db:migrate "*) event runtime-migrations ;;
        *" run preflight:production "*)
          event new-preflight
          [[ "${FAIL_NEW_PREFLIGHT:-0}" == 0 ]]
          ;;
        *) exit 91 ;;
      esac
      ;;
    exec)
      case "$*" in
        *"node -e"*)
          event old-inventory
          [[ "${OLD_INVENTORY:-50}" == 50 ]]
          ;;
        *"app-1 npm run preflight:production"*)
          event old-preflight
          [[ "$(cat "${ODONTOPIX_ROOT}/schema")" == "${OLD_INVENTORY:-50}" ]]
          ;;
        *"select max(version)"*) cat "${ODONTOPIX_ROOT}/schema" ;;
        *"where version=51"*)
          if [[ "$(cat "${ODONTOPIX_ROOT}/schema")" == 51 ]]; then echo 1; else echo 0; fi
          ;;
        *"select count(*) from general_sync_runs"*) echo 0 ;;
        *"pg_dump -Fc"*) event backup; echo test-dump ;;
        *"pg_restore -l"*) event backup-check; cat >/dev/null ;;
        *"--single-transaction -f -"*)
          event admin-migration
          cat > "${ODONTOPIX_ROOT}/admin.sql"
          [[ "${FAIL_ADMIN:-0}" == 0 ]] || exit 92
          echo 51 > "${ODONTOPIX_ROOT}/schema"
          ;;
        *) exit 93 ;;
      esac
      ;;
    *) exit 94 ;;
  esac
  ;;
*) exit 95 ;;
esac
'''


class PortfolioDeployTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="odontopix-deploy-test-")
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        app = self.root / "app"
        for relative in (
            "deploy/production/guard-048-deploy.sh",
            "scripts/051-maintenance-sql.sh",
            "db/migrations/051_portfolio_daily_balances.sql",
        ):
            target = app / relative
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_text((REPO / relative).read_text(encoding="utf8"), encoding="utf8", newline="\n")
        (app / "db/migrations/048_grouped_incremental_batch_totals_pilot.sql").touch()
        (app / "Dockerfile").touch()
        (self.root / "compose.yaml").write_text("services:\n  app:\n    image: odontopix-app:old\n")
        (self.root / "running").write_text("odontopix-app:old\n")
        (self.root / "schema").write_text("50\n")
        (self.root / "events").touch()
        # Only the disposable test copy bypasses root and relocates /run paths.
        source = (REPO / "deploy/production/docker-safe-deploy.sh").read_text(encoding="utf8")
        source = source.replace('[ "${EUID}" -eq 0 ]', "true")
        source = source.replace('APP="${ROOT}/app"', 'export PATH="${ROOT}/bin:${PATH}"\nAPP="${ROOT}/app"')
        source = source.replace("MAINT=/run/odontopix-worker-maintenance", 'MAINT="${ROOT}/maintenance"')
        source = source.replace("exec 9>/run/lock/odontopix-safe-deploy.lock", 'exec 9>"${ROOT}/deploy.lock"')
        self.script = self.root / "deploy.sh"
        self.script.write_text(source, encoding="utf8", newline="\n")
        self.bin = self.root / "bin"
        self.bin.mkdir()
        for name in ("docker", "git", "flock", "curl", "python3", "systemctl"):
            command = self.bin / name
            command.write_text(STUB, encoding="utf8", newline="\n")
            command.chmod(0o755)

    def run_deploy(self, **options):
        root = self.root.as_posix()
        if os.name == "nt":
            root = "/" + root[0].lower() + root[2:]
        env = {**os.environ, "ODONTOPIX_ROOT": root, **options}
        result = subprocess.run([BASH, str(self.script)], env=env, text=True, capture_output=True, timeout=30)
        events = (self.root / "events").read_text().splitlines()
        return result, events

    def test_first_deploy_orders_backup_admin_validation_and_cutover(self):
        result, events = self.run_deploy()
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        expected = ["old-preflight", "build", "backup", "backup-check", "admin-migration",
                    "runtime-migrations", "new-preflight", "timer-stop", "cutover", "health", "timer-start"]
        self.assertEqual(events, expected)
        self.assertIn("create trigger trg_track_portfolio_daily_balance", (self.root / "admin.sql").read_text())
        self.assertEqual((self.root / "schema").read_text().strip(), "51")
        self.assertFalse((self.root / "maintenance").exists())

    def test_applied_migration_accepts_only_compatible_old_inventory(self):
        (self.root / "schema").write_text("51\n")
        result, events = self.run_deploy()
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn("old-inventory", events)
        self.assertNotIn("old-preflight", events)
        self.assertNotIn("admin-migration", events)
        self.assertLess(events.index("new-preflight"), events.index("cutover"))

    def test_other_old_schema_remains_blocked(self):
        (self.root / "schema").write_text("51\n")
        result, events = self.run_deploy(OLD_INVENTORY="49")
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(events, ["old-inventory", "old-preflight"])

    def test_admin_failure_keeps_old_app_and_timer(self):
        result, events = self.run_deploy(FAIL_ADMIN="1")
        self.assertNotEqual(result.returncode, 0)
        self.assertNotIn("runtime-migrations", events)
        self.assertNotIn("timer-stop", events)
        self.assertEqual((self.root / "running").read_text().strip(), "odontopix-app:old")

    def test_retry_after_new_preflight_failure(self):
        result, events = self.run_deploy(FAIL_NEW_PREFLIGHT="1")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("admin-migration", events)
        self.assertNotIn("timer-stop", events)
        (self.root / "events").write_text("")
        retry, retried_events = self.run_deploy()
        self.assertEqual(retry.returncode, 0, retry.stdout + retry.stderr)
        self.assertNotIn("admin-migration", retried_events)
        self.assertIn("cutover", retried_events)


if __name__ == "__main__":
    unittest.main()
