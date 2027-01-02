"use strict";
// Server log: credentials are masked, lines cannot be forged, a port already
// taken stops the start-up, and a widget failure is reported once.

const assert = require("assert");
const net = require("net");
const os = require("os");
const fs = require("fs");
const path = require("path");
const { spawn } = require("child_process");
const { log, redact } = require("../lib/log");
const { requestLog } = require("../lib/http/request-log");
const { WidgetCore } = require("../lib/widgets/core");

function testRedaction() {
  assert.strictEqual(redact("http://user:p@ss@192.0.2.1/x"), "http://***@192.0.2.1/x");
  assert.strictEqual(
    redact("GET https://exemple.test/a?apikey=abc123&x=1"),
    "GET https://exemple.test/a?apikey=***&x=1"
  );
  assert.strictEqual(redact("Bearer abcdefghij0123456789"), "Bearer ***");
  assert.strictEqual(redact("{ password: 'hunter2' }"), "{ password: '***' }");
  assert.strictEqual(redact("Basic authentication"), "Basic authentication");

  const lines = [];
  const original = console.error;
  console.error = (...args) => lines.push(args.join(" "));
  try {
    const error = new Error("failed on http://a:b@exemple.test");
    log.error("Boom\nFAKE line", error);
  } finally {
    console.error = original;
  }
  assert.ok(lines[0].includes(" ERROR "), "level printed");
  assert.ok(!lines[0].includes("a:b@"), "credentials masked, errors included");
  assert.ok(!/\nFAKE/.test(lines[0]), "continuation lines are indented");
  assert.ok(lines[0].includes("log.test.js"), "stack kept");
  console.log("PASS log: level, masked secrets, no forged line");
}

function testRedactionCost() {
  assert.strictEqual(redact("git+ssh://u:p@192.0.2.1/r"), "git+ssh://***@192.0.2.1/r");
  // A scheme of any length, or oddly written, never lets credentials through.
  const long = "x".repeat(100);
  assert.strictEqual(redact(`${long}://u:p@192.0.2.1`), `${long}://***@192.0.2.1`);

  const size = 64 * 1024;
  for (const unit of ["a.", "a-", "a+", "a", "a://", ":", "://@", "?a"]) {
    const path_ = "/" + unit.repeat(Math.ceil(size / unit.length));
    const times = [1, 2, 3].map(() => {
      const start = process.hrtime.bigint();
      redact(path_);
      return Number(process.hrtime.bigint() - start) / 1e6;
    });
    assert.ok(Math.min(...times) < 20, `${unit}: ${Math.min(...times)} ms`);
  }
  console.log("PASS log: a 64 kB path is masked in under 20 ms");
}

function testRequestLog() {
  const lines = [];
  let finish;
  requestLog({ info: line => lines.push(line) })(
    { method: "GET", originalUrl: "/api/agents/config?url=http%3A%2F%2Fexemple.test" },
    { statusCode: 200, on: (_event, handler) => (finish = handler) },
    () => {}
  );
  finish();
  assert.match(lines[0], /^GET \/api\/agents\/config 200 /);
  console.log("PASS log: query string left out of request lines");
}

async function testWidgetFailureOnce() {
  const lines = [];
  const cache = {};
  const core = new WidgetCore({
    root: path.join(__dirname, ".."),
    dataDir: os.tmpdir(),
    log: () => {},
    warn: line => lines.push(line),
    decryptSecret: v => v,
    encryptSecret: v => v,
    sanitizeText: v => String(v || ""),
    sanitizeUrl: v => String(v || ""),
    statusCache: cache
  });
  await core.load();
  const service = { url: "https://exemple.test/", widget: { type: "gotify" } };
  await core.check(service);
  await core.check(service);
  assert.strictEqual(lines.length, 1, "same cause reported once");
  assert.match(lines[0], /\[widget\] gotify \(https:\/\/exemple\.test\/\) failed: /);
  console.log("PASS log: widget failure reported once");
}

async function testPortTaken() {
  const blocker = net.createServer();
  await new Promise(resolve => blocker.listen(0, "0.0.0.0", resolve));
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "dashmon-log-"));
  const child = spawn(process.execPath, [path.join(__dirname, "..", "server.js")], {
    env: {
      PATH: process.env.PATH,
      DASHMON_MODE: "agent",
      DATA_DIR: dataDir,
      PORT: String(blocker.address().port)
    }
  });
  let output = "";
  child.stdout.on("data", chunk => (output += chunk));
  child.stderr.on("data", chunk => (output += chunk));
  const timer = setTimeout(() => child.kill("SIGKILL"), 10000);
  const code = await new Promise(resolve => child.on("close", resolve));
  clearTimeout(timer);
  blocker.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
  assert.strictEqual(code, 1, output);
  assert.match(output, /Cannot listen on [\d.]+:\d+/);
  console.log("PASS log: a taken port stops the start-up");
}

(async () => {
  testRedaction();
  testRedactionCost();
  testRequestLog();
  await testWidgetFailureOnce();
  await testPortTaken();
})().catch(error => {
  console.error(error);
  process.exit(1);
});
