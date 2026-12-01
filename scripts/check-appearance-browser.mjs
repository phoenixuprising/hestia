import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";

function inspectContrast() {
  const rgb = color => color.match(/[\d.]+/g).map(Number);
  const background = element => {
    for (let node = element; node; node = node.parentElement) {
      const value = getComputedStyle(node).backgroundColor;
      const channels = rgb(value);
      if (channels.length === 3 || channels[3] === 1) return value;
    }
    return 'rgb(255, 255, 255)';
  };
  const luminance = color => {
    const channels = rgb(color).slice(0, 3).map(value => {
      const channel = value / 255;
      return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
    });
    return channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722;
  };
  const samples = [];
  const sample = (label, foreground, surface, minimum) => {
    const first = luminance(foreground);
    const second = luminance(surface);
    samples.push({ label, foreground, background: surface, ratio: (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05), minimum });
  };
  for (const element of document.querySelectorAll('h1,h2,h3,p,a,button,label,small,.quiet,.category,.card-status,.day-event,input,textarea,select,#toast')) {
    const style = getComputedStyle(element);
    if (!element.getClientRects().length || style.visibility !== 'visible' || element.closest('.hero')) continue;
    if (!element.textContent.trim() && !element.matches('input,textarea,select')) continue;
    const label = element.tagName.toLowerCase() + (element.className ? '.' + String(element.className).split(' ').join('.') : '');
    const large = parseFloat(style.fontSize) >= 24 || (parseFloat(style.fontSize) >= 18.66 && parseInt(style.fontWeight, 10) >= 700);
    sample(label, style.color, background(element), large ? 3 : 4.5);
    if (element.matches('input,textarea,select')) {
      sample(label + ':boundary', style.borderTopColor, background(element), 3);
      if (element.hasAttribute('placeholder')) sample(label + ':placeholder', getComputedStyle(element, '::placeholder').color, background(element), 4.5);
    }
  }
  const focused = document.activeElement;
  if (focused && getComputedStyle(focused).outlineStyle !== 'none') sample('keyboard-focus', getComputedStyle(focused).outlineColor, background(focused.parentElement), 3);
  return samples;
}

