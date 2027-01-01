# Game Saver

A Windows desktop app that finds your Steam games' saves, backs them up to a local drive, and restores them. A local version of Steam Cloud.

![Backing up every game, an automatic backup after closing one, and restoring a save](docs/demo.gif)

## Download

Get `Game-Saver-Setup-<version>.exe` from the [latest release](https://github.com/irefransdotdev/game-saver/releases/latest) and run it. You need 64-bit Windows 10 or 11 and Steam; nothing else has to be installed.

Windows may say "Windows protected your PC", because the installer is not signed with a paid certificate. If you downloaded it from this page, choose **More info**, then **Run anyway**.

To update, quit Game Saver from its tray icon, then run the newer installer. Uninstalling keeps your backups and settings.

## Use it

Open **Game Saver** from the desktop shortcut. Closing the window leaves it in the tray, where it backs up each game after you close it. Quit from the tray icon's menu.

The dot on the tray icon shows what it is doing: green is watching, orange is working, grey is paused, red means a backup failed. Hover over it for details.

**Before you uninstall a game**, check that it says "Backed up". Some games keep saves in their install folder, which Steam deletes.
**To go back to a game**, reinstall it, then choose Restore. If Steam asks which save to keep, choose the local one.

## Move a save to another Steam account, or share it

- **Another account on this PC:** choose Restore, then pick the account under "Restore for". It must have signed in to Steam here at least once.
- **Someone else:** open the game, choose Share next to a backup, and send them the `.gamesave` file. They choose Import save, then Restore.

Game Saver changes the account ID in folder and file names. It does not change what is inside a save, so games that lock saves to their original account will refuse them. Imported files can only be restored to places the game is known to keep saves.

## Where things are

- Backups: `E:\GameSaves` unless you change it in Settings (on a PC without an E: drive, the drive with the most free space). Inside: `<game> [<app id>]\<date>\files`. Ordinary files you can copy by hand.
- Settings and the save database: `%APPDATA%\Game Saver`

Save locations come from Steam's own cloud rules, Steam's cloud folders, the [Ludusavi manifest](https://github.com/mtkennerly/ludusavi-manifest) (data from PCGamingWiki), and folders you add. The app goes online only to download that manifest, and to fetch a game's image from Steam's public servers when Steam has not cached it. Those image requests contain the game's app ID. Images are kept in `%APPDATA%\Game Saver\art`.

## Develop

Written in TypeScript. Needs Node.js 22.18 or newer. Run `npm install` once, then `npx install-electron`.

| Command | What it does |
|---|---|
| `npm start` | Compiles and opens the app |
| `npm run lint` | Checks types and code style |
| `npm test` | Runs the tests, which use temporary folders |
| `npm run build` | Runs both checks, then makes the installer in `dist`. Stops if a check fails |

```
src/
  main/        the app itself: window, tray, startup, requests from the window
    engine/    finding, backing up, restoring and sharing saves
    steam/     Steam's libraries, accounts, cloud rules and pictures
    data/      the save database and the cache
    system/    Windows folders, drives and the registry
  preload/     the only bridge between the app and the window
  renderer/    the window: pages, dialogs and components
  shared/      types both sides agree on
resources/     icons
scripts/       compile, icons, desktop shortcut
tests/
```

`engine`, `steam`, `data` and `system` have no Electron code, so they can be tested with Node alone. `node scripts/probe.ts <cache file>` lists what would be found on this PC without changing anything.

To release a new version, change `version` in `package.json`, run `npm run build`, and attach the installer to a GitHub Release.
