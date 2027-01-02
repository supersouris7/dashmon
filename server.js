"use strict";
// Dashmon server entry point.
//
// createApp() assembles the application from the modules in lib/: it reads the
// settings, prepares the data, then builds the Express pipeline in order —
// security, rate limits, authentication, routes, error handlers. start() loads
// the widgets, listens and runs the status loop.
//
// Where to look:
//   lib/config/   settings (environment), config.json, validation, migrations
//   lib/http/     outgoing HTTP client, security middleware, logging, errors
//   lib/routes/   every HTTP endpoint, one file per topic
//   lib/widgets/  plugin registry and widget core (widgets live in widgets/)
//   lib/supervisions/  core of the supervision plugins (cards in supervisions/)
//   lib/status/   status loop of the monitored services
//   lib/host/     metrics of the machine running Dashmon
//   lib/agent/    agent protocol, identity and pairing

// libuv thread pool size, set before any asynchronous work (DNS, fs). Most of
// the work waits on outgoing requests, which do not use the pool: 4 is enough.
process.env.UV_THREADPOOL_SIZE = process.env.UV_THREADPOOL_SIZE || "4";

const { apiError } = require("./lib/http/api-errors");
const express = require("express");
const os = require("os");
const path = require("path");

const { readSettings } = require("./lib/config/settings");
const { ConfigStore } = require("./lib/config/store");
const { createConfigRepository } = require("./lib/config/repository");
const { runStartupMigrations, ensureHostIds } = require("./lib/config/migrations");
const { createConfigNormalizer } = require("./lib/config/normalize");
const { createSecretCodec } = require("./lib/config/secrets");
const { loadAgentIdentity } = require("./lib/agent/identity");
const { createAgentToken } = require("./lib/agent/agent-token");
const { AgentTokenStore, importConfigTokens } = require("./lib/agent/token-store");
const { createAgentPairing } = require("./lib/agent/pairing");
const agentProtocol = require("./lib/agent/protocol");
const { createReplicationConfig } = require("./lib/agent/replication-config");
const httpClient = require("./lib/http/client");
const { createAuth } = require("./lib/http/auth");
const { createAuthFailures } = require("./lib/http/auth-failures");
const { SessionStore } = require("./lib/http/session-store");
const { securityHeaders } = require("./lib/http/security-headers");
const { verifyRequestOrigin } = require("./lib/http/request-origin");
const { createRequestLimits } = require("./lib/http/rate-limit");
const { agentApiFilter } = require("./lib/http/agent-mode");
const { requestLog } = require("./lib/http/request-log");
const { notFound, errorHandler } = require("./lib/http/errors");
const { WidgetCore } = require("./lib/widgets/core");
const { SupervisionCore } = require("./lib/supervisions/core");
const { createStatusMonitor } = require("./lib/status/monitor");
const { createHostMetrics } = require("./lib/host/metrics");
const { createUsageSource } = require("./lib/host/usage-source");
const { readUsageReport } = require("./lib/host/usage-report");
const { registerSessionRoutes } = require("./lib/routes/session");
const { registerSystemRoutes } = require("./lib/routes/system");
const { registerWidgetRoutes, registerSupervisionRoutes } = require("./lib/routes/widgets");
const { registerAgentRoutes } = require("./lib/routes/agents");
const { registerConfigRoutes } = require("./lib/routes/config");
const { registerIconRoutes } = require("./lib/routes/icons");
const { registerThemeRoutes } = require("./lib/routes/themes");
const { registerPageRoutes } = require("./lib/routes/pages");
const { registerHostMetricsRoutes } = require("./lib/routes/host-metrics");
const { registerAgentConfigRoutes } = require("./lib/routes/agent-config");
const { registerStatusRoutes } = require("./lib/routes/status");
const { startServer } = require("./lib/lifecycle");
const { sanitizeText, sanitizeUrl } = require("./lib/sanitize");
const { describeVersion } = require("./lib/version");
const { log } = require("./lib/log");

// Upper bound for one outgoing check, shared by the core and the plugins.
const STATUS_TIMEOUT = 4000;

// --- Services --------------------------------------------------------------

