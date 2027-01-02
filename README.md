# Game Saver

A Windows desktop app that finds your Steam games' saves, backs them up to a local drive, and restores them. A local version of Steam Cloud.

![Backing up every game, an automatic backup after closing one, restoring a save, and checking a damaged backup again](docs/demo.gif)

## Download

Get `Game-Saver-Setup-<version>.exe` from the [latest release](https://github.com/irefransdotdev/game-saver/releases/latest) and run it. You need 64-bit Windows 10 or 11 and Steam; nothing else has to be installed.

Windows may say "Windows protected your PC", because the installer is not signed with a paid certificate. If you downloaded it from this page, choose **More info**, then **Run anyway**.

Game Saver checks for a newer version when it starts and every 6 hours. When there is one, choose **Update** in the window or the tray menu: it downloads the new version, waits for any running backup, and restarts. Version 1.1.0 and older cannot do this, so to leave those, quit Game Saver from its tray icon and run the newer installer once. Uninstalling keeps your backups and settings.

## Use it

Open **Game Saver** from the desktop shortcut. Closing the window leaves it in the tray, where it backs up each game after you close it. Quit from the tray icon's menu. Games you played while it was not running are backed up the next time it opens, if they already had a backup.

The dot on the tray icon shows what it is doing: green is watching, orange is working, grey is paused, red means a backup failed. Hover over it for details.

**If no saves are found**, play the game until it saves, then close it, with Game Saver open. Its page then suggests folders that changed while you played, or that are named like the game. If you played while Game Saver was closed, click **Scan** on the game's page. You can turn off either way of looking in Settings, under **Finding saves**. **View folders** there lists every folder it looks in and what it reads. Nothing is used until you click **Use this folder**. You can also choose the folder yourself with **Locate game save**.

**After you close a game**, a small card in a corner of the screen shows its backup. You can choose the corner in Settings. It goes away by itself when the backup is done. If the backup failed or your backups can't be reached, it stays until you close it. The first time a game closes without any save, it offers **Locate save**.

**To start a game**, choose **Play** on its page, or rest the mouse on its row in the list and choose Play on its picture. It opens through Steam.

**Before you uninstall a game**, check that it says "Backed up". Some games keep saves in their install folder, which Steam deletes.
**To go back to a game**, reinstall it, then choose Restore. If Steam asks which save to keep, choose the local one.

## Keep your backups safe

- **Saves gone:** if a game closes and its saves are missing, Game Saver warns you and offers to restore your last backup. The page of an installed game that has a backup but no saves offers it too, for example after you reinstall a game.
- **Going back to an older backup:** what you have now is kept. If no backup holds it yet, it is backed up first and tagged Previous. The backup that matches the save you have now is tagged Active.
- **Restoring while you play:** save in the game, go to its main menu, restore, then load your save. If the game has its saves open, nothing is changed. Some games read their saves only when they start, or write them again when they close. Close those first.
- **Damaged backups:** when it starts and on every Rescan, Game Saver looks for backup files that are missing or have the wrong size, and tells you. **Check backups**, in Settings, also reads every file to find changed contents. Damaged backups are marked, with the files that are wrong, and cannot be restored or shared. They cannot be repaired, but if you moved or renamed a file yourself, put it back and choose **Check again** on the game's page. Delete moves a damaged backup to the Trash. If your newest backup is damaged or a backup fails, **Back up again** on the game's page makes a fresh one. With auto backup on, Game Saver also does it by itself the next time it starts. Meanwhile, the newest backup that still works is marked **Last good**.
- **Delete backups**, on a game's page, lets you choose backups you no longer need. They go to the Trash. The latest backup and pinned ones are always kept.
- **Free up space** opens the same list. It appears when one game's backups use more than 5 GB, or when the backup drive has less than 10% free.
- **Backups that can't be reached** are noticed. If the backup drive is unplugged or the backup folder was moved, Game Saver says so and does not start a second set of backups by itself. Once the backups are back, it catches up on the games you played meanwhile. If you moved the folder, choose where it is now.
- **Trash** holds the backups you delete for 30 days. Recover them there, or empty it to get the space back sooner. Backups removed by the "Backups to keep per game" limit do not go to the Trash.

Delete backups in the app, not in their folder, so you can still recover them.

## Move a save to another Steam account, or share it

- **Another account on this PC:** choose Restore, then pick the account under "Restore for". It must have signed in to Steam here at least once.
- **Someone else:** open the game, choose Share next to a backup, and send them the `.gamesave` file. They choose Import save, then Restore.

Game Saver changes the account ID in folder and file names. It does not change what is inside a save, so games that lock saves to their original account will refuse them. Imported files can only be restored to places the game is known to keep saves.

## Where things are

- Backups: `E:\GameSaves` unless you change it in Settings (on a PC without an E: drive, the drive with the most free space). Inside: `<game> [<app id>]\<date>\files`. Ordinary files you can copy by hand. Deleted backups wait in the `Trash` folder there.
- Settings and the save database: `%APPDATA%\Game Saver`

Save locations come from Steam's own cloud rules, Steam's cloud folders, the [Ludusavi manifest](https://github.com/mtkennerly/ludusavi-manifest) (data from PCGamingWiki), and folders you add. The app goes online only to download that manifest, to look for and download new versions on GitHub, and to fetch a game's image from Steam's public servers when Steam has not cached it. Those image requests contain the game's app ID. Images are kept in `%APPDATA%\Game Saver\art`.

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

To release a new version, change `version` in `package.json`, run `npm run build`, then publish a GitHub Release tagged `v<version>` with these three files from `dist`:

- `Game-Saver-Setup-<version>.exe`
- `Game-Saver-Setup-<version>.exe.blockmap`, which lets the app download only what changed
- `latest.yml`, which tells installed copies about the new version. Without it they cannot update

## License

[MIT](LICENSE). Free to use, change and share.
