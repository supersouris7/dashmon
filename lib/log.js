"use strict";
// Server log lines, prefixed with a readable timestamp and the level
// ("2026-10-30 09:15:02 WARN").
// Messages are passed as separate arguments, never concatenated into a format
// string, so a value containing "%s" cannot alter the line.

const util = require("util");

// Last line of defence: whatever a caller or a remote service puts in a
// message, credentials are masked and no value can start a new log line
// (continuation lines, stacks included, are indented).
const SECRET_PATTERNS = [
  // user:password@ in a URL. Anchored on "://", whatever the scheme: matching
  // the scheme too costs quadratic time on long dotted paths.
  [/(:\/\/)[^/\s?#"']*@/g, "$1***@"],
  // ?token=..., &apikey=..., &password=...
  [/([?&][\w-]*(?:token|key|secret|password|passwd|pwd|auth|sig)=)[^&#\s"']+/gi, "$1***"],
  [/\b(Bearer|Basic) +[\w.~+/=-]{16,}/g, "$1 ***"],
  // Quoted values of sensitive fields, as printed for headers and objects.
  [
    /((?:token|secret|password|passwd|api[_-]?key|authorization|cookie)["']?\s*[:=]\s*)(["'])(?:(?!\2)[^\\\n]|\\.)*\2/gi,
    "$1$2***$2"
  ]
];

function redact(text) {
  return SECRET_PATTERNS.reduce((out, [pattern, mask]) => out.replace(pattern, mask), text);
}

function clean(value) {
  if (value === null || !["string", "object"].includes(typeof value)) return value;
  const text = typeof value === "string" ? value : util.inspect(value, { breakLength: Infinity });
  return redact(text).replace(/\r?\n|\r/g, "\n    ");
}

function timestamp() {
  return new Date()
    .toISOString()
    .replace("T", " ")
    .replace(/\.\d{3}Z$/, "");
}

const log = {
  info: (...args) => console.log(timestamp(), "INFO", ...args.map(clean)),
  warn: (...args) => console.warn(timestamp(), "WARN", ...args.map(clean)),
  error: (...args) => console.error(timestamp(), "ERROR", ...args.map(clean))
};

module.exports = { log, redact };
