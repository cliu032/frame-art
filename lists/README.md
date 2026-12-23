# Picture lists

This folder holds the collections the app shows on its Home screen.

- `index.json` is the list of collections, in Home order.
- Each museum collection has its own list file, for example `cleveland-monet.json`.

The app on the TV reads these files from GitHub each time it starts:
`https://raw.githubusercontent.com/cliu032/frame-art/main/lists/`. A copy of them is also built
into the app (`app/js/bundled-lists.js`), and the app uses that copy when GitHub cannot be read.
GitHub may take a few minutes to show a change. The copy in the app is only as new as the last
install.

## What is here now

| File | Collection | Works |
|---|---|---|
| `cleveland-monet.json` | Claude Monet, Cleveland Museum of Art | 5 |
| `cleveland-van-gogh.json` | Vincent van Gogh, Cleveland Museum of Art | 3 |
| `cleveland-pissarro.json` | Camille Pissarro, Cleveland Museum of Art | 3 |
| `cleveland-cezanne.json` | Paul Cézanne, Cleveland Museum of Art | 3 |

Plus one Frame Crop collection (Claude Monet), read live, and Frame Crop: all artists, a list of
the website's artist pages read live from its site map (see below).

Joseph Mallord William Turner was also asked for, but the museum has only two paintings by him
that are free to use with pictures, and a collection needs at least three, so he was left out.

All museum works are paintings from the Cleveland Museum of Art Open Access collection that the
museum marks CC0 (free to use for any purpose). The preview on the TV is the museum's "web"
picture (about 900 pixels); the picture sent to the TV is its "print" JPEG (about 3400 pixels).

## The index: `index.json`

```json
{
  "format": "frame-art-index",
  "version": 1,
  "collections": [
    {
      "id": "cleveland-example",
      "kind": "list",
      "title": "Example Painter",
      "subtitle": "Cleveland Museum of Art",
      "file": "cleveland-example.json",
      "count": 12
    },
    {
      "id": "framecrop-example-painter",
      "kind": "framecrop",
      "title": "Example Painter",
      "subtitle": "Frame Crop, read live",
      "artist": "example-painter"
    },
    {
      "id": "framecrop-all-artists",
      "kind": "framecrop-artists",
      "title": "Frame Crop: all artists",
      "subtitle": "Read live"
    }
  ]
}
```

Rules:

- `format` is `frame-art-index` and `version` is 1. The file is at most 256 KB.
- 1 to 100 collections. Each `id` is lower-case letters, digits and hyphens (at most 63
  characters), and no two are the same.
- Every collection has a `title` (1 to 80 characters) and a `subtitle` (up to 80 characters).
- A museum collection has `kind` `list`, and `file` is its id plus `.json`. `count` is only a
  hint.
- A Frame Crop collection has `kind` `framecrop` and holds ONLY `id`, `kind`, `title`, `subtitle`
  and `artist`. `artist` is the name of the artist page on the Frame Crop website, for example
  `claude-monet` for that site's page `/artists/claude-monet`.
- A Frame Crop artists list has kind `framecrop-artists` and holds ONLY `id`, `kind`, `title` and
  `subtitle`. The app then reads the Frame Crop website's public site map each time it is opened
  and lists the artist pages it names. It holds no address and no name from that website.
- A collection of a kind the app does not know is left out. From version 1.1.0 Home says so;
  version 1.0.0 leaves it out without a word.

## A list file: `<id>.json`

```json
{
  "format": "frame-art-list",
  "version": 1,
  "id": "cleveland-example",
  "title": "Example Painter",
  "source": "Cleveland Museum of Art Open Access",
  "licence": "CC0",
  "madeAt": "2026-12-17",
  "madeBy": "tools/cleveland-list.js",
  "items": [
    {
      "id": "cma-100001",
      "title": "A Made-Up Harbour",
      "artist": "Example Painter",
      "date": "1880",
      "credit": "Cleveland Museum of Art (made-up example)",
      "licence": "CC0",
      "previewUrl": "https://openaccess-cdn.clevelandart.org/0000.001/0000.001_web.jpg",
      "fullUrl": "https://openaccess-cdn.clevelandart.org/0000.001/0000.001_print.jpg",
      "fullWidth": 3400,
      "fullHeight": 2550,
      "fullBytes": 2900000,
      "fit": "border"
    }
  ]
}
```

