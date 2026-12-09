import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const origin = process.env.BASIC_LOGIN_ORIGIN;
const url = new URL(origin);
assert.equal(url.protocol, "http:");
assert.equal(url.hostname, "127.0.0.1", "Use only an isolated loopback test instance, never production");
assert.equal(url.pathname, "/");
const setupCode = process.env.BASIC_LOGIN_SETUP_CODE || "synthetic-basic-login-browser-code";
const password = "synthetic browser password only";
const output = path.resolve("tmp/basic-login-browser");
await mkdir(output, { recursive: true });
const profile = await mkdtemp(path.join(output, "chrome-"));
const chrome = spawn(process.env.CHROME_BIN || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", [
  "--headless=new", "--disable-gpu", "--disable-background-networking", "--disable-component-update", "--disable-extensions",
  "--disable-sync", "--no-first-run", "--no-default-browser-check", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "about:blank"
], { stdio: ["ignore", "ignore", "pipe"] });
let socket;
let failure;
try {
  const endpoint = await new Promise((resolve, reject) => {
    let log = "";
    const timer = setTimeout(() => reject(new Error("Chrome startup timed out")), 10000);
    chrome.once("error", error => { clearTimeout(timer); reject(error); });
    chrome.stderr.on("data", chunk => {
      log += chunk;
      const match = log.match(/DevTools listening on (ws:\/\/[^\s]+)/);
      if (match) { clearTimeout(timer); resolve(match[1]); }
    });
  });
  socket = new WebSocket(endpoint);
  await once(socket, "open");
  let id = 0;
  const pending = new Map();
  const errors = [];
  const requests = [];
  socket.addEventListener("message", event => {
    const message = JSON.parse(event.data);
    if (message.id) {
      const entry = pending.get(message.id);
      if (!entry) return;
      pending.delete(message.id);
      clearTimeout(entry.timer);
      message.error ? entry.reject(new Error(JSON.stringify(message.error))) : entry.resolve(message.result);
    } else if (message.method === "Runtime.exceptionThrown") {
      errors.push(message.params.exceptionDetails.exception?.description || message.params.exceptionDetails.text);
    } else if (message.method === "Network.requestWillBeSent") {
      const target = new URL(message.params.request.url);
      if (target.pathname.startsWith("/api/")) requests.push(target.pathname);
    } else if (message.method === "Log.entryAdded" && message.params.entry.level === "error") {
      const entry = message.params.entry;
      if (entry.source === "network" && (entry.url === origin + "/api/login" && /401/.test(entry.text) || entry.url === origin + "/favicon.ico" && /404/.test(entry.text))) return;
      errors.push(entry.text);
    }
  });
  const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
    const next = ++id;
    const timer = setTimeout(() => { pending.delete(next); reject(new Error("CDP timed out: " + method)); }, 15000);
    pending.set(next, { resolve, reject, timer });
    socket.send(JSON.stringify({ id: next, method, params, ...(sessionId ? { sessionId } : {}) }));
  });
  async function browser() {
    const { browserContextId } = await send("Target.createBrowserContext");
    const { targetId } = await send("Target.createTarget", { url: "about:blank", browserContextId });
    const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
    const call = (method, params) => send(method, params, sessionId);
    await call("Page.enable");
    await call("Runtime.enable");
    await call("Network.enable");
    await call("Log.enable");
    await call("Page.addScriptToEvaluateOnNewDocument", { source: "Object.defineProperty(crypto,'subtle',{get(){throw new Error('Basic login unexpectedly used browser content cryptography')}})" });
    const evaluate = async (fn, ...values) => {
      const expression = "(" + fn.toString() + ")(..." + JSON.stringify(values) + ")";
      const result = await call("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
      if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
      return result.result.value;
    };
    const wait = async (predicate, ...values) => {
      const end = Date.now() + 10000;
      while (Date.now() < end) {
        try {
          if (await evaluate(predicate, ...values)) return;
        } catch (error) {
          if (!/Cannot find context|Execution context was destroyed|Cannot find object|Inspected target navigated/.test(error.message)) throw error;
        }
        await delay(25);
      }
      throw new Error("Browser condition timed out: " + predicate.toString());
    };
    const navigate = async route => { await call("Page.navigate", { url: origin + route }); };
    const click = selector => evaluate(selector => document.querySelector(selector).click(), selector);
    const form = async (selector, values) => {
      await wait(selector => !!document.querySelector(selector), selector);
      await evaluate((selector, values) => {
        const form = document.querySelector(selector);
        for (const [key, value] of Object.entries(values)) form.elements.namedItem(key).value = value;
        form.requestSubmit();
      }, selector, values);
    };
    const screenshot = async name => {
      const result = await call("Page.captureScreenshot", { format: "png" });
      await writeFile(path.join(output, name + ".png"), Buffer.from(result.data, "base64"));
    };
    return { call, evaluate, wait, navigate, click, form, screenshot };
  }
  const owner = await browser();
  await owner.navigate("/");
  await owner.wait(() => !!document.querySelector('form[data-mode=setup]'));
  await owner.evaluate(() => localStorage.setItem('hestia-encryption-key-v1:synthetic-account', 'preserve-old-storage'));
  await owner.form("form[data-form=auth]", { code: setupCode, handle: "browserowner", name: "Browser Owner", password,
    circleName: "Synthetic browser circle", timeZone: "UTC" });
  await owner.wait(() => !!document.querySelector('.sidebar') && document.body.textContent.includes('Synthetic browser circle'));
  const workspacePath = await owner.evaluate(() => location.pathname);
  assert.match(workspacePath, /^\/circles\/[a-f0-9-]{36}$/);
  await owner.navigate(workspacePath + "/utilities/events");
  await owner.wait(() => !!document.querySelector('.sidebar'));
  await owner.click('[data-action="new"]');
  await owner.form('form[data-form="activity"]', { title: "Browser activity fixture", description: "<script>window.privateContentExecuted=true</script>", "f-date": "2027-12-01", "f-capacity": "3" });
  await owner.wait(() => !document.querySelector('#modal').open && document.querySelector('h1')?.textContent === 'Browser activity fixture');
  assert.equal(await owner.evaluate(() => document.querySelector('#app').textContent.includes('<script>window.privateContentExecuted=true</script>')),
    true, "Activity description is present as escaped text");
  const activityRoute = await owner.evaluate(() => location.pathname);
  assert.match(activityRoute, /^\/circles\/[a-f0-9-]{36}\/activities\/[a-f0-9-]{36}$/);
  assert.equal(await owner.evaluate(() => window.privateContentExecuted === undefined && !document.querySelector('#app script')),
    true, "Escaped description did not execute as script");
  await owner.screenshot("owner-activity");
  await owner.navigate(workspacePath + "/utilities/messages");
  await owner.wait(() => document.querySelector('.empty strong')?.textContent === 'This utility is unavailable.');
  assert.equal(await owner.evaluate(() => !document.querySelector('[data-form=message]') && !document.querySelector('#chat-log')),
    true, "No chat UI is present");
  await owner.navigate(workspacePath + "/utilities/events");
  await owner.wait(() => !!document.querySelector('.sidebar'));
  await owner.click('[data-action="edit-profile"]');
  await owner.form("form[data-form=profile]", { name: "Browser Owner Updated" });
  await owner.wait(() => !document.querySelector('#modal').open && document.body.textContent.includes('Browser Owner Updated'));
  await owner.click('[data-action="invite"]');
  await owner.form("form[data-form=invite]", { role: "member" });
  await owner.wait(() => !!document.querySelector('#invite-link'));
  const invitation = await owner.evaluate(() => document.querySelector('#invite-link').value);
  assert.match(new URL(invitation).hash, /^#invite=[A-Za-z0-9_-]{43}$/);
  await owner.click('[data-action="close"]');
  const publicStart = requests.length;
  await owner.navigate("/public");
  await owner.wait(() => document.querySelector('h1')?.textContent === 'Public board' && document.body.textContent.includes('No public listings.'));
  assert.ok(requests.slice(publicStart).includes('/api/public-listings'));
  assert.equal(requests.slice(publicStart).some(route => route.startsWith('/api/circles/')), false);
  await owner.click('nav[aria-label="Public pages"] a[href="/"]');
  await owner.wait(() => !!document.querySelector('.sidebar'));
  assert.ok(requests.slice(publicStart).some(route => route.startsWith('/api/circles/')));
  const member = await browser();
  await member.navigate("/" + new URL(invitation).hash);
  await member.wait(() => !!document.querySelector('form[data-mode=register]'));
  await member.form("form[data-form=auth]", { handle: "browsermember", name: "Browser Member", password });
  await member.wait(() => !!document.querySelector('.sidebar'));
  await member.navigate(activityRoute);
  await member.wait(() => document.querySelector('h1')?.textContent === 'Browser activity fixture');
  assert.equal(await member.evaluate(() => !document.querySelector('[data-form=message]') && !document.querySelector('#chat-log')), true);
  const fresh = await browser();
  await fresh.navigate(activityRoute);
  await fresh.wait(() => !!document.querySelector('form[data-mode=login]'));
  assert.equal(await fresh.evaluate(() => localStorage.length), 0);
  await fresh.form("form[data-form=auth]", { handle: "browserowner", password: "wrong fixture password" });
  await fresh.wait(() => !!document.querySelector('.form-error') && !document.querySelector('.form-error').hidden);
  await fresh.form("form[data-form=auth]", { handle: "browserowner", password });
  await fresh.wait(() => !!document.querySelector('.sidebar'));
  await fresh.wait(() => document.querySelector('h1')?.textContent === 'Browser activity fixture');
  await fresh.click('[data-action="edit"]');
  await fresh.form("form[data-form=activity]", { title: "Edited from fresh browser" });
  await fresh.wait(() => !document.querySelector('#modal').open && document.querySelector('h1')?.textContent === 'Edited from fresh browser');
  await fresh.navigate(activityRoute);
  await fresh.wait(() => document.querySelector('h1')?.textContent === 'Edited from fresh browser');
  assert.equal(await fresh.evaluate(() => !document.querySelector('[data-form=message]') && !document.querySelector('#chat-log')), true);
  assert.doesNotMatch(await fresh.evaluate(() => document.querySelector('#app').textContent), /Unlock encryption|Unlock chat|Encryption key|Back up encryption key/);
  await fresh.screenshot("fresh-browser-private-activity");
  await fresh.navigate(workspacePath + "/members");
  await fresh.wait(() => !!document.querySelector('[data-action=remove-member]'));
  await fresh.click('[data-action="remove-member"]');
  await fresh.form("form[data-form=remove]", {});
  await fresh.wait(() => !document.querySelector('#modal').open && !document.querySelector('[data-action=remove-member]'));
  await member.navigate("/");
  await member.wait(() => document.querySelector('h1')?.textContent === 'Find your circle');
  assert.equal(await owner.evaluate(() => localStorage.getItem('hestia-encryption-key-v1:synthetic-account')), "preserve-old-storage");
  assert.equal(requests.some(route => /account-encryption-key|invite-keys|activity-key/.test(route)), false);
  assert.deepEqual(errors, [], "Browser exceptions, CSP errors, or unexpected network errors");
  await writeFile(path.join(output, "results.json"), JSON.stringify({ checks: ["setup", "private activity create/edit and rendering", "activity text escaping", "no chat UI", "profile", "single-token invitation", "public startup without private data", "member registration and private activity access", "fresh-profile wrong/correct login and private activity reopening", "member removal", "legacy browser key preserved", "no WebCrypto or crypto API calls"], errors }, null, 2));
  console.log("Basic-login real-browser checks passed; evidence: tmp/basic-login-browser/");
} catch (error) { failure = error; }
finally {
  socket?.close();
  const exited = once(chrome, "exit");
  chrome.kill("SIGTERM");
  let timer;
  const stopped = await Promise.race([exited.then(() => true), new Promise(resolve => { timer = setTimeout(() => resolve(false), 5000); })]);
  clearTimeout(timer);
  if (!stopped) { chrome.kill("SIGKILL"); failure ||= new Error("Chrome shutdown exceeded its deadline"); }
  try {
    await rm(profile, { recursive: true, force: true, maxRetries: 4 });
  } catch (error) {
    failure ||= error;
  }
}
if (failure) throw failure;