const root = process.cwd();
const output = path.join(root, "tmp", "appearance-browser");
await mkdir(output, { recursive: true });
const profile = await mkdtemp(path.join(output, "chrome-"));
let session = { account: null, circles: [], needsSetup: true };
const apiWrites = [];
const server = createServer(async (request, response) => {
  const url = new URL(request.url, "http://localhost");
  if (url.pathname === "/favicon.ico") { response.writeHead(204).end(); return; }
  if (url.pathname.startsWith("/api/")) {
    if (request.method === "POST") apiWrites.push(url.pathname);
    const login = url.pathname === "/api/login";
    response.writeHead(login ? 401 : 200, { "Content-Type": "application/json" });
    response.end(JSON.stringify(login ? { error: "Synthetic incorrect sign-in." } : session));
    return;
  }
  const demo = url.pathname.startsWith("/demo/");
  const name = demo ? url.pathname.slice(6) : url.pathname.slice(1);
  try {
    const file = path.join(root, demo ? "dist" : "public", name || "index.html");
    const mime = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".webp": "image/webp" }[path.extname(file)] || "application/octet-stream";
    response.writeHead(200, { "Content-Type": mime });
    response.end(await readFile(file));
  } catch { response.writeHead(404).end(); }
});
server.listen(0, "127.0.0.1");
await once(server, "listening");
const origin = `http://127.0.0.1:${server.address().port}`;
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
    chrome.once("error", reject);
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
  const handlers = new Map();
  socket.addEventListener("message", event => {
    const message = JSON.parse(event.data);
    if (message.id) {
      const entry = pending.get(message.id);
      if (!entry) return;
      pending.delete(message.id);
      clearTimeout(entry.timer);
      message.error ? entry.reject(new Error(JSON.stringify(message.error))) : entry.resolve(message.result);
    } else for (const handler of handlers.get(message.method) || []) handler(message.params, message.sessionId);
  });
  const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
    const next = ++id;
    const timer = setTimeout(() => { pending.delete(next); reject(new Error(`CDP timed out: ${method}`)); }, 15000);
    pending.set(next, { resolve, reject, timer });
    socket.send(JSON.stringify({ id: next, method, params, ...(sessionId ? { sessionId } : {}) }));
  });
  const { targetId } = await send("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
  const call = (method, params) => send(method, params, sessionId);
  const errors = [];
  const expectedNetworkErrors = [];
  handlers.set("Runtime.exceptionThrown", [event => errors.push(event.exceptionDetails.exception?.description || event.exceptionDetails.text)]);
  handlers.set("Log.entryAdded", [event => {
    if (event.entry.level !== "error") return;
    if (event.entry.source === "network" && event.entry.url === origin + "/api/login" && /status of 401/.test(event.entry.text)) expectedNetworkErrors.push(event.entry);
    else errors.push(event.entry);
  }]);
  await call("Page.enable");
  await call("Runtime.enable");
  await call("Log.enable");
  const evaluate = async expression => {
    const result = await call("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
    return result.result.value;
  };
  const wait = async (condition, value) => {
    const { result: { objectId } } = await call("Runtime.evaluate", { expression: "globalThis" });
    const result = await call("Runtime.callFunctionOn", {
      objectId,
      functionDeclaration: `function (condition, value) {
        const checks = {
          darkBackground: () => document.body && document.styleSheets.length
            && getComputedStyle(document.body).backgroundColor === "rgb(21, 30, 25)",
          appReady: () => document.querySelector('[data-action="user-settings"]') && !document.querySelector("#app .boot"),
          modalOpen: () => document.querySelector("#modal").open,
          bootGone: () => !document.querySelector("#app .boot"),
          theme: () => document.documentElement.dataset.theme === value,
          initialTheme: () => document.body && document.styleSheets.length && document.documentElement.dataset.theme === value,
          toastVisible: () => !document.querySelector("#toast").hidden,
          loginForm: () => document.querySelector('form[data-mode="login"]'),
          formErrorVisible: () => !document.querySelector(".form-error").hidden,
          findCircle: () => document.querySelector("#app h1")?.textContent === "Find your circle",
          docsDark: () => getComputedStyle(document.body).color === "rgb(230, 238, 229)"
        };
        if (!Object.hasOwn(checks, condition)) throw new Error("Unknown browser condition: " + condition);
        const passes = checks[condition];
        return new Promise((resolve, reject) => {
          const end = Date.now() + 10000;
          const check = () => {
            if (passes()) resolve(true);
            else if (Date.now() > end) reject(new Error("Browser condition timed out: " + condition));
            else setTimeout(check, 25);
          };
          check();
        });
      }`,
      arguments: [{ value: condition }, value === undefined ? {} : { value }],
      returnByValue: true,
      awaitPromise: true
    });
    await call("Runtime.releaseObject", { objectId });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
    return result.result.value;
  };
  const screenshot = async name => {
    const result = await call("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
    await writeFile(path.join(output, name + ".png"), Buffer.from(result.data, "base64"));
  };
  const media = dark => call("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: dark ? "dark" : "light" }] });
  const select = async choice => {
    await evaluate(`document.querySelector('[data-setting="appearance"]').value=${JSON.stringify(choice)};document.querySelector('[data-setting="appearance"]').dispatchEvent(new Event('change',{bubbles:true}))`);
  };
  const theme = () => evaluate("({theme:document.documentElement.dataset.theme, background:getComputedStyle(document.body).backgroundColor,scheme:getComputedStyle(document.documentElement).colorScheme})");
  const results = [];
  const contrast = async label => {
    const samples = await evaluate(`(${inspectContrast.toString()})()`);
    results.push({ label, contrast: samples });
    const failed = samples.filter(sample => sample.ratio + 0.01 < sample.minimum);
    assert.deepEqual(failed, [], label + ': contrast below threshold');
  };
  for (const mode of ["production", "demo"]) {
    await call("Emulation.setDeviceMetricsOverride", { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
    await media(false);
    const { identifier } = await call("Page.addScriptToEvaluateOnNewDocument", { source: "localStorage.setItem('hestia-appearance-v1','dark')" });
    const paused = [];
    handlers.set("Fetch.requestPaused", [event => paused.push(event.requestId)]);
    await call("Fetch.enable", { patterns: [{ urlPattern: "*assets/*.js", resourceType: "Script", requestStage: "Request" }] });
    await call("Page.navigate", { url: origin + (mode === "demo" ? "/demo/" : "/") });
    await wait("darkBackground");
    assert.equal(await evaluate("document.querySelector('#app .boot')?.textContent"), "Opening Hestia…");
    assert.equal((await theme()).theme, "dark");
    await screenshot(`${mode}-dark-before-app`);
    results.push({ mode, initialPaint: await theme(), appStillPaused: true });
    for (const requestId of paused) await call("Fetch.continueRequest", { requestId });
    await call("Fetch.disable");
    await call("Page.removeScriptToEvaluateOnNewDocument", { identifier });
    await wait("appReady");
    await screenshot(`${mode}-dark-desktop`);
    await contrast(mode + '-dark-desktop');
    await evaluate("document.querySelector('[data-action=\"user-settings\"]').click()");
    await wait("modalOpen");
    await select("light");
    assert.equal((await theme()).theme, "light");
    await contrast(mode + '-light-settings');
    await evaluate("document.querySelector('[data-setting=appearance]').disabled=true;document.querySelector('#modal .btn-primary').disabled=true");
    await contrast(mode + '-light-disabled-controls');
    await evaluate("document.querySelector('[data-setting=appearance]').disabled=false;document.querySelector('#modal .btn-primary').disabled=false");
    await call("Page.reload");
    await wait("bootGone");
    assert.equal((await theme()).theme, "light", "UI preference did not survive reload");
    await media(true);
    assert.equal((await theme()).theme, "light", "OS overrode explicit Light");
    await screenshot(`${mode}-light-desktop`);
    await contrast(mode + '-light-desktop');
    await evaluate("document.querySelector('[data-action=\"user-settings\"]').click()");
    await select("system");
    await wait("theme", "dark");
    await media(false);
    await wait("theme", "light");
    await select("dark");
    await call("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
    await screenshot(`${mode}-dark-mobile-settings`);
    await contrast(mode + '-dark-mobile-settings');
    await call("Input.dispatchKeyEvent", { type: "keyDown", key: "Tab", code: "Tab", windowsVirtualKeyCode: 9 });
    await call("Input.dispatchKeyEvent", { type: "keyUp", key: "Tab", code: "Tab", windowsVirtualKeyCode: 9 });
    results.push({ mode, keyboardFocus: await evaluate("({tag:document.activeElement.tagName,outline:getComputedStyle(document.activeElement).outlineStyle})") });
    await evaluate("document.querySelector('#modal [data-action=\"close\"]').click()");
    await screenshot(`${mode}-dark-mobile`);
    if (mode === "demo") {
      await evaluate("document.querySelector('[data-action=new]').click();document.querySelector('[data-action=new-entry][data-id=events]').click()");
      await screenshot('demo-dark-mobile-activity-form');
      await contrast('demo-dark-mobile-activity-form');
      await evaluate("document.querySelector('[name=title]').value='Synthetic appearance check';document.querySelector('[name=f-date]').value='2030-01-05';document.querySelector('[name=f-capacity]').value='2';document.querySelector('form[data-form=activity]').requestSubmit()");
      await wait("toastVisible");
      await screenshot('demo-dark-mobile-status');
      await contrast('demo-dark-mobile-status');
    }
  }
  session = { account: null, circles: [], needsSetup: false };
  for (const scenario of [
    { name: 'light-before-app-opposite-os', seed: "localStorage.setItem('hestia-appearance-v1','light')", dark: true, theme: 'light' },
    { name: 'system-dark-before-app', seed: "localStorage.removeItem('hestia-appearance-v1')", dark: true, theme: 'dark' },
    { name: 'blocked-storage-before-app', seed: "Object.defineProperty(window,'localStorage',{get(){throw new Error('Synthetic blocked storage')}})", dark: false, theme: 'light' }
  ]) {
    await media(scenario.dark);
    const { identifier } = await call('Page.addScriptToEvaluateOnNewDocument', { source: scenario.seed });
    const paused = [];
    handlers.set('Fetch.requestPaused', [event => paused.push(event.requestId)]);
    await call('Fetch.enable', { patterns: [{ urlPattern: '*assets/*.js', resourceType: 'Script', requestStage: 'Request' }] });
    await call('Page.navigate', { url: origin });
    await wait("initialTheme", scenario.theme);
    assert.equal(await evaluate("document.querySelector('#app .boot')?.textContent"), 'Opening Hestia…');
    await screenshot(scenario.name);
    results.push({ scenario: scenario.name, initialPaint: await theme() });
    for (const requestId of paused) await call('Fetch.continueRequest', { requestId });
    await call('Fetch.disable');
    await wait("loginForm");
    if (scenario.name === 'blocked-storage-before-app') {
      await evaluate("document.querySelector('[data-action=\"user-settings\"]').click()");
      await select('dark');
      assert.equal((await theme()).theme, 'dark');
      assert.match(await evaluate("document.querySelector('#appearance-status').textContent"), /storage is unavailable/);
      await screenshot('blocked-storage-session-choice');
      await call('Page.reload');
      await wait("loginForm");
      assert.equal((await theme()).theme, 'light');
    }
    await call('Page.removeScriptToEvaluateOnNewDocument', { identifier });
  }
  await media(true);
  await call("Page.navigate", { url: origin });
  await wait("loginForm");
  await evaluate("document.querySelector('[name=handle]').value='fixture-user';document.querySelector('[name=password]').value='synthetic-fixture';document.querySelector('form[data-form=auth]').requestSubmit()");
  await wait("formErrorVisible");
  await screenshot("signin-dark-mobile-error");
  await contrast('signin-dark-mobile-error');
  assert.deepEqual(apiWrites, ["/api/login"], "Appearance settings caused a server write");
  session = { account: { id: "fixture-account", handle: "fixture-user", name: "Member" }, circles: [], needsSetup: false };
  await call("Page.reload");
  await wait("findCircle");
  await evaluate("document.querySelector('[data-action=\"user-settings\"]').click()");
  assert.equal(await evaluate("document.querySelector('#modal').open"), true, "Signed-in account without circles cannot open User settings");
  await screenshot("account-user-settings");
  await call("Page.navigate", { url: origin + "/docs/index.html" });
  await media(true);
  await wait("docsDark");
  await screenshot("docs-system-dark-mobile");
  await contrast('docs-system-dark-mobile');
  await writeFile(path.join(output, "results.json"), JSON.stringify({ results, apiWrites, errors, expectedNetworkErrors }, null, 2));
  assert.equal(expectedNetworkErrors.length, 1, 'Expected exactly the synthetic rejected-login network log');
  assert.deepEqual(errors, [], "Browser console or CSP errors");
  console.log("Appearance browser checks passed; evidence: tmp/appearance-browser/");
} catch (error) { failure = error; }
finally {
  socket?.close();
  const exited = once(chrome, "exit");
  chrome.kill("SIGTERM");
  let timer;
  const stopped = await Promise.race([exited.then(() => true), new Promise(resolve => { timer = setTimeout(() => resolve(false), 5000); })]);
  clearTimeout(timer);
  if (!stopped) { chrome.kill("SIGKILL"); failure ||= new Error("Chrome shutdown exceeded its deadline"); }
  await new Promise(resolve => server.close(resolve));
  await rm(profile, { recursive: true, force: true });
}
if (failure) throw failure;
