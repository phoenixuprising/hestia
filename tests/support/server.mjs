import { spawn } from "node:child_process";

function within(promise, milliseconds) {
  let timer;
  return Promise.race([promise, new Promise(resolve => {
    timer = setTimeout(() => resolve(null), milliseconds);
  })]).finally(() => clearTimeout(timer));
}

export function testServer({ command = "bundle", args = ["exec", "puma", "-C", "config/puma.rb"], env,
  startupTimeout = 10000, stopTimeout = 3000, killTimeout = 1000 } = {}) {
  let run;
  let diagnostics = "";
  const lifecycle = () => run.output.split("\n").filter(line => /listening|graceful|stopping|goodbye/i.test(line)).slice(-8).join("\n");
  const stop = async () => {
    if (!run || run.finished) return;
    const current = run;
    current.child.kill("SIGTERM");
    if (await within(current.exited, stopTimeout)) return;
    current.child.kill("SIGKILL");
    const killed = await within(current.exited, killTimeout);
    if (!killed) {
      current.child.stdout?.destroy();
      current.child.stderr?.destroy();
      current.child.unref();
    }
    throw new Error(`Test server PID ${current.child.pid} did not exit after SIGTERM within ${stopTimeout}ms; SIGKILL ${killed ? "terminated it" : "also timed out"}.\n${lifecycle()}`);
  };
  const start = async () => {
    if (run && !run.finished) throw new Error("The test server is already running.");
    const child = spawn(command, args, { env: env ?? process.env, stdio: ["ignore", "pipe", "pipe"] });
    const current = { child, output: "", finished: false };
    const capture = chunk => {
      current.output = (current.output + chunk).slice(-32000);
      diagnostics = (diagnostics + chunk).slice(-128000);
    };
    run = current;
    current.exited = new Promise(resolve => {
      const finish = result => {
        if (current.finished) return;
        current.finished = true;
        resolve(result);
      };
      child.once("error", error => finish({ error }));
      child.once("exit", (code, signal) => finish({ code, signal }));
    });
    try {
      await new Promise((resolve, reject) => {
        let settled = false;
        const timer = setTimeout(() => done(new Error(`Test server startup timed out after ${startupTimeout}ms.\n${lifecycle()}`)), startupTimeout);
        const done = error => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          child.stdout?.off("data", output);
          child.stderr?.off("data", output);
          error ? reject(error) : resolve();
        };
        const output = chunk => {
          capture(chunk);
          if (/listening on/i.test(current.output)) done();
        };
        child.stdout?.on("data", output);
        child.stderr?.on("data", output);
        current.exited.then(result => done(new Error(`Test server exited before readiness: ${result.error?.message ?? `code=${result.code} signal=${result.signal}`}.\n${current.output.slice(0, 4000)}\n${current.output.length > 4000 ? current.output.slice(-1000) : ""}`)));
      });
      child.stdout?.on("data", capture);
      child.stderr?.on("data", capture);
    } catch (error) {
      try {
        await stop();
      } catch (cleanupError) {
        error.message += ` Cleanup failed: ${cleanupError.message}`;
      }
      throw error;
    }
  };
  return { start, stop, get pid() { return run?.child.pid; }, get diagnostics() { return diagnostics; } };
}

export function testFetch(url, options = {}, timeout = 10000) {
  const headers = new Headers(options.headers);
  headers.set("Connection", "close");
  const deadline = AbortSignal.timeout(timeout);
  return fetch(url, { ...options, headers, signal: options.signal ? AbortSignal.any([options.signal, deadline]) : deadline });
}
