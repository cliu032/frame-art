# Frame Art

Frame Art is an app for a Samsung Frame TV. You pick artworks with the TV remote, and the app
adds them to the TV's Art Mode, in **My Photos**. It only adds, and only after you confirm on the
TV.

It was made for a 2025 Frame TV (Tizen 10, art service version 6). It may work on other Frame
TVs, but it has not been tried on them.

## What it does

- **Home** shows the collections, a status line (whether the TV link works, how many pictures are
  in My Photos, and the free space when the TV says it) and **Check connection**. The first time,
  the TV may ask whether to allow Frame Art: choose Allow. Home says so when connecting takes more
  than a few seconds.
- **A collection** shows small previews in a grid. Enter ticks or unticks a picture. Pictures
  that are already on the TV are greyed out and cannot be ticked. At most 20 can be ticked at
  once. Press Down from the last row to reach the **Add** button.
- **Confirm** lists exactly which pictures will be added, how many, and about how many MB.
  Enter adds them. Back cancels. This is the only place a press adds anything.
- **Progress** has one row per picture, ending with a tick or a plain reason. For each picture
  the app downloads it, fits it to the 3840 by 2160 screen (as it is, with a plain border, or
  cropped), asks the TV for a transfer slot, sends it, waits for the TV to confirm, and writes it
  down in its record. Back stops the batch after the current picture (the one being sent
  finishes; the rest are not started).
- **Check connection** checks each part, one row at a time, and only reads. It does not contact
  the Frame Crop website: that is read only when you open its collection.

The keys are the four arrows, Enter and Back. Back goes one level up; on Home it leaves the app.
While pictures are being added, Back stops after the current picture instead.

## What it never does

- It never deletes or changes art that is already on the TV.
- It never changes TV settings (brightness, colour, mattes, slideshow and so on).
- It never selects or shows a picture on the TV.
- It never presses remote keys for you.
- It never sends a picture you did not see listed on the Confirm screen of the batch you
  confirmed with Enter.
- It never tries again by itself. If the TV's answer about a picture is unclear, the batch stops
  and says to check My Photos by hand. If a picture cannot have reached the TV (for example the
  TV did not answer the request), its row says "Not added" with the reason, the batch stops, and
  the app does not note it as possibly on the TV.

These rules are written into the code, not only here:

- the only request that changes anything on the TV is the upload request, sent once per picture;
- a batch can only be confirmed by Enter on the Confirm screen, and only for the pictures it
  lists;
- a test reads the whole repository and fails if any of the names of the TV's other
  art-changing or settings requests appears anywhere.

## The three pieces

1. **GitHub** holds the code and the picture lists (`lists/`).
2. **The Mac** builds the app, signs it with your certificate and installs it on the TV, with one
   command.
3. **The TV app** does the rest by itself: it reads the lists from GitHub, shows the previews,
   and adds the pictures you confirm. When GitHub cannot be read, it uses the copy of the lists
   built into it, and says so.

## What you need

- A Samsung Frame TV with **Developer Mode** turned on, and its Host PC address set to your Mac.
- Samsung's TV tools on the Mac (`sdb` and `tz`).
- A Samsung **certificate profile** made for that TV.
- A Mac on the same home network as the TV, with Node 22 or newer. Nothing else is installed:
  the app and the scripts use no outside packages.

## Install and update

The steps are in [mac/README.md](mac/README.md). In short:

```sh
cp mac/local-settings.example.json mac/local-settings.json   # then fill in your own values
sh mac/install.sh --dry-run    # shows every command, runs none
sh mac/install.sh              # tests, builds, signs and installs
```

To update, pull the new code and run `sh mac/install.sh` again. The pictures in My Photos stay,
and so does the app's record of what it sent (a file in the TV's documents folder). To remove
the app, run `sh mac/uninstall.sh`.

Your settings file, certificates, signed packages and anything else private stay on the Mac:
`.gitignore` keeps them out of the repository, and a test fails if something private shows up.

## Adding a museum collection

Museum collections are list files in [lists/](lists/README.md). The tool
`tools/cleveland-list.js` makes one from the Cleveland Museum of Art Open Access collection. It
keeps only works the museum marks CC0 (free to use for any purpose) that have a good-sized
picture:

```sh
node tools/cleveland-list.js --artist 'Example Painter' --id cleveland-example-painter --title 'Example Painter'
```

It writes `lists/<id>.json`, adds the collection to `lists/index.json` and updates the copy built
into the app. Push the change to GitHub and the TV picks it up the next time the app starts
(GitHub may take a few minutes); run `sh mac/install.sh` too if you want the built-in copy to have
it. The formats are explained in [lists/README.md](lists/README.md).

## The Frame Crop collection

A Frame Crop collection is one line in `lists/index.json` that names an artist page on the Frame
Crop website. Nothing else from that website is stored anywhere: each time the collection is
opened, the app reads the public artist page and finds the pictures on it.

Its limits:

- The website has no published interface. If it changes its pages, that collection stops
  working (with a plain message); the museum collections still work.
- The app asks for one page or picture at a time, with at least a second between them, so the
  previews fill in slowly (a screen of 18 takes about 20 seconds). You can move around the grid
  while they come.
- The website says the art it shows is public domain. It has no terms of use and states no
  licence for its own crops. Whether to use them is your choice.
- Check connection does not contact the Frame Crop website.

## Honest limits

- The app talks to the TV's art service over a channel that Samsung does not document. A TV
  software update can break it. If that happens, Check connection shows which step fails.
- The TV cannot install the app from GitHub by itself. Every install and update goes through the
  Mac.
- The certificate profile has an end date. After it, a new profile is needed to install again.
- The pictures are re-saved as JPEGs to fit the screen (unless they are already exactly 3840 by
  2160), and very small pictures are refused rather than blown up.
- The app's record knows only what was sent from it (and, if you set it up, what was sent from
  the Mac before). Pictures added in other ways may show as not on the TV until they are sent
  again, and the TV then has two copies.
- Leaving the app with the remote's Home or Exit key while pictures are being added stops it at
  once. The picture being sent may or may not arrive, and the app does not record it. Check My
  Photos by hand.

## Tests

```sh
node --test test/*.test.js
```

The tests use Node's built-in test runner and only the address 127.0.0.1. They use a fake TV, a
fake web server and made-up pictures; nothing reaches the real TV or the internet.

## Licence

No licence chosen yet.
