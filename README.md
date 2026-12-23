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
  than a few seconds. The app links to the TV only while it reads or sends, and closes the link
  straight after.
- **A collection** shows previews in a grid, each drawn as it will sit on the TV: on black, with the
  bars of a plain border, or cut to the part a crop keeps. Under each picture are its title and, when
  the list gives them, its date and artist. The line under the grid shows the picture you are on in
  full: title, artist, date, credit and how it will be fitted. Enter ticks or unticks a picture.
  Pictures that are already on the TV are greyed out and cannot be ticked. At most 20 can be ticked
  at once, and the Add button shows how many are ticked ("Add · 3 of 20"). Add, Look, Top and End
  sit above the grid: press Left from the first column, or Up from the first row; Down from the last
  row also reaches Add. When a preview could not be loaded, "Previews again" appears there.
- **The full-screen look**: hold Enter on a picture, or choose Look, to see it on the whole screen as
  it will sit on the TV. Left and Right go to the previous and next picture, Enter ticks, Down hides
  the lines at the bottom (Up shows them), Back returns to the grid. The look shows the preview
  picture on the whole screen, at the app's page size (1920 by 1080). It shows the composition and
  the fit, not how sharp the picture will be on the TV.
  Whether holding Enter works depends on how the TV reports a held key; Look always works.
- **Coming back**: leaving a collection and opening it again returns to the same picture, as long
  as the app runs. Where a screen could not be loaded, it says so and Enter tries again; nothing is
  ever tried again by itself.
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
- It never switches the TV to Art Mode. When the TV's art service stops answering, it only tells
  you how to wake it.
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

When an update also changes `lists/index.json` (as 1.1.0 does), push it to GitHub first and then
run `sh mac/install.sh`: the app on the TV reads the index from GitHub at every start, and an older
version leaves out a kind of collection it does not know. Until you reinstall, the older version's
Home screen says that one collection was left out; that is expected, and the other collections
still work.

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

## The Frame Crop collections

There are two kinds. One is a line in `lists/index.json` that names an artist page on the Frame
Crop website, for example `claude-monet`. The other is **Frame Crop: all artists**: each time you
open it, the app reads the website's public site map (`/sitemap.xml`), lists the artist pages it
names, and opens the one you choose like any Frame Crop collection. The names on that list are
made from the page names (`claude-monet` shows as Claude Monet), sorted by their page
names; when the list is longer than one screen, Left from the first column, or Up from
the first row, reaches a row of letters to jump to. What the app keeps from that website: its
record of sent pictures (a file on the TV, never in this repository and never sent anywhere)
keeps, for each picture it sent, the title, the picture address, the collection and picture names
made from the site's page and file names (or, for pictures passed on by its picture service, from
the Commons file names), the size and fingerprint of the file it sent, the TV's
own name for the picture, whether the TV confirmed it, and when it was sent, so the picture shows
as On the TV later. Everything else stays in the app's memory only, until the app is closed: the
artists list while its screen (or an artist opened from it) is open, the ticks you make, the place
you were in each list, and the name of the artist you last opened. Each time a collection is
opened, the app reads the public artist page again and finds the pictures on it.

Its limits:

- The website has no published interface. If it changes its pages, that collection stops
  working (with a plain message); the museum collections still work.
- Most artists' pictures are Wikimedia Commons files that Frame Crop passes on through its own
  picture service. The app asks that service only for the addresses the artist page gives, exactly
  as given, and nothing else of it, and takes the picture from the service, or from the one storage
  address it may send the app to. It never asks Wikimedia itself. The TV's browser follows the
  service's answer by itself, up to 20 steps, before the app can check where it ended. If the
  service ever sends it elsewhere (any address, even the TV itself or a device at home), those
  places have each been asked once, by a plain request without credentials; the app then refuses
  the picture and asks the service nothing more until it is started again. It also stops when the
  service cannot be reached or does not answer in time, because it cannot tell those apart. Most
  of these pictures are 1280 pixels wide: on the 3840 by 2160 screen they are enlarged and look
  softer, and one that would need more than 1.5 times (every landscape or square one) is not sent.
  The line under the grid says which way a picture goes once its preview is in. Pictures that are
  not JPEG files, and pictures the page shows only as a small preview, are left out.
- The app asks for one page or picture at a time, with at least a second between them, so the
  previews fill in slowly (a screen of 18 takes about 20 seconds). A picture passed on by the
  picture service is two requests one right after the other (the service, then the storage address
  it names), and the second's gap comes after both. You can move around the grid while they come.
- The website says the art it shows is public domain. It has no terms of use and states no
  licence for its own crops. Whether to use them is your choice.
- The artists list reads one more address of that website, its site map, and nothing else.
- The artists list shows at most 500 names. When the site map lists more, or names too long for this
  app, the screen says how many were left out.
- Check connection does not contact the Frame Crop website.

## Honest limits

- The app talks to the TV's art service over a channel that Samsung does not document. A TV
  software update can break it. If that happens, Check connection shows which step fails.
- The TV cannot install the app from GitHub by itself. Every install and update goes through the
  Mac.
- The certificate profile has an end date. After it, a new profile is needed to install again.
- The pictures are re-saved as JPEGs to fit the screen (unless they are already exactly 3840 by
  2160 and at most 16 MB), and very small pictures are refused rather than blown up.
- Picture files up to 32 MB are taken; bigger files are refused. What is sent is never more than
  16 MB: an original of 3840 by 2160 that is bigger than that is re-fitted on the TV before
  sending. Pictures with more than 7680 x 4320 pixels are refused.
- The app's record knows only what was sent from it (and, if you set it up, what was sent from
  the Mac before). Pictures added in other ways may show as not on the TV until they are sent
  again, and the TV then has two copies.
- If the TV's art service stops answering, Home says so. Switch the TV to Art Mode for a moment (a
  short press of the power button), come back, and try again. If that does not help, restart the
  TV: switch it off at the wall for a minute, then on again.
- Do not update or remove the app while it is adding pictures, and leave it first if it is open
  (Back on its Home screen). Once, removing the app while it was open left the TV's art service
  gone until the TV was switched to Art Mode by hand.
- Leaving the app with the remote's Home or Exit key while pictures are being added stops the batch
  after the picture being sent. The TV may pause the app at once, so that picture may or may not
  arrive. Check My Photos by hand.

## Tests

```sh
node --test test/*.test.js
```

The tests use Node's built-in test runner and only the address 127.0.0.1. They use a fake TV, a
fake web server and made-up pictures; nothing reaches the real TV or the internet.

## Licence

No licence chosen yet.
