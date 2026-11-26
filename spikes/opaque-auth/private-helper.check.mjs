import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as opaque from '@serenity-kit/opaque';
import { mkdtemp, readFile, writeFile, chmod, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:net';
import { execFile as execFileCallback } from 'node:child_process';
import { promisify } from 'node:util';
import { webcrypto, randomUUID } from 'node:crypto';

const execFile = promisify(execFileCallback);
await opaque.ready;
const password = 'synthetic-password-only';
const identity = 'synthetic-user';
const timeoutMs = 5000;

async function fixture(setupPath, socketPath) {
  const saved = JSON.parse(await readFile(setupPath, 'utf8'));
  const states = new Map();
  const server = createServer((socket) => {
    socket.setTimeout(timeoutMs, () => socket.destroy());
    let input = '';
    socket.on('data', (chunk) => {
      input += chunk;
      if (input.length > 1_000_000) return socket.destroy();
      if (!input.includes('\n')) return;
      try {
        const msg = JSON.parse(input.split('\n')[0]);
        let response;
        if (msg.op === 'register') {
          const { registrationResponse } = opaque.server.createRegistrationResponse({ serverSetup: saved.setup, userIdentifier: identity, registrationRequest: msg.frame });
          response = { frame: registrationResponse };
        } else if (msg.op === 'store') {
          saved.record = msg.record;
          response = { status: 'stored' };
        } else if (msg.op === 'start') {
          if (states.size >= 8) throw Error('too many pending attempts');
          const { loginResponse, serverLoginState } = opaque.server.startLogin({ userIdentifier: identity, registrationRecord: saved.record, serverSetup: saved.setup, startLoginRequest: msg.frame });
          const id = randomUUID(); states.set(id, { phase: 'login', state: serverLoginState });
          response = { attempt: id, frame: loginResponse };
        } else if (msg.op === 'finish') {
          const item = states.get(msg.attempt);
          if (!item || item.phase !== 'login') throw Error('invalid phase');
          states.delete(msg.attempt);
          opaque.server.finishLogin({ serverLoginState: item.state, finishLoginRequest: msg.frame });
          response = { status: 'authenticated' };
        } else throw Error('invalid operation');
        socket.end(JSON.stringify(response) + '\n');
      } catch {
        socket.end(JSON.stringify({ status: 'rejected' }) + '\n');
      }
    });
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(socketPath, resolve);
  });
  await chmod(socketPath, 0o600);
  return { close: () => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())) };
}

async function rubyWire(socketPath, message) {
  const code = `require 'socket'; require 'json'; s=UNIXSocket.new(ARGV[0]); s.write(JSON.generate(JSON.parse(ARGV[1]))+"\\n"); puts s.gets; s.close`;
  const ruby = process.env.RUBY || 'ruby';
  const { stdout } = await execFile(ruby, ['-e', code, socketPath, JSON.stringify(message)], { encoding: 'utf8', timeout: timeoutMs });
  return JSON.parse(stdout);
}

test('Ruby UNIXSocket seam, bounded one-shot login and persisted restart compatibility', { timeout: 20000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'opaque-synthetic-'));
  const setupPath = join(dir, 'synthetic-setup.json');
  const socketPath = join(dir, 'helper.sock');
  const setup = opaque.server.createSetup();
  await writeFile(setupPath, JSON.stringify({ setup }), { mode: 0o600 });
  const clientRegister = opaque.client.startRegistration({ password });
  let helper = await fixture(setupPath, socketPath);
  try {
    const regReply = await rubyWire(socketPath, { op: 'register', frame: clientRegister.registrationRequest });
    const registration = opaque.client.finishRegistration({ ...clientRegister, registrationResponse: regReply.frame, password });
    assert.deepEqual(await rubyWire(socketPath, { op: 'store', record: registration.registrationRecord }), { status: 'stored' });
    await writeFile(setupPath, JSON.stringify({ setup, record: registration.registrationRecord }), { mode: 0o600 });
    const payload = new TextEncoder().encode('synthetic encrypted payload');
    const salt = new Uint8Array(16);
    const iv = webcrypto.getRandomValues(new Uint8Array(12));
    const ciphertextFor = async (exportKey) => {
      const base = await webcrypto.subtle.importKey('raw', new TextEncoder().encode(exportKey), 'HKDF', false, ['deriveKey']);
      return webcrypto.subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt, info: new TextEncoder().encode('hestia/account-key-wrap/v1') }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
    };
    const registrationKey = await ciphertextFor(registration.exportKey);
    const ciphertext = await webcrypto.subtle.encrypt({ name: 'AES-GCM', iv }, registrationKey, payload);
    const attemptLogin = async (pw) => {
      const start = opaque.client.startLogin({ password: pw });
      const reply = await rubyWire(socketPath, { op: 'start', frame: start.startLoginRequest });
      const finish = opaque.client.finishLogin({ ...start, loginResponse: reply.frame, password: pw });
      return { reply, finish };
    };
    const first = await attemptLogin(password);
    assert.ok(first.finish);
    const authenticated = await rubyWire(socketPath, { op: 'finish', attempt: first.reply.attempt, frame: first.finish.finishLoginRequest });
    assert.deepEqual(authenticated, { status: 'authenticated' });
    const freshKey = await ciphertextFor(first.finish.exportKey);
    assert.deepEqual(new TextDecoder().decode(await webcrypto.subtle.decrypt({ name: 'AES-GCM', iv }, freshKey, ciphertext)), 'synthetic encrypted payload');
    assert.deepEqual(await rubyWire(socketPath, { op: 'finish', attempt: 'unknown-attempt', frame: first.finish.finishLoginRequest }), { status: 'rejected' });
    assert.deepEqual(await rubyWire(socketPath, { op: 'finish', attempt: first.reply.attempt, frame: first.finish.finishLoginRequest }), { status: 'rejected' });
    const wrong = await attemptLogin('wrong-password');
    assert.equal(wrong.finish, undefined);
    assert.deepEqual(await rubyWire(socketPath, { op: 'finish', attempt: wrong.reply.attempt, frame: 'invalid' }), { status: 'rejected' });
    await helper.close();
    helper = await fixture(setupPath, socketPath);
    const fresh = await attemptLogin(password);
    assert.ok(fresh.finish);
    assert.deepEqual(await rubyWire(socketPath, { op: 'finish', attempt: fresh.reply.attempt, frame: fresh.finish.finishLoginRequest }), { status: 'authenticated' });
    await helper.close();
    await writeFile(setupPath, JSON.stringify({ setup: opaque.server.createSetup(), record: registration.registrationRecord }), { mode: 0o600 });
    helper = await fixture(setupPath, socketPath);
    const mismatch = await attemptLogin(password);
    assert.equal(mismatch.finish, undefined);
  } finally {
    await helper.close();
    await rm(dir, { recursive: true, force: true });
  }
});
