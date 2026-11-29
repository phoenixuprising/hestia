import { newWorkspace } from "./domain.mjs";
import { addDays, todayIn } from "./display.mjs";
import sample from "./sample-data.json" with { type: "json" };

export function sampleCircle(plugins, organizer, timeZone = "America/Denver") {
  const now = Date.now();
  const today = todayIn(timeZone, now);
  const date = offset => addDays(today, offset);
  const { workspace, members } = structuredClone(sample);
  for (const item of workspace.records) {
    item.createdAt = new Date(now).toISOString();
    for (const key of ["date", "endDate"]) {
      if (key in item.data) item.data[key] = date(item.data[key]);
    }
  }
  for (const loan of Object.values(workspace.loans ?? {})) {
    loan.id = crypto.randomUUID();
    loan.checkedOutAt = new Date(now + loan.checkedOutAt).toISOString();
  }
  for (const item of workspace.commitments) {
    if (Number.isInteger(item.slot)) item.slot = date(item.slot);
  }
  for (const item of workspace.messages) item.createdAt = new Date(now + item.createdAt).toISOString();
  const defaults = newWorkspace(plugins);
  const enabled = [...new Set([...defaults.enabled, ...workspace.records.map(record => record.plugin)])];
  return { workspace: { ...defaults, ...workspace, enabled }, members: [organizer, ...members] };
}
