import { addDays, newWorkspace, todayIn } from "./domain.mjs";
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
  for (const item of workspace.commitments) {
    if (Number.isInteger(item.slot)) item.slot = date(item.slot);
  }
  for (const item of workspace.messages) item.createdAt = new Date(now + item.createdAt).toISOString();
  return { workspace: { ...newWorkspace(plugins), ...workspace }, members: [organizer, ...members] };
}