Rules for the file:

- `format` is `frame-art-list` and `version` is 1. The file is at most 2 MB.
- `id` is the file name without `.json`.
- `title` is 1 to 120 characters.
- `licence` is `CC0` or `Public domain`.
- 1 to 500 works. Fields the app does not know are ignored.

Rules for each work:

- `id`: letters, digits, dots, hyphens and underscores, starting with a letter or digit, at most
  81 characters, and not used twice in the file.
- `title`: 1 to 200 characters. `artist`, `date` and `credit` are optional, at most 200
  characters each. `licence` is optional (the file's licence is used when it is missing).
- `previewUrl` and `fullUrl` must be JPEG addresses on a picture host the app allows (for now the
  Cleveland museum's picture host). Frame Crop addresses are never allowed in a list file: a file
  holding one is not used at all.
- `fullWidth`, `fullHeight` and `fullBytes` are optional whole numbers.
- `fit` says how the picture is fitted to the 3840 by 2160 screen: `border` (the whole picture,
  with a plain border), `crop` (fill the screen and cut the edges), or `auto`. `crop` may have a
  `crop` point `{ "x": 0.5, "y": 0.3 }` (0 to 1 across and down) that stays in view.

A work that breaks a rule is left out and the app says so; the rest of the list still works.

## Frame Crop: read live, never stored

The Frame Crop collection is not a list file. Each time it is opened, the app reads the public
artist page on the Frame Crop website (`/artists/<artist>`) and uses only the picture addresses that
page itself contains: its schema.org list of pictures (name, picture and thumbnail addresses) and
its own thumbnail links. On Frame Crop's own picture host the full picture address is the
thumbnail address with `/thumb/` replaced by `/full/`. Pictures the page gives through Frame Crop's
picture service (Wikimedia Commons files that Frame Crop passes on) are used only when both of
their addresses are such service addresses for a JPEG file, exactly as the page gives them; the
service may send the app on to Frame Crop's storage for the picture itself, and the app never asks
Wikimedia. Apart from that picture service, the app never uses the site's interface. It asks for one
page or picture at a time with at least one second between them (a picture from the service is two
requests one right after the other: the service, then its storage), and keeps nothing
except, in its record of sent pictures on the TV, the title, the picture address, the collection
and picture names made from the site's page and file names (or the Commons file names), the size and fingerprint of the file
it sent, the TV's own name for the picture, whether the TV confirmed it, and when it was sent, for
each picture it sent.
No copy of that site's pages, pictures or link lists is ever put in this repository.

Frame Crop: all artists reads one more address of that website: its public site map
(`/sitemap.xml`), the same way (one request, through the same slow queue). Of the addresses in it,
the app keeps only artist pages (`/artists/<name>`), in memory while the artists screen, or an
artist opened from it, is open; it is dropped on Back to Home. It never follows a site map that points to other site maps.
Never commit a list of artist names or page names from the Frame Crop website, in any form. The
tests use made-up names only.

## Making or updating a museum list

Run on the Mac, from the repository folder (Node 22, nothing to install):

```sh
node tools/cleveland-list.js --artist 'Claude Monet' --id cleveland-monet --title 'Claude Monet'
```

Options: `--subtitle` (default `Cleveland Museum of Art`), `--type` (default `Painting`), `--limit`
(works asked per page, default 100), `--min` (fewest usable works for a collection, default 3).

The tool asks the museum's Open Access API (version 5) for the artist's works that are CC0 and
have pictures, page by page. It keeps only works that are CC0, are by that artist, and have both
a web and a print JPEG on the museum's picture host. It leaves out pictures that would need to be
enlarged too much to fill the TV. It chooses `crop` when the print picture is already within 1% of
16 by 9, and `border` otherwise. Then it:

1. writes `lists/<id>.json`;
2. adds the collection to `lists/index.json`, or replaces it (new museum lists go before the Frame
   Crop entries);
3. writes the copy in the app again (`node tools/bundle-lists.js`).

With fewer usable works than `--min` it writes nothing and says so.

After changing anything in this folder by hand, run `node tools/bundle-lists.js`. The tests check
that the copy in the app matches this folder.
