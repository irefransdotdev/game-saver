// One simple line style, drawn on a 24 x 24 grid. Icons repeat what the label says, so screen readers skip them.
// The tray menu uses the same set: npx electron scripts/make-icon.ts
export type IconName = keyof typeof ICONS;
export const ICONS = {
  games: 'M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z',
  installed: 'M3 4h18v12H3zM8 20h8M12 16v4',
  uninstalled: 'M3 4h18v5H3zM5 9v11h14V9M10 13h4',
  ok: 'M12 3a9 9 0 1 0 0 18a9 9 0 0 0 0-18zM8 12l3 3l5-6',
  needs: 'M12 3a9 9 0 1 0 0 18a9 9 0 0 0 0-18zM12 7.5v5.5M12 16.4v.1',
  none: 'M10.5 4a6.5 6.5 0 1 0 0 13a6.5 6.5 0 0 0 0-13zM15.5 15.5L21 21',
  settings: 'M3 7h9M18 7h3M3 17h3M12 17h9M15 4a3 3 0 1 0 0 6a3 3 0 0 0 0-6zM9 14a3 3 0 1 0 0 6a3 3 0 0 0 0-6z',
  import: 'M12 3v12M7 10l5 5l5-5M4 20h16',
  share: 'M12 15V3M7 8l5-5l5 5M4 20h16',
  rescan: 'M20 11A8 8 0 0 0 6 6.3L4 8.5M4 4v4.5h4.5M4 13a8 8 0 0 0 14 4.7l2-2.2M20 20v-4.5h-4.5',
  save: 'M4 4h12l4 4v12H4zM8 4v5h7V4M8 20v-6h8v6',
  restore: 'M4 5v5h5M4.6 10A8 8 0 1 1 4 13.5M12 8v4.5l3 2',
  folder: 'M3 5h6l2 3h10v11H3z',
  addFolder: 'M3 5h6l2 3h10v11H3zM12 10.8v5.4M9.3 13.5h5.4',
  pin: 'M9 3h6l-1 7l4 4H6l4-4zM12 14v7',
  back: 'M20 12H5M11 6l-6 6l6 6',
  open: 'M4 4h16v16H4zM4 9h16',
  pause: 'M8 5v14M16 5v14',
  play: 'M7 4.5l12 7.5l-12 7.5z',
  working: 'M12 3a9 9 0 1 0 9 9',
  quit: 'M12 3v9M7 6.2a8 8 0 1 0 10 0',
};
