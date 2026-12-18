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
case "${0##*/}" in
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
          cd "${ODONTOPIX_ROOT}/running-app"
          node -e "$5"
          ;;
        *"app-1 npm run preflight:production"*)
          event old-preflight
          [[ "$(cat "${ODONTOPIX_ROOT}/schema")" == "${OLD_INVENTORY:-50}" ]]
          ;;
        *"select max(version)"*) cat "${ODONTOPIX_ROOT}/schema" ;;
        *"select count(*) from general_sync_runs"*) echo 0 ;;
        *"pg_dump -Fc"*) event backup; echo test-dump ;;
        *"pg_restore -l"*) event backup-check; cat >/dev/null ;;
        *"ON_ERROR_STOP=1 --single-transaction -f -"*)
          sql="$(cat)"
          case "${sql}" in
            *"create trigger trg_track_portfolio_daily_balance"*) version=51 ;;
            *"create or replace function public.portfolio_report_date_v1"*) version=52 ;;
            *"create table public.dashboard_progress_links"*) version=53 ;;
            *"create or replace function public.bind_campaign_batch_member_target_v1()"*) version=54 ;;
            *) exit 92 ;;
          esac
          event "admin-${version}"
          printf '%s\n' "${sql}" > "${ODONTOPIX_ROOT}/admin-${version}.sql"
          [[ "$(cat "${ODONTOPIX_ROOT}/schema")" == "$((version-1))" ]] || exit 96
          [[ "${FAIL_ADMIN:-0}" != "${version}" ]] || exit 97
          echo "${version}" > "${ODONTOPIX_ROOT}/schema"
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
            "db/migrations/052_portfolio_report_date_parallel.sql",
            "db/migrations/053_dashboard_progress_links.sql",
            "db/migrations/054_reduce_sync_link_writes.sql",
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

    def run_deploy(self, *, missing_version=None, **options):
        inventory = self.root / "running-app/db/migrations"
        inventory.mkdir(parents=True, exist_ok=True)
        for version in range(1, int(options.get("OLD_INVENTORY", "50")) + 1):
            if version != missing_version:
                (inventory / f"{version:03d}_fixture.sql").touch()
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
        expected = ["old-preflight", "build", "backup", "backup-check",
                    "admin-51", "admin-52", "admin-53", "admin-54", "runtime-migrations",
                    "new-preflight", "timer-stop", "cutover", "health", "timer-start"]
        self.assertEqual(events, expected)
        self.assertIn("pg_try_advisory_xact_lock(17483621,20260821)", (self.root / "admin-51.sql").read_text(encoding="utf8"))
        for version, name in ((52, "portfolio_report_date_parallel"), (53, "dashboard_progress_links"),
                              (54, "reduce_sync_link_writes")):
            migration = REPO / f"db/migrations/{version:03d}_{name}.sql"
            self.assertEqual((self.root / f"admin-{version}.sql").read_text(encoding="utf8").strip(),
                             migration.read_text(encoding="utf8").strip())
        self.assertEqual((self.root / "schema").read_text().strip(), "54")
        self.assertFalse((self.root / "maintenance").exists())

    def test_retry_after_052_failure_resumes_from_051(self):
        self.check_admin_retry(52, ["admin-52", "admin-53", "admin-54"])

    def test_retry_after_053_failure_resumes_from_052(self):
        self.check_admin_retry(53, ["admin-53", "admin-54"])

    def test_retry_after_054_failure_resumes_from_053(self):
        self.check_admin_retry(54, ["admin-54"])

    def check_admin_retry(self, version, pending):
        failure, failed_events = self.run_deploy(FAIL_ADMIN=str(version))
        self.assertNotEqual(failure.returncode, 0)
        self.assertEqual(failed_events[-2:], [f"admin-{version - 1}", f"admin-{version}"])
        self.assertEqual((self.root / "schema").read_text().strip(), str(version - 1))
        self.assertNotIn("runtime-migrations", failed_events)
        self.assertNotIn("timer-stop", failed_events)
        (self.root / "events").write_text("")
        result, events = self.run_deploy()
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertEqual(events[:2], ["old-inventory", "health"])
        self.assertNotIn("old-preflight", events)
        self.assertEqual([e for e in events if e.startswith("admin-")], pending)
        self.assertLess(events.index("admin-54"), events.index("runtime-migrations"))
        self.assertLess(events.index("new-preflight"), events.index("cutover"))

    def test_other_old_schema_remains_blocked(self):
        for schema in ("51", "53", "54"):
            with self.subTest(schema=schema):
                (self.root / "schema").write_text(schema + "\n")
                (self.root / "events").write_text("")
                result, events = self.run_deploy(OLD_INVENTORY="49")
                self.assertNotEqual(result.returncode, 0)
                self.assertEqual(events, ["old-inventory", "old-preflight"])

    def test_admin_failure_keeps_old_app_and_timer(self):
        result, events = self.run_deploy(FAIL_ADMIN="51")
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(events[-1], "admin-51")
        self.assertNotIn("runtime-migrations", events)
        self.assertNotIn("timer-stop", events)
        self.assertEqual((self.root / "running").read_text().strip(), "odontopix-app:old")

    def test_incomplete_inventory_blocks_retry(self):
        (self.root / "schema").write_text("52\n")
        result, events = self.run_deploy(OLD_INVENTORY="51", missing_version=49)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("Inventario de migrations da imagem invalido", result.stderr)
        self.assertEqual(events, ["old-inventory"])

    def test_retry_with_image_50_after_new_preflight_failure(self):
        self.check_preflight_retry("50")

    def test_retry_with_image_51_after_new_preflight_failure(self):
        self.check_preflight_retry("51")

    def test_retry_with_image_52_after_new_preflight_failure(self):
        self.check_preflight_retry("52")

    def test_retry_with_image_53_after_new_preflight_failure(self):
        self.check_preflight_retry("53")

    def test_schema_054_with_matching_image_requires_full_preflight(self):
        (self.root / "schema").write_text("54\n")
        result, events = self.run_deploy(OLD_INVENTORY="54")
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertEqual(events[:2], ["old-inventory", "old-preflight"])
        self.assertFalse(any(e.startswith("admin-") for e in events))
        self.assertLess(events.index("new-preflight"), events.index("cutover"))

    def check_preflight_retry(self, version):
        (self.root / "schema").write_text(version + "\n")
        result, events = self.run_deploy(OLD_INVENTORY=version, FAIL_NEW_PREFLIGHT="1")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("old-preflight", events)
        self.assertIn("admin-54", events)
        self.assertIn("new-preflight", events)
        self.assertNotIn("timer-stop", events)
        self.assertEqual((self.root / "schema").read_text().strip(), "54")
        (self.root / "events").write_text("")
        retry, retried_events = self.run_deploy(OLD_INVENTORY=version)
        self.assertEqual(retry.returncode, 0, retry.stdout + retry.stderr)
        self.assertFalse(any(e.startswith("admin-") for e in retried_events))
        self.assertEqual(retried_events[:2], ["old-inventory", "health"])
        self.assertNotIn("old-preflight", retried_events)
        self.assertIn("new-preflight", retried_events)
        self.assertIn("cutover", retried_events)


if __name__ == "__main__":
    unittest.main()
