import { demo } from "./config.mjs";

const path = (...parts) => "/" + parts.map(encodeURIComponent).join("/");

export function pageHref({ page, circleId, id, entryId, target, calendar }) {
  if (demo) return "#" + path(page, ...(id ? [id] : []));
  switch (page) {
    case "user-settings": return "/user-settings";
    case "public": return "/public";
    case "public-calendar": return "/public/calendar";
    case "public-listing": return path("public", "listings", id);
  }
  if (!circleId) return "/";
  const circle = ["circles", circleId];
  switch (page) {
    case "overview": return path(...circle);
    case "activity": return path(...circle, "activities", id);
    case "utility": return path(...circle, "utilities", id);
    case "distros":
    case "public-distro": {
      const prefix = page === "distros" ? [...circle, "distros"] : ["public", "distros", circleId];
      if (!entryId) return path(...prefix);
      if (calendar) return path(...prefix, entryId, "calendar", ...(target ? [target] : []));
      return path(...prefix, entryId, ...(target ? ["meals", target] : []));
    }
    default: return path(...circle, page);
  }
}

export function workspaceHref(circleId, page, id) {
  return pageHref({ page, circleId, id });
}
