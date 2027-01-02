"use strict";
// One log line per answered request: method, path, status and duration. The
// query string is left out: it carries addresses and could carry secrets.

function requestLog(log) {
  return (req, res, next) => {
    const start = Date.now();
    res.on("finish", () => {
      const path = req.originalUrl.split("?")[0];
      log.info(`${req.method} ${path} ${res.statusCode} ${Date.now() - start}ms`);
    });
    next();
  };
}

module.exports = { requestLog };