function createServices(settings) {
  const { agentMode } = settings;
  // Widget secrets are encrypted at rest with DASHMON_MASTER_KEY, required in
  // the main dashboard (see lib/config/settings.js).
  const secrets = createSecretCodec(settings.masterKey);
  if (settings.masterKey && settings.masterKey.length < 32) {
    log.warn(
      "⚠ DASHMON_MASTER_KEY is short: use at least 32 random characters (openssl rand -hex 32)."
    );
  }

  // The widget core loads the registry and runs the checks. It knows no widget
  // by name: adding a widget never requires changing this file.
  httpClient.configure({ insecure: settings.insecureTls, timeout: STATUS_TIMEOUT });
  const statusCache = {};
  const widgetCore = new WidgetCore({
    root: settings.rootDir,
    dataDir: settings.dataDir,
    log: message => log.info(message),
    warn: message => log.warn(message),
    decryptSecret: secrets.decryptSecret,
    encryptSecret: secrets.encryptSecret,
    sanitizeText,
    sanitizeUrl,
    statusCache
  });

  const configRepository = createConfigRepository({
    store: new ConfigStore(settings.configFile, { log }),
    agentMode
  });
  runStartupMigrations(settings, configRepository);
  const readConfig = () => configRepository.read();
  const agentId = agentMode ? loadAgentIdentity(settings.dataDir) : "";

  // Pairing: the agents this dashboard reads metrics from.
  const pairing = createReplicationConfig({
    sanitizeUrl,
    sanitizeText,
    defaultName: os.hostname().slice(0, 100)
  });
  // Tokens, both ways, obtained by the pairing itself (lib/agent/pairing.js):
  // an agent keeps the one it generated, the main dashboard keeps each
  // agent's, encrypted with the widget secrets' key.
  const agentToken = agentMode
    ? createAgentToken({ dataDir: settings.dataDir, pairingKey: settings.syncToken, log })
    : null;
  if (agentToken && !agentToken.paired() && !settings.syncToken) {
    log.warn(
      "Agent not paired yet: the first dashboard that pairs it becomes its owner. Pair it from your dashboard now, or set DASHMON_SYNC_TOKEN as a pairing key."
    );
  }
  let agentPairing = null;
  if (!agentMode) {
    const tokenStore = new AgentTokenStore({
      dataDir: settings.dataDir,
      encryptSecret: secrets.encryptSecret,
      decryptSecret: secrets.decryptSecret
    });
    const moved = importConfigTokens(configRepository, tokenStore);
    if (moved) log.info(`Moved ${moved} agent token(s) out of config.json.`);
    agentPairing = createAgentPairing({
      store: tokenStore,
      request: httpClient.apiRequest,
      timeout: STATUS_TIMEOUT,
      fallbackToken: settings.syncToken,
      peers: () => pairing.sanitizeReplication(readConfig().replication).secondaries,
      log
    });
  }
  // Supervision cards contributed as plugins (supervisions/): like the
  // widgets, adding one never requires changing this file. Loaded in both
  // modes: an agent collects their reports for the main dashboard.
  const supervisionCore = new SupervisionCore({
    root: settings.rootDir,
    dataDir: settings.dataDir,
    log: message => log.info(message),
    warn: message => log.warn(message),
    sanitizeText,
    reportFile: settings.reportFile
  });

  const normalizeConfig = createConfigNormalizer({
    serializeWidget: widget => widgetCore.serializeWidget(widget),
    sanitizeReplication: pairing.sanitizeReplication,
    pluginSettings: () => supervisionCore.settingsSchemas()
  });

  const statusMonitor = createStatusMonitor({ widgetCore, statusCache, readConfig, log });
  const hostMetrics = createHostMetrics({ settings, readConfig, agentId, log, supervisionCore });
  const auth = createAuth({
    password: settings.password,
    sessions: new SessionStore(path.join(settings.dataDir, "sessions.json"))
  });
  const failures = createAuthFailures();
  setInterval(() => failures.cleanup(), 300000).unref();
  const limits = createRequestLimits();

  return {
    widgetCore,
    supervisionCore,
    configRepository,
    readConfig,
    pairing,
    agentToken,
    agentPairing,
    normalizeConfig,
    statusMonitor,
    hostMetrics,
    auth,
    failures,
    limits
  };
}

// --- Express pipeline (order matters) ----------------------------------------

// A reverse proxy in front without TRUST_PROXY: every client then shares the
// proxy address, so one client's wrong passwords block everyone. Said once.
function warnUntrustedProxy() {
  let warned = false;
  return (req, _res, next) => {
    if (!warned && req.get("X-Forwarded-For")) {
      warned = true;
      log.warn(
        "⚠ Requests carry X-Forwarded-For but TRUST_PROXY is 0: behind a reverse proxy, set TRUST_PROXY=1 so that login limits apply per client."
      );
    }
    next();
  };
}

// Parsing, security headers, origin check, rate limits, then the
// authentication of the mode: sync token on an agent, session on the main
// dashboard.
function applySecurity(app, settings, { auth, failures, limits, agentToken }) {
  const { agentMode } = settings;
  if (settings.trustProxy > 0) app.set("trust proxy", settings.trustProxy);
  app.disable("x-powered-by");
  if (settings.trustProxy === 0) app.use(warnUntrustedProxy());
  app.use(express.json({ limit: "1mb", strict: true }));
  app.use(securityHeaders);
  app.use(verifyRequestOrigin);

  app.use("/api", limits.writes);
  app.use("/api/status", limits.reads);
  app.use("/api/sync/metrics", limits.reads);
  app.use("/api/host-metrics", limits.reads);
  app.use("/api/replication/metrics", limits.reads);

  // Agents expose only token-authenticated APIs, never browser sessions.
  if (agentMode) {
    app.use("/api", agentApiFilter);
    // The pairing route checks the token itself (lib/agent/agent-token.js).
    app.post("/api/sync/pair", agentToken.pairHandler);
    app.use("/api", (req, res, next) => {
      // Not a 401: the dashboard would drop its token and try to pair again.
      if (agentToken.unreadable()) {
        return res.status(503).json({ error: "agent_token_unreadable" });
      }
      if (!agentToken.valid(req)) {
        return res.status(401).json({ ...apiError("agent_auth_required") });
      }
      next();
    });
  } else {
    registerSessionRoutes(app, {
      password: settings.password,
      auth,
      failures,
      rateLimit: limits.writes,
      log
    });
  }
  app.use(requestLog(log));
}

