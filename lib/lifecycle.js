"use strict";
// Starting and stopping the server process.

// How often the status loop wakes up; each widget then decides, from its
// manifest period, whether its service is due.
const STATUS_INTERVAL = 5 * 60 * 1000;
// Graceful shutdown gives open requests this long before forcing the exit.
const SHUTDOWN_TIMEOUT = 10000;

async function startServer({
  app,
  settings,
  widgetCore,
  supervisionCore,
  statusMonitor,
  log,
  onWidgetsLoaded,
  onShutdown
}) {
  let httpServer;
  let statusTimer;

  function shutdown(signal) {
    log.info(`${signal} received, shutting down…`);
    clearInterval(statusTimer);
    // Pending writes (click counts) go to disk before the exit.
    try {
      if (onShutdown) onShutdown();
    } catch (error) {
      log.error(`Shutdown task failed: ${error.message}`);
    }
    const exit = () => {
      log.info("Server stopped.");
      process.exit(0);
    };
    if (httpServer) httpServer.close(exit);
    else exit();
    setTimeout(() => {
      log.error("Forced exit (shutdown timeout).");
      process.exit(1);
    }, SHUTDOWN_TIMEOUT).unref();
  }

  // An uncaught exception may leave the process in an unknown state: exit and
  // let Docker restart it. A rejected promise nobody handled (typically a bug
  // in one widget plugin) is only logged: it must not take the whole
  // dashboard down.
  process.on("uncaughtException", error => {
    log.error("Uncaught exception:", error);
    process.exit(1);
  });
  process.on("unhandledRejection", reason => {
    log.error("Unhandled rejection (server keeps running):", reason);
  });
  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));

  // Supervision plugins, in both modes (an agent collects their reports),
  // loaded before listening so the first metrics already carry them.
  if (supervisionCore) {
    try {
      await supervisionCore.load();
    } catch (error) {
      log.error(`Supervision plugin registry unreadable: ${error.message}`);
    }
  }

  // An agent has no widgets and no status loop.
  if (!settings.agentMode) {
    // The registry must be loaded before listening and before any status
    // cycle: otherwise /api/widgets could answer an empty list on the very
    // first page load, and the core would ignore types it does not know yet.
    try {
      await widgetCore.load();
    } catch (error) {
      log.error(`Widget registry unreadable: ${error.message}`);
    }
    try {
      if (onWidgetsLoaded) onWidgetsLoaded();
    } catch (error) {
      log.error(`Start-up task after loading widgets failed: ${error.message}`);
    }
    // Web links are services without a widget, checked by the plugin claiming
    // the "link" slot. Without it nothing checks them: say so at start-up
    // rather than leave grey tiles.
    if (!widgetCore.linkPlugin()) {
      log.warn('No link plugin (defaultFor: "link"): web links will not be checked');
    }
  }

  // Express passes the listen error (port taken...) to this callback: without
  // this check the process would stay up, status loop running, serving nothing.
  httpServer = app.listen(settings.port, settings.bindAddress, error => {
    if (error) {
      log.error(`Cannot listen on ${settings.bindAddress}:${settings.port}: ${error.message}`);
      process.exit(1);
    }
    log.info(`Dashmon: http://${settings.bindAddress}:${settings.port}`);
  });

  if (!settings.agentMode) {
    // A failed cycle is reported and the next one still runs.
    const refresh = () =>
      statusMonitor.refresh().catch(error => log.error("Status cycle failed:", error));
    statusTimer = setInterval(refresh, STATUS_INTERVAL);
    await refresh();
  }
}

module.exports = { startServer };
