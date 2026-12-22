# Installing Frame Art from a Mac

The Mac builds the app, signs it and puts it on the TV with one command. After that the TV app
works by itself; the Mac is needed again only to update or remove it.

## What you need

- A Samsung Frame TV in Developer Mode, with its Host PC address set to this Mac.
- The Mac and the TV on the same home network.
- Samsung's TV tools on the Mac: `sdb` and `tizen-core/tz` in one folder.
- A Samsung certificate profile made for this TV (made once with Samsung's tools).
- Node 22 or newer. Nothing else is installed: the scripts use only Node's built-in parts,
  the shell and the Mac's own `zip`.

## 1. Make your settings file

```
cp mac/local-settings.example.json mac/local-settings.json
```

Then open `mac/local-settings.json` and fill in your own values:

| Setting | What it is |
|---|---|
| `tvAddress` | The TV's address on your home network. |
| `tvDevPort` | The TV's developer port, normally 26101. |
| `toolsDir` | The folder that holds `sdb` and `tizen-core/tz`. (Or give `tzPath` and `sdbPath` one by one.) |
| `certificateProfile` | The name of the certificate profile made for this TV. |
| `buildDir` | Where builds go. It must be outside this repository. |
| `seed` | Optional. Only needed if you sent pictures to the TV from the Mac before (see below). |

`mac/local-settings.json` is git-ignored: it never goes to GitHub. A path may start with `~/`.
The settings check refuses the template's example values (the `192.0.2.x` address, the example
profile name and any `~/path/to/` path), so a copied but unedited file never passes.

## 2. Install

```
sh mac/install.sh
```

It prints each step and stops at the first problem:

1. Checks the settings.
2. Runs all tests (`node --test test/*.test.js`).
3. Makes the seed, when the settings have one.
4. Copies `app/` into a new folder under `buildDir`, adds the seed there, checks the copy and
   zips it.
5. Signs it: `tz pack -t wgt -s <profile> -b <unsigned.wgt> -o <signed.wgt>`. The signed file
   is named after the name part of the application id in `app/config.xml`: `FrameArt01.FrameArt`
   gives `FrameArt.wgt`. The TV lists an installed app as its package id, a dot and the signed
   file's name without `.wgt`, so this way it lists Frame Art by its application id. When
   `config.xml` has no usable application id, the install stops before the tests and the build.
6. Makes sure the developer connection is up: `sdb devices`, then `sdb -s <tv> shell 0 applist`
   (it only lists the installed apps) to check that the TV really answers, and when the TV is
   not listed or does not answer, `sdb kill-server`, `sdb start-server`, `sdb connect <tv>:26101`.
   After a TV restart, sdb can still list the TV although the connection has gone stale (the next
   command then says "error: target not found"); the check catches that and the script starts the
   connection again by itself. `sh mac/uninstall.sh` does the same.
7. Installs it: `tz install -e <tv>:26101 -p <signed.wgt>`.

Options:

- `--dry-run` prints every command and runs none of them. Use it first to see what will happen.
  It also notes when Samsung's tools are not where the settings say.

Samsung's tools run from the new build folder under `buildDir`, never from the repository folder,
so nothing they write next to themselves can end up in the repository.
- `--run` also starts the app on the TV when it is installed.
- `--no-tests` skips the test run.
- `--settings FILE` uses another settings file.

## Updating

When the update also changes `lists/index.json`, push it to GitHub first, then run the script: the
app on the TV reads the index from GitHub at every start, and an older version leaves out a kind of
collection it does not know (its Home screen says one collection was left out until you reinstall).

Run `sh mac/install.sh` again. The TV removes the old copy first and then installs the new one.
This erases the app's browser storage, but **not** the record of sent pictures: that record is a
file in the TV's documents folder, which survives updates. The pictures in My Photos are never
touched.

Before you run it, leave Frame Art on the TV if it is open (Back on its Home screen), and never run
it while the app is adding pictures; the script prints this reminder and does not wait. If the TV's
art service stops answering afterwards, switch the TV to Art Mode for a moment (a short press of the
power button), or restart the TV.

## Removing the app

```
sh mac/uninstall.sh --dry-run
sh mac/uninstall.sh
```

It reads the TV's app list (`sdb -s <tv> shell 0 vd_applist`) and removes every app id in it
whose package part (the text before the first dot) is this app's package id from
`app/config.xml` (`FrameArt01`), one at a time, printing each id first
(`sdb -s <tv> shell 0 vd_appuninstall <listed id>`). Then it reads the list again to check that
none is left. It stops at the first failure and says what to do next.

- An app of any other package is never touched, even one with a similar name, such as
  `FrameArt02.FrameArt` or `XFrameArt01.FrameArt`.
- It removes every id of the package, not only the application id, because the TV lists an app
  by its package id and the signed file's name. Builds signed before the signed file was named
  after the application id were signed as `frame-art.wgt` and are listed as
  `FrameArt01.frame-art`; newer ones are listed as `FrameArt01.FrameArt`.
- When the TV lists none, it says so and removes nothing.
- `--dry-run` prints the commands and runs none of them. It does not read the TV's app list
  either, so it prints `<listed id>` where a real run puts each id it finds.

The pictures in My Photos stay. The record file is in the TV's shared documents folder and
should stay too (this has not been tried yet).

Before you run it, leave Frame Art on the TV if it is open (Back on its Home screen), and never run
it while the app is adding pictures; the script prints this reminder and does not wait. If the TV's
art service stops answering afterwards, switch the TV to Art Mode for a moment (a short press of the
power button), or restart the TV.

## Pictures sent before the app (the seed)

If pictures were already sent to the TV from the Mac with an upload record, the app can know
about them from its first start, so they show as already on the TV and cannot be ticked again.

- `seed.uploadStatePath`: the Mac's upload record, a JSON file keyed by the SHA-256 of each
  picture, with its size, the TV's id for it, its file name and its status.
- `seed.manifestPath` (optional): a JSON file whose `files` list maps file names to the
  addresses the pictures came from.
- `seed.sourceBase` (optional): used instead, as the address folder plus the file name.
- `seed.seedFile`: where the seed is written, outside the repository.

You can also run the seed maker by itself:

```
node mac/make-seed.js --state ~/path/to/upload-state.json --manifest ~/path/to/manifest.json --out ~/.frame-art/seed.json
```

The seed goes only into your own build copy. The committed `app/js/seed.js` is always empty.

## What stays private

None of these ever go into the repository: your settings file, the TV's address, the profile
name, certificates, signed or unsigned packages, the seed and the upload record it comes from.
`.gitignore` keeps them out, and `test/mac-privacy.test.js` fails if a home folder path, a
private network address, an e-mail address, a long hex fingerprint or a package file shows up
in the repository.

## Good to know

- The app talks to the TV's art service over a channel Samsung does not document. A TV software
  update can break it. If that happens, the app says so on its Check connection screen.
- The connect and install commands (`sdb connect`, `tz install`) follow the ones used with a
  2025 Frame TV. The signing form (`tz pack ... -b`) and the app list
  (`sdb -s <tv> shell 0 vd_applist`) have been used with this TV too. `tz run` and the remove
  command (`sdb -s <tv> shell 0 vd_appuninstall <listed id>`) have not been tried yet. Run
  `--dry-run` first, and on the first real use check each step's output.
- When a step fails, the script stops, shows the tool's own message and says what to check next.
