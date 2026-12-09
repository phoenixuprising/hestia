const paths = {
  sprout: '<path d="M12 22V12m0 4C5 16 2 12 2 6c6 0 10 3 10 10m0-3c0-6 4-9 10-9 0 6-4 9-10 9"/>',
  home: '<path d="m3 10 9-7 9 7v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><path d="M9 21v-7h6v7"/>',
  board: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 9h18M9 9v11"/>',
  calendar: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M16 3v4M8 3v4M3 10h18m-12 5h.01m4 0h.01m4 0h.01"/>',
  meal: '<path d="M4 3v6a3 3 0 0 0 6 0V3M7 3v19m12 0V3c-4 2-5 6-5 11h5"/>',
  pot: '<path d="M4 10h16v7a3 3 0 0 1-3 3H7a3 3 0 0 1-3-3zm-2 3h2m16 0h2M7 6h10m-7-2h4"/>',
  notebook: '<rect x="5" y="3" width="15" height="18" rx="2"/><path d="M8 3v18M3 8h4m-4 4h4m-4 4h4m5-7h4m-4 4h4"/>',
  heart: '<path d="M20.8 5.6a5.2 5.2 0 0 0-7.4 0L12 7l-1.4-1.4a5.2 5.2 0 1 0-7.4 7.4l1.4 1.4L12 22l7.4-7.6 1.4-1.4a5.2 5.2 0 0 0 0-7.4Z"/>',
  car: '<path d="m5 10 1.5-4.5A2 2 0 0 1 8.4 4h7.2a2 2 0 0 1 1.9 1.5L19 10M5 17v2m14-2v2"/><rect x="3" y="10" width="18" height="7" rx="2"/><path d="M7.5 13.5h.01m9 0h.01"/>',
  message: '<path d="M21 11.5a8.5 8.5 0 0 1-8.5 8.5H4l1.7-4a8.5 8.5 0 1 1 15.3-4.5zM8 11.5h.01m4 0h.01m4 0h.01"/>',
  box: '<path d="m3 7 9-4 9 4v10l-9 4-9-4zM3 7l9 4 9-4m-9 4v10m-4.5-16 9 4v4"/>',
  hand: '<path d="M7 11V5a1.5 1.5 0 0 1 3 0v4-6a1.5 1.5 0 0 1 3 0v6-5a1.5 1.5 0 0 1 3 0v6-3a1.5 1.5 0 0 1 3 0v8a7 7 0 0 1-13 4l-3-4a1.5 1.5 0 0 1 2.2-2l1.8 2"/>',
  leaf: '<path d="M20 4C9 3 4 7 4 13a6 6 0 0 0 6 6c6 0 10-6 10-15ZM4 20l10-10"/>',
  grid: '<rect x="3" y="3" width="7" height="7" rx="1.3"/><rect x="14" y="3" width="7" height="7" rx="1.3"/><rect x="3" y="14" width="7" height="7" rx="1.3"/><path d="M17.5 14v7m-3.5-3.5h7"/>',
  users: '<circle cx="9" cy="8" r="3"/><path d="M3 20v-2a4 4 0 0 1 4-4h4a4 4 0 0 1 4 4v2M17 5a3 3 0 0 1 0 6m3 9v-2a4 4 0 0 0-3-4"/>',
  userPlus: '<circle cx="9" cy="7" r="3"/><path d="M3 20v-2a4 4 0 0 1 4-4h4a4 4 0 0 1 4 4v2m4-13v6m-3-3h6"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  lock: '<rect x="5" y="10" width="14" height="11" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3m-4 4v3"/>',
  search: '<circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 4.5 4.5"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  pin: '<path d="M20 10c0 5-8 11-8 11S4 15 4 10a8 8 0 1 1 16 0z"/><circle cx="12" cy="10" r="2.5"/>',
  chevron: '<path d="m6 9 6 6 6-6"/>',
  left: '<path d="m15 6-6 6 6 6"/>',
  right: '<path d="m9 6 6 6-6 6"/>',
  close: '<path d="m6 6 12 12M18 6 6 18"/>',
  check: '<path d="m5 12 5 5L20 7"/>',
  menu: '<path d="M4 6h16M4 12h16M4 18h16"/>',
  edit: '<path d="m14 6 4 4M4 20l5-1L20 8a2.8 2.8 0 0 0-4-4L5 15l-1 5z"/>',
  copy: '<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/>',
  link: '<path d="M10 13a4 4 0 0 0 6 0l3-3a4 4 0 0 0-6-6l-1.5 1.5M14 11a4 4 0 0 0-6 0l-3 3a4 4 0 0 0 6 6l1.5-1.5"/>',
  settings: '<path d="M12 2.75h1.1a1 1 0 0 1 .98.8l.43 2.1 1.6.93 2.05-.69a1 1 0 0 1 1.17.45l1.1 1.9a1 1 0 0 1-.19 1.24l-1.62 1.44v1.86l1.62 1.44a1 1 0 0 1 .19 1.24l-1.1 1.9a1 1 0 0 1-1.17.45l-2.05-.69-1.6.93-.43 2.1a1 1 0 0 1-.98.8h-2.2a1 1 0 0 1-.98-.8l-.43-2.1-1.6-.93-2.05.69a1 1 0 0 1-1.17-.45l-1.1-1.9a1 1 0 0 1 .19-1.24l1.62-1.44v-1.86L3.76 9.48a1 1 0 0 1-.19-1.24l1.1-1.9a1 1 0 0 1 1.17-.45l2.05.69 1.6-.93.43-2.1a1 1 0 0 1 .98-.8H12Z" transform="translate(0 .13)"/><circle cx="12" cy="12" r="3"/>',
  logout: '<path d="M9 4H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h3m5-4 4-4-4-4m4 4H8"/>',
  send: '<path d="m21 3-7 18-4-7-7-4 18-7ZM10 14 21 3"/>',
  trash: '<path d="M4 7h16M9 7V4h6v3m3 0-1 13H7L6 7m4 4v5m4-5v5"/>'
};

export function icon(name, size = 20) {
  return '<svg aria-hidden="true" width="' + size + '" height="' + size + '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">' +
    (Object.hasOwn(paths, name) ? paths[name] : paths.box) + "</svg>";
}
