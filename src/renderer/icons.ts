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
  rescan: 'M4 11A8 8 0 0 1 18 6.3L20 8.5M20 4v4.5h-4.5M20 13a8 8 0 0 1-14 4.7l-2-2.2M4 20v-4.5h4.5',
  save: 'M4 4h12l4 4v12H4zM8 4v5h7V4M8 20v-6h8v6',
  restore: 'M4 5v5h5M4.6 10A8 8 0 1 1 4 13.5M12 8v4.5l3 2',
  folder: 'M3 5h6l2 3h10v11H3z',
  addFolder: 'M3 5h6l2 3h10v11H3zM12 10.8v5.4M9.3 13.5h5.4',
  pin: 'M9 3h6l-1 7l4 4H6l4-4zM12 14v7',
  back: 'M20 12H5M11 6l-6 6l6 6',
  open: 'M4 4h16v16H4zM4 9h16',
  pause: 'M8 5v14M16 5v14',
  play: 'M7 4.5l12 7.5l-12 7.5z',
  trash: 'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v5M14 11v5',
  working: 'M12 3a9 9 0 1 0 9 9',
  // GitHub's logo. Unlike the others it is a filled shape.
  github: 'M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61C4.422 18.07 3.633 17.7 3.633 17.7c-1.087-.744.084-.729.084-.729 1.205.084 1.838 1.236 1.838 1.236 1.07 1.835 2.809 1.305 3.495.998.108-.776.417-1.305.76-1.605-2.665-.3-5.466-1.332-5.466-5.93 0-1.31.465-2.38 1.235-3.22-.135-.303-.54-1.523.105-3.176 0 0 1.005-.322 3.3 1.23.96-.267 1.98-.399 3-.405 1.02.006 2.04.138 3 .405 2.28-1.552 3.285-1.23 3.285-1.23.645 1.653.24 2.873.12 3.176.765.84 1.23 1.91 1.23 3.22 0 4.61-2.805 5.625-5.475 5.92.42.36.81 1.096.81 2.22 0 1.606-.015 2.896-.015 3.286 0 .315.21.69.825.57C20.565 22.092 24 17.592 24 12.297c0-6.627-5.373-12-12-12',
  quit: 'M12 3v9M7 6.2a8 8 0 1 0 10 0',
};