function registerRoutes(app, settings, version, services) {
  const {
    widgetCore,
    supervisionCore,
    configRepository,
    readConfig,
    pairing,
    agentToken,
    agentPairing,
    normalizeConfig,
    statusMonitor,
    hostMetrics,
    auth
  } = services;
  const { agentMode } = settings;
  registerSystemRoutes(app, { settings, version, readConfig });
  registerWidgetRoutes(app, { widgetCore, agentMode });
  registerSupervisionRoutes(app, { supervisionCore, agentMode });

  const { readAgents } = registerAgentRoutes(app, {
    readConfig,
    sanitizeReplication: pairing.sanitizeReplication,
    sanitizeSyncUrl: pairing.sanitizeSyncUrl,
    request: httpClient.apiRequest,
    assess: agentProtocol.assess,
    compareVersion: agentProtocol.compareVersion,
    ownVersion: version,
    agentPairing,
    timeout: STATUS_TIMEOUT,
    cacheMs: settings.hostMetricsInterval,
    log
  });
  const { flushUsage } = registerConfigRoutes(app, {
    readConfig,
    writeConfig: config => configRepository.write(config),
    revision: config => configRepository.revision(config),
    normalize: config => configRepository.ensureLocalHost(normalizeConfig(config)),
    ensureHostIds: () => ensureHostIds(configRepository),
    forBrowser: config => widgetCore.forBrowser(config),
    restoreSecrets: (incoming, current) => widgetCore.restoreSecrets(incoming, current),
    logger: log
  });
  registerIconRoutes(app, { iconsDir: settings.iconsDir, agentMode, log });
  registerThemeRoutes(app, {
    nativeDir: settings.themesNativeDir,
    customDir: settings.themesCustomDir,
    log
  });
  registerPageRoutes(app, {
    publicDir: settings.publicDir,
    password: settings.password,
    auth,
    agentMode,
    versionLabel: version.label,
    hostMetricsInterval: settings.hostMetricsInterval
  });
  registerHostMetricsRoutes(app, {
    hostMetrics,
    agentMode,
    validSyncToken: req => Boolean(agentToken?.valid(req))
  });
  registerAgentConfigRoutes(app, {
    agentMode,
    configRepository,
    hostMetrics,
    pluginSettings: () => supervisionCore.settingsSchemas(),
    log
  });
  registerStatusRoutes(app, { statusMonitor, log });

  app.use(notFound);
  app.use(errorHandler(log));
  return { flushUsage, readAgents };
}

function createApp() {
  const settings = readSettings(process.env, { root: __dirname });
  const version = describeVersion(settings);
  const services = createServices(settings);
  const { widgetCore, supervisionCore, configRepository, readConfig, statusMonitor } = services;

  const app = express();
  applySecurity(app, settings, services);
  const { flushUsage, readAgents } = registerRoutes(app, settings, version, services);
  // Supervision reports offered to the widgets (OpenCode tile).
  widgetCore.supervision = createUsageSource({
    readConfig,
    readAgents,
    sanitizeReplication: services.pairing.sanitizeReplication,
    // The report file of the supervision plugin of the same name.
    readLocal: kind => {
      const file = supervisionCore.filePath(kind, "report");
      return file ? readUsageReport(file) : null;
    }
  });

  // Once the widget schemas are known: secrets still stored in clear text
  // (installs that ran without a master key) are encrypted on disk.
  function encryptStoredSecrets() {
    const config = readConfig();
    const count = widgetCore.encryptPlaintextSecrets(config);
    if (count) {
      configRepository.write(config);
      log.info(`Encrypted ${count} widget secret(s) stored in clear text.`);
    }
  }

  return {
    app,
    start: () =>
      startServer({
        app,
        settings,
        widgetCore,
        supervisionCore,
        statusMonitor,
        log,
        onWidgetsLoaded: encryptStoredSecrets,
        onShutdown: flushUsage
      })
  };
}

// Builds and starts the application; a configuration error (missing
// variable...) is reported in one readable line instead of a stack trace.
function main() {
  let application;
  try {
    application = createApp();
  } catch (error) {
    log.error("Start-up failed:", error.message);
    process.exit(1);
  }
  application.start().catch(error => {
    log.error("Start-up failed:", error);
    process.exit(1);
  });
}

if (require.main === module) main();
module.exports = { createApp, main };
