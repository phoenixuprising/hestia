import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createServer } from "node:http";
import { promisify } from "node:util";
import { test } from "node:test";
import { testFetch, testServer } from "./support/server.mjs";

const exec = promisify(execFile);

const nodeServer = (script, extra = {}) => testServer({ command: process.execPath, args: ["-e", script],
  startupTimeout: 1000, stopTimeout: 100, killTimeout: 1000, ...extra });

test("Puma closes its command pipe while a signal handler writes", { timeout: 8000 }, async () => {
  const { stdout } = await exec("bundle", ["exec", "ruby", "tests/support/puma_notify_close.rb"], { timeout: 6000 });
  assert.match(stdout, /command-pipe close completed/);
});

test("server lifecycle accepts split readiness and tolerates an already-exited child", async t => {
  const server = nodeServer('process.stdout.write("listen"); setTimeout(() => process.stdout.write("ing on test\\n"), 10); setInterval(() => {}, 1000);');
  t.after(() => server.stop());
  await server.start();
  assert.ok(server.pid);
  await server.stop();
  await server.stop();
  await server.start();
  await server.stop();
});

test("server lifecycle reports spawn failure and exit before readiness without hanging", async () => {
  await assert.rejects(testServer({ command: "hestia-test-nonexistent-executable" }).start(), /ENOENT/);
  await assert.rejects(nodeServer("process.exit(7)").start(), /code=7/);
});

test("startup timeout kills the child and retains the original startup failure", async () => {
  const server = nodeServer('process.on("SIGTERM", () => {}); setInterval(() => {}, 1000);', { startupTimeout: 1000 });
  await assert.rejects(server.start(), /startup timed out.*Cleanup failed:.*SIGKILL/s);
  assert.throws(() => process.kill(server.pid, 0), { code: "ESRCH" });
});

test("unresponsive graceful shutdown is killed and fails instead of silently passing", { timeout: 3000 }, async t => {
  const server = nodeServer('process.on("SIGTERM", () => {}); console.log("Listening on test"); setInterval(() => {}, 1000);');
  t.after(() => {
    try { process.kill(server.pid, "SIGKILL"); } catch (error) { if (error.code !== "ESRCH") throw error; }
  });
  await server.start();
  const start = Date.now();
  await assert.rejects(server.stop(), /did not exit after SIGTERM.*SIGKILL terminated it/s);
  assert.ok(Date.now() - start < 2000);
  assert.throws(() => process.kill(server.pid, 0), { code: "ESRCH" });
});

test("test HTTP requests close connections and time out stalled response bodies", { timeout: 5000 }, async t => {
  const sockets = new Set();
  const server = createServer((request, response) => {
    assert.equal(request.headers.connection, "close");
    response.writeHead(200);
    response.write("partial");
  });
  server.on("connection", socket => { sockets.add(socket); socket.on("close", () => sockets.delete(socket)); });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => {
    for (const socket of sockets) socket.destroy();
    await new Promise(resolve => server.close(resolve));
  });
  const response = await testFetch("http://127.0.0.1:" + server.address().port, {}, 1000);
  assert.equal(response.status, 200);
  await assert.rejects(response.text(), /abort|timeout/i);
});
