"use strict";
// Lanceur de tests : pas de dependance externe, comme le reste du projet.
// Chaque fichier de test est un script autonome qui sort en erreur s'il echoue.

const path = require("path");
const { spawnSync } = require("child_process");

const SUITES = [
  "docker.test.js",
  "dockerfile.test.js",
  "widgets-registry.test.js",
  "widgets-core.test.js",
  "widgets-lichess.test.js",
  "widgets-probe.test.js",
  "widgets-links.test.js",
  "widgets-renderers.test.js",
  "widgets-status.test.js",
  "supervisions.test.js",
  "frontend.test.js",
  "agent.test.js",
  "agent-pairing.test.js",
  "apt.test.js",
  "security-headers.test.js",
  "request-origin.test.js",
  "rate-limit.test.js",
  "replication-config.test.js",
  "config-patch.test.js",
  "local-metrics.test.js",
  "speedtest.test.js",
  "version.test.js",
  "script-versions.test.js",
  "setup-script.test.js",
  "api-errors.test.js",
  "log.test.js",
  "opencode-widget.test.js",
  "sanitize.test.js",
  "secrets.test.js",
  "confirm-dialog.test.js",
  "apt-report.test.js",
  "opencode-report.test.js",
  "claude-stats.test.js",
  "claude-team.test.js",
  "smart-report.test.js",
  "directory-report.test.js",
  "wireguard-report.test.js",
  "replication-draft.test.js",
  "host-monitoring-draft.test.js",
  "config-routes.test.js",
  "config-fields.test.js",
  "config-normalize.test.js",
  "config-parity.test.js",
  "icons-routes.test.js",
  "import-cycles.test.js",
  "settings.test.js",
  "config-repository.test.js",
  "config-store.test.js",
  "themes.test.js",
  "widget-secrets.test.js",
  "auth.test.js",
  "session-routes.test.js",
  "editor-drag.test.js",
  "editor-draft.test.js"
];

let failed = 0;
for (const suite of SUITES) {
  const file = path.join(__dirname, suite);
  console.log("\n=== " + suite + " ===");
  const result = spawnSync(process.execPath, [file], { stdio: "inherit" });
  if (result.status !== 0) failed++;
}

if (failed) {
  console.error("\n" + failed + " suite(s) en echec");
  process.exit(1);
}
console.log("\nToutes les suites passent");
