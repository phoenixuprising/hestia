import { activityFields, circleInfo, dateSlots, textValue } from "./common/domain.mjs";
import { decode, encode, unwrapKey, wrapKey } from "./message-encryption.mjs";

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });
const aes = { name: "AES-GCM", length: 256 };
const aad = (...items) => encoder.encode(JSON.stringify(items));

export function newActivityKey() {
  return crypto.subtle.generateKey(aes, true, ["encrypt", "decrypt"]);
}

export function wrapActivityKey(circleId, epoch, key, recipient) {
  return wrapKey(key, recipient, aad("hestia:activity-key:v1", circleId, Number(epoch)));
}

export function unwrapActivityKey(circleId, epoch, wrapped, key) {
  return unwrapKey(wrapped, key, aad("hestia:activity-key:v1", circleId, Number(epoch)), true);
}

async function seal(key, context, data) {
  const nonce = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt({
    name: aes.name, iv: nonce, additionalData: context
  }, key, encoder.encode(JSON.stringify(data)));
  return { nonce: encode(nonce), ciphertext: encode(ciphertext) };
}

async function open(key, context, packet) {
  const clear = await crypto.subtle.decrypt({
    name: aes.name, iv: decode(packet.nonce), additionalData: context
  }, key, decode(packet.ciphertext));
  return JSON.parse(decoder.decode(clear));
}

export async function encryptCircleSettings(id, epoch, input, key) {
  return { epoch, ...await seal(key, aad("hestia:circle-settings:v1", id, epoch), circleInfo(input)) };
}

export function decryptCircleSettings(id, settings, key) {
  return open(key, aad("hestia:circle-settings:v1", id, settings.epoch), settings).then(circleInfo);
}

export async function encryptMemberProfile(id, epoch, publicKey, name, key) {
  const label = aad("hestia:member-profile:v1", id, epoch, publicKey);
  return { epoch, ...await seal(key, label, textValue(name, 60, "Display name", true)) };
}

export function decryptMemberProfile(id, profile, publicKey, key) {
  const label = aad("hestia:member-profile:v1", id, profile.epoch, publicKey);
  return open(key, label, profile).then(name => textValue(name, 60, "Display name", true));
}

export async function makeInvitation(circleId, keys) {
  const secret = await newActivityKey();
  const epochs = Object.keys(keys).map(Number).sort((a, b) => a - b);
  const rawKeys = await Promise.all(epochs.map(async epoch => encode(await crypto.subtle.exportKey("raw", keys[epoch]))));
  const packet = await seal(secret, aad("hestia:activity-invite:v1", circleId, epochs), rawKeys);
  return { epochs, packet, secret: encode(await crypto.subtle.exportKey("raw", secret)) };
}

export async function acceptInvitation({ circleId, epochs, packet }, secret, publicKey) {
  const inviteKey = await crypto.subtle.importKey("raw", decode(secret), aes, false, ["decrypt"]);
  const rawKeys = await open(inviteKey, aad("hestia:activity-invite:v1", circleId, epochs), packet);
  if (!Array.isArray(rawKeys) || rawKeys.length !== epochs.length) throw new Error("Invalid activity keys.");
  const entries = await Promise.all(epochs.map(async (epoch, i) => {
    const key = await crypto.subtle.importKey("raw", decode(rawKeys[i]), aes, true, ["encrypt", "decrypt"]);
    return [epoch, await wrapActivityKey(circleId, epoch, key, publicKey)];
  }));
  return Object.fromEntries(entries);
}

export async function encryptActivity(circle, plugin, input, key, newId = crypto.randomUUID()) {
  const { id, related } = input;
  const metadataFields = plugin.workflow === "signup" ? ["capacity"] : [];
  const fields = plugin.fields.filter(field => !metadataFields.includes(field.id));
  const privateData = {
    title: textValue(input.title, 110, plugin.singular + " title", true),
    description: textValue(input.description, 4000, "Details"),
    data: activityFields(fields, input.data)
  };
  const data = Object.fromEntries(metadataFields.map(field => [field, input.data[field]]));
  if (plugin.workflow === "slots") {
    const days = dateSlots(privateData.data.date, privateData.data.endDate);
    if (!days.length) throw new Error("Choose a delivery period of 1 to 45 days.");
    const previous = circle.records.find(record => record.id === id)?.slotMap ?? {};
    privateData.slotMap = Object.fromEntries(days.map(day => [day, previous[day] ?? crypto.randomUUID()]));
    data.slots = days.map(day => privateData.slotMap[day]);
  }
  const epoch = circle.activityEpoch;
  const packet = await seal(key, aad("hestia:activity:v1", circle.id, id || newId, plugin.id, epoch), privateData);
  return { id, newId: id ? undefined : newId, related, plugin: plugin.id, data, content: { ...packet, epoch } };
}

export async function decryptActivity(circleId, record, key, plugin) {
  const context = aad("hestia:activity:v1", circleId, record.id, record.plugin, record.content.epoch);
  const { title, description, data, slotMap } = await open(key, context, record.content);
  const name = textValue(title, 110, "Activity title", true);
  const details = textValue(description, 4000, "Activity details");
  if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("Invalid activity fields.");
  if (plugin) {
    const fields = plugin.fields.filter(field => Object.hasOwn(data, field.id) && !Object.hasOwn(record.data, field.id));
    const input = Object.fromEntries(fields.map(field => {
      const value = data[field.id];
      if (typeof value !== "number") return [field.id, value];
      return [field.id, field.type === "money" ? (value / 100).toFixed(2) : String(value)];
    }));
    return { title: name, description: details, data: activityFields(fields, input), slotMap };
  }
  return { title: name, description: details, data, slotMap };
}

export async function encryptDistroContent(circle, id, scope, content, key) {
  const epoch = circle.activityEpoch;
  return { epoch, ...await seal(key, aad("hestia:distro:v1", circle.id, id, scope, epoch), content) };
}

export function decryptDistroContent(circleId, id, scope, packet, key) {
  return open(key, aad("hestia:distro:v1", circleId, id, scope, packet.epoch), packet);
}
