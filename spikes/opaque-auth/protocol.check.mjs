import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as opaque from '@serenity-kit/opaque';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';

await opaque.ready;

const packageMetadata = JSON.parse(await readFile(new URL('./node_modules/@serenity-kit/opaque/package.json', import.meta.url), 'utf8'));

test('OPAQUE registration/login wire transcript and rejection cases', () => {
  const serverSetup = opaque.server.createSetup();
  const identity = 'synthetic-user-001';
  const password = 'synthetic-only-password-42';
  const register = opaque.client.startRegistration({ password });
  const { registrationResponse } = opaque.server.createRegistrationResponse({ serverSetup, userIdentifier: identity, registrationRequest: register.registrationRequest });
  const registration = opaque.client.finishRegistration({ ...register, registrationResponse, password });
  const { registrationRecord } = registration;
  assert.equal(typeof registrationRecord, 'string');
  const start = opaque.client.startLogin({ password });
  const { loginResponse, serverLoginState } = opaque.server.startLogin({ userIdentifier: identity, registrationRecord, serverSetup, startLoginRequest: start.startLoginRequest });
  const result = opaque.client.finishLogin({ ...start, loginResponse, password });
  assert.ok(result);
  assert.equal(result.exportKey, registration.exportKey);
  const finish = opaque.server.finishLogin({ serverLoginState, finishLoginRequest: result.finishLoginRequest });
  assert.ok(finish);

  const wrong = opaque.client.startLogin({ password: 'wrong-synthetic-password' });
  const challenge = opaque.server.startLogin({ userIdentifier: identity, registrationRecord, serverSetup, startLoginRequest: wrong.startLoginRequest });
  assert.equal(opaque.client.finishLogin({ ...wrong, loginResponse: challenge.loginResponse, password: 'wrong-synthetic-password' }), undefined);
  assert.ok(opaque.server.finishLogin({ serverLoginState, finishLoginRequest: result.finishLoginRequest }));

  const freshBrowser = opaque.client.startLogin({ password });
  const freshChallenge = opaque.server.startLogin({ userIdentifier: identity, registrationRecord, serverSetup, startLoginRequest: freshBrowser.startLoginRequest });
  const freshResult = opaque.client.finishLogin({ ...freshBrowser, loginResponse: freshChallenge.loginResponse, password });
  assert.ok(freshResult);
  assert.equal(freshResult.exportKey, registration.exportKey);

  const wrongSetupChallenge = opaque.server.startLogin({ userIdentifier: identity, registrationRecord, serverSetup: opaque.server.createSetup(), startLoginRequest: start.startLoginRequest });
  assert.equal(opaque.client.finishLogin({ ...start, loginResponse: wrongSetupChallenge.loginResponse, password }), undefined);
});

test('package version and synthetic domain-separated key derivation', async () => {
  assert.equal(packageMetadata.version, '1.1.0');
  assert.equal(typeof opaque.client, 'object');
  assert.equal(opaque.ready instanceof Promise, true);
  assert.equal(typeof opaque.server, 'object');
  const salt = new TextEncoder().encode('hestia opaque spike synthetic salt');
  const material = new TextEncoder().encode('synthetic browser export key');
  const base = await crypto.subtle.importKey('raw', material, 'HKDF', false, ['deriveKey']);
  const key = await crypto.subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt, info: new TextEncoder().encode('hestia/account-key-wrap/v1') }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const plaintext = new TextEncoder().encode('synthetic account key payload');
  const encrypted = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, plaintext);
  assert.equal(new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, encrypted)), 'synthetic account key payload');
  assert.notEqual(createHash('sha256').update('hestia/account-key-wrap/v1').digest('hex'), createHash('sha256').update('hestia/session/v1').digest('hex'));
});
