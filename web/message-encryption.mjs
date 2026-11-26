const rsa = { name: "RSA-OAEP", hash: "SHA-256" };
const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });

export function encode(bytes) {
  const data = new Uint8Array(bytes);
  let binary = "";
  for (let offset = 0; offset < data.length; offset += 8192) {
    binary += String.fromCharCode(...data.subarray(offset, offset + 8192));
  }
  return btoa(binary);
}

export function decode(value) {
  return Uint8Array.from(atob(value), character => character.charCodeAt(0));
}

function context(circleId, message) {
  return encoder.encode(JSON.stringify(["hestia:message:v1", circleId, message.id, message.plugin, message.author]));
}

export async function createMessageIdentity() {
  const pair = await crypto.subtle.generateKey({
    ...rsa, modulusLength: 3072, publicExponent: new Uint8Array([1, 0, 1])
  }, true, ["wrapKey", "unwrapKey"]);
  return {
    publicKey: encode(await crypto.subtle.exportKey("spki", pair.publicKey)),
    privateKey: await crypto.subtle.exportKey("jwk", pair.privateKey)
  };
}

export async function importMessageIdentity(privateKey, expectedPublicKey) {
  const { n, e } = privateKey;
  const publicKey = await crypto.subtle.importKey("jwk", { kty: "RSA", n, e }, rsa, true, ["wrapKey"]);
  if (encode(await crypto.subtle.exportKey("spki", publicKey)) !== expectedPublicKey) {
    throw new Error("This encryption key belongs to a different account.");
  }
  return crypto.subtle.importKey("jwk", privateKey, rsa, false, ["unwrapKey"]);
}

export async function wrapKey(key, encoded, label) {
  const publicKey = await crypto.subtle.importKey("spki", decode(encoded), rsa, false, ["wrapKey"]);
  return encode(await crypto.subtle.wrapKey("raw", key, publicKey, { name: "RSA-OAEP", label }));
}

export function unwrapKey(wrapped, key, label, extractable = false) {
  return crypto.subtle.unwrapKey("raw", decode(wrapped), key, { name: "RSA-OAEP", label },
    "AES-GCM", extractable, ["encrypt", "decrypt"]);
}

export async function encryptMessage(circleId, message, recipients) {
  if (!Object.keys(recipients).length || Object.values(recipients).some(key => !key)) {
    throw new Error("Everyone in this circle needs to open Hestia to set up encryption before you can send a message.");
  }
  const key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, true, ["encrypt"]);
  const nonce = crypto.getRandomValues(new Uint8Array(12));
  const aad = context(circleId, message);
  const cipher = await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce, additionalData: aad }, key,
    encoder.encode(message.body));
  const entries = await Promise.all(Object.entries(recipients).map(async ([id, encoded]) => {
    return [id, await wrapKey(key, encoded, aad)];
  }));
  return { version: 1, nonce: encode(nonce), ciphertext: encode(cipher), keys: Object.fromEntries(entries) };
}

export async function decryptMessage(circleId, message, privateKey) {
  const envelope = message.envelope;
  if (envelope?.version !== 1 || !envelope.key) throw new Error("Message is unavailable to this key.");
  const aad = context(circleId, message);
  const key = await unwrapKey(envelope.key, privateKey, aad);
  const clear = await crypto.subtle.decrypt({
    name: "AES-GCM", iv: decode(envelope.nonce), additionalData: aad
  }, key, decode(envelope.ciphertext));
  return decoder.decode(clear);
}

function profileContext(handle) {
  const author = handle.trim().toLowerCase();
  return { id: author, plugin: "profile", author };
}

export function encryptAccountProfile(handle, name, publicKey) {
  return encryptMessage("hestia:account", { ...profileContext(handle), body: name }, { self: publicKey });
}

export function decryptAccountProfile(handle, envelope, privateKey) {
  return decryptMessage("hestia:account", { ...profileContext(handle), envelope }, privateKey);
}
