/*
 * Made-up test data for the sources tests: an index, a museum list, museum API answers,
 * Frame Crop artist pages and a Frame Crop site map (in the site map FORMAT only, with invented
 * names). Every name, title, file and number here is invented (artist
 * 'example-painter', files like Made_Up_One.jpg). Nothing is copied from a real page or a real
 * museum record. Hosts that must be refused use the documentation names example.com, example.org
 * and example.net.
 */
'use strict';

const FrameConfig = require('../../app/js/config.js');

function hostFor(group, purpose) {
  return FrameConfig.HOST_RULES.filter((r) => r.group === group && r.purposes.indexOf(purpose) !== -1)[0].host;
}

const PIC_HOST = hostFor('framecrop', 'picture');
const PAGE_HOST = hostFor('framecrop', 'page');
const MUSEUM_HOST = hostFor('cleveland', 'picture');
const LISTS_HOST = hostFor('lists', 'lists');
const API_HOST = FrameConfig.TOOL_HOST_RULES[0].host;
// The site's own interface host, which must never be used: assembled so it is clearly a test value.
const INTERFACE_HOST = ['api', PAGE_HOST.split('.').slice(1).join('.')].join('.');

const ARTIST = 'example-painter';

function pic(folder, file, artist) {
  return 'https://' + PIC_HOST + '/' + folder + '/' + (artist || ARTIST) + '/' + file;
}

function museum(file) {
  return 'https://' + MUSEUM_HOST + '/' + file;
}

// ---------------------------------------------------------------- index and list

function index() {
  return {
    format: 'frame-art-index',
    version: 1,
    collections: [
      { id: 'cleveland-example', kind: 'list', title: 'Example Painter', subtitle: 'Made-up museum', file: 'cleveland-example.json', count: 3 },
      { id: 'framecrop-example-painter', kind: 'framecrop', title: 'Example Painter', subtitle: 'Frame Crop, read live', artist: ARTIST }
    ]
  };
}

function listItem(n, extra) {
  return Object.assign({
    id: 'cma-10000' + n,
    title: 'A Made-Up Harbour ' + n,
    artist: 'Example Painter',
    date: '188' + n,
    credit: 'Made-up museum credit',
    licence: 'CC0',
    previewUrl: museum('0000.00' + n + '/0000.00' + n + '_web.jpg'),
    fullUrl: museum('0000.00' + n + '/0000.00' + n + '_print.jpg'),
    fullWidth: 3400,
    fullHeight: 2550,
    fullBytes: 2900000,
    fit: 'border'
  }, extra || {});
}

function list(id) {
  return {
    format: 'frame-art-list',
    version: 1,
    id: id || 'cleveland-example',
    title: 'Example Painter',
    source: 'Made-up museum',
    licence: 'CC0',
    madeAt: '2026-12-17',
    madeBy: 'tools/cleveland-list.js',
    items: [listItem(1), listItem(2), listItem(3, { fit: 'crop', crop: { x: 0.5, y: 0.25 } })]
  };
}

// The bundled copy shape (as app/js/bundled-lists.js gives it), made up.
function bundled() {
  const ix = index();
  ix.collections[0].subtitle = 'Copy in the app';
  const l = list();
  l.title = 'Example Painter (copy in the app)';
  return { index: ix, lists: { 'cleveland-example.json': l } };
}

// ---------------------------------------------------------------- Frame Crop pages

/*
 * A made-up artist page with every shape the parser must handle. Expected items, in order:
 *   Made_Up_One   (ld+json ListItem/ImageObject, name 'A Made-Up Morning')
 *   Made_Up_Two   (ld+json, thumbnail only: full made from /thumb/ -> /full/, name 'A Made-Up Evening')
 *   Made_Up_Three (ld+json, no name, addresses with a query: title from the file name)
 *   Made_Up_Four  (second ld+json block, hasPart ItemList, ImageObject directly, thumbnail as a list)
 *   Made_Up_Five  (img srcset with &amp; in its query)
 *   Made Up Six   (escaped \/ address in an inline script, %20 in the file name)
 *   Made_Up_Seven (protocol-relative .jpeg link)
 */
function artistPage() {
  const ld1 = {
    '@context': 'https://schema.org',
    '@graph': [
      { '@type': 'WebSite', '@id': 'https://' + PAGE_HOST + '/#site', name: 'Made-up site' },
      {
        '@type': 'CollectionPage',
        name: 'Example Painter',
        mainEntity: {
          '@type': 'ItemList',
          numberOfItems: 99,
          itemListElement: [
            { '@type': 'ListItem', position: 1, item: { '@type': 'ImageObject', name: 'A Made-Up Morning', contentUrl: pic('full', 'Made_Up_One.jpg'), thumbnailUrl: pic('thumb', 'Made_Up_One.jpg') } },
            { '@type': 'ListItem', position: 2, item: { '@type': 'ImageObject', name: '  A Made-Up\n Evening ', thumbnailUrl: pic('thumb', 'Made_Up_Two.jpg') } },
            { '@type': 'ListItem', position: 3, item: { '@type': 'ImageObject', name: 'Somewhere else', contentUrl: 'https://example.com/full/' + ARTIST + '/Foreign.jpg', thumbnailUrl: 'https://example.com/thumb/' + ARTIST + '/Foreign.jpg' } },
            { '@type': 'ListItem', position: 4, item: { '@type': 'ImageObject', name: 'A Made-Up Morning again', contentUrl: pic('full', 'Made_Up_One.jpg'), thumbnailUrl: pic('thumb', 'Made_Up_One.jpg') } },
            { '@type': 'ListItem', position: 5, item: { '@type': 'ImageObject', contentUrl: pic('full', 'Made_Up_Three.jpg') + '?v=2', thumbnailUrl: pic('thumb', 'Made_Up_Three.jpg') + '?w=300' } },
            { '@type': 'ListItem', position: 6, item: { '@type': 'ImageObject', name: 'Interface picture', contentUrl: 'https://' + INTERFACE_HOST + '/full/' + ARTIST + '/Hidden.jpg', thumbnailUrl: 'https://' + INTERFACE_HOST + '/thumb/' + ARTIST + '/Hidden.jpg' } },
            { '@type': 'ListItem', position: 7, item: { '@type': 'ImageObject', name: 'Plain http', contentUrl: 'http://' + PIC_HOST + '/full/' + ARTIST + '/Plain.jpg', thumbnailUrl: 'http://' + PIC_HOST + '/thumb/' + ARTIST + '/Plain.jpg' } }
          ]
        }
      }
    ]
  };
  const ld2 = {
    '@context': 'https://schema.org',
    '@type': 'WebPage',
    hasPart: {
      '@type': 'ItemList',
      itemListElement: [
        { '@type': 'ImageObject', name: 'A Made-Up Harbour', contentUrl: pic('full', 'Made_Up_Four.jpg'), thumbnailUrl: [pic('thumb', 'Made_Up_Four.jpg')] }
      ]
    }
  };
  const escaped = JSON.stringify({ more: [pic('thumb', 'Made%20Up%20Six.jpg')] }).replace(/\//g, '\\/');
  return [
    '<!doctype html>',
    '<html><head><title>Example Painter - made-up page</title>',
    '<script type="application/ld+json">' + JSON.stringify(ld1, null, 2) + '</script>',
    '<script type="application/ld+json">' + JSON.stringify(ld2) + '</script>',
    '<script type="application/ld+json">{ this is not json </script>',
    '</head><body>',
    '<img src="' + pic('thumb', 'Made_Up_One.jpg') + '" alt="">',
    '<img srcset="' + pic('thumb', 'Made_Up_Five.jpg') + '?w=300&amp;h=200 1x, ' + pic('thumb', 'Made_Up_Five.jpg') + '?w=600&amp;h=400 2x" alt="">',
    '<script>window.made_up_data = ' + escaped + ';</script>',
    '<a href="//' + PIC_HOST + '/thumb/' + ARTIST + '/Made_Up_Seven.jpeg">seven</a>',
    '<img src="' + pic('thumb', 'Other_Artist.jpg', 'other-painter') + '" alt="">',
    '<img src="https://example.org/thumb/' + ARTIST + '/Not_Here.jpg" alt="">',
    '<img src="https://example.net/' + PIC_HOST + '/thumb/' + ARTIST + '/Proxy.jpg" alt="">',
    '<img src="' + pic('thumb', 'Not_A_Jpeg.png') + '" alt="">',
    '<img src="https://' + PIC_HOST + '/thumb/' + ARTIST + '/deeper/Too_Deep.jpg" alt="">',
    '<a href="https://' + INTERFACE_HOST + '/v1/artists/' + ARTIST + '/thumb/' + ARTIST + '/Api_Only.jpg">x</a>',
    '</body></html>'
  ].join('\n');
}

const EXPECTED_STEMS = ['Made_Up_One', 'Made_Up_Two', 'Made_Up_Three', 'Made_Up_Four', 'Made_Up_Five', 'Made_Up_Six', 'Made_Up_Seven'];

function emptyPage() {
  return '<!doctype html><html><head><script type="application/ld+json">{"@type":"WebPage","name":"Made-up"}</script></head>' +
    '<body><p>Nothing to see.</p><img src="https://example.com/thumb/' + ARTIST + '/X.jpg"></body></html>';
}

function bigPage(n) {
  const parts = ['<html><body>'];
  for (let i = 0; i < n; i += 1) {
    parts.push('<img src="' + pic('thumb', 'Made_Up_' + i + '.jpg') + '">');
  }
  parts.push('</body></html>');
  return parts.join('\n');
}

// ---------------------------------------------------------------- Frame Crop's picture service (made up)

// Made-up Commons addresses (file names start with Made_Up) and the service address that holds
// one, written the one way the app takes it. The Commons host is assembled from parts.
const COMMONS = ['https:', '', 'upload.wikimedia.org', 'wikipedia', 'commons'].join('/');
const THUMB_IN = (w, file) => COMMONS + '/thumb/a/ab/' + file + '/' + w + 'px-' + file;
const ORIG_IN = (file) => COMMONS + '/a/ab/' + file;
const SERVICE_HOST = FrameConfig.HOST_RULES.filter((r) => r.redirect === 'landing')[0].host;
const SVC = (inner) => 'https://' + SERVICE_HOST + '/api/image-proxy?url=' + encodeURIComponent(inner);
const STORE = 'https://' + FrameConfig.LANDING_RULES[0].host + '/proxy/' + '0'.repeat(32) + '.jpg';

// One ImageObject of the picture service: a preview of 500 px and the given full address inside.
function serviceEntry(name, file, fullInner) {
  const o = { '@type': 'ImageObject', contentUrl: SVC(fullInner || THUMB_IN(1280, file)), thumbnailUrl: SVC(THUMB_IN(500, file)) };
  if (name !== null && name !== undefined) { o.name = name; }
  return o;
}

/*
 * servicePage(objects, bodyHtml) -> a made-up artist page in the measured shape: one ld+json block
 * whose @graph holds a CollectionPage (mainEntity: an ItemList of ListItems, each holding one of the
 * given ImageObjects) and a BreadcrumbList. Default: one service picture and one PNG.
 */
function servicePage(objects, bodyHtml) {
  const objs = objects || [serviceEntry('A Made-Up Dawn', 'Made_Up_Dawn.jpg'), serviceEntry('A Made-Up Plan', 'Made_Up_Plan.png')];
  const base = 'https://' + PAGE_HOST;
  const ld = {
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'CollectionPage',
        name: 'Example Painter',
        url: base + '/artists/' + ARTIST,
        mainEntity: {
          '@type': 'ItemList',
          numberOfItems: objs.length,
          itemListElement: objs.map((item, i) => ({ '@type': 'ListItem', position: i + 1, item: Object.assign({ creator: { '@type': 'Person', name: 'Example Painter' } }, item) }))
        }
      },
      {
        '@type': 'BreadcrumbList',
        itemListElement: [
          { '@type': 'ListItem', position: 1, name: 'Home', item: base + '/' },
          { '@type': 'ListItem', position: 2, name: 'Example Painter', item: base + '/artists/' + ARTIST }
        ]
      }
    ]
  };
  return ['<!doctype html>', '<html><head><title>Example Painter - made-up page</title>',
    '<script type="application/ld+json">' + JSON.stringify(ld) + '</script>',
    '</head><body>', bodyHtml || '', '</body></html>'].join('\n');
}

// ---------------------------------------------------------------- the Frame Crop site map

// Invented artist page names only (none is a real page of that website).
const SITEMAP_ARTISTS = Object.freeze(['made-up-landscapist', 'example-painter', 'another-example-painter', 'example-van-painter']);

function xmlEscape(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/*
 * sitemapText({ names, extra, locs }) -> a made-up site map in the standard sitemaps format: an
 * XML declaration, a <urlset> with the sitemaps namespace, and one <url> (loc, lastmod,
 * changefreq, priority) for /, /artists, /popular, /collections/made-up-set,
 * /community/made-up-post and each artist page name in names (SITEMAP_ARTISTS by default).
 * locs: more raw <loc> values (written as given, escaped); extra: more raw text inside <urlset>.
 */
function sitemapText(opts) {
  const o = opts || {};
  const base = 'https://' + PAGE_HOST;
  const names = o.names || SITEMAP_ARTISTS;
  const locs = [base + '/', base + '/artists', base + '/popular', base + '/collections/made-up-set',
    base + '/community/made-up-post'].concat(names.map((n) => base + '/artists/' + n), o.locs || []);
  const urls = locs.map((loc, i) => [
    '  <url>',
    '    <loc>' + xmlEscape(loc) + '</loc>',
    '    <lastmod>2026-11-0' + ((i % 9) + 1) + '</lastmod>',
    '    <changefreq>weekly</changefreq>',
    '    <priority>0.' + ((i % 9) + 1) + '</priority>',
    '  </url>'
  ].join('\n'));
  return ['<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">']
    .concat(urls, o.extra ? [o.extra] : [], ['</urlset>', '']).join('\n');
}

// Generated invented names: made-up-painter-1 ... made-up-painter-n.
function madeUpNames(n) {
  const out = [];
  for (let i = 1; i <= n; i += 1) { out.push('made-up-painter-' + i); }
  return out;
}

// ---------------------------------------------------------------- museum API answers

function record(n, opts) {
  const o = opts || {};
  const acc = '0000.' + String(n).padStart(3, '0');
  const rec = {
    id: 900000 + n,
    accession_number: acc,
    share_license_status: o.licence || 'CC0',
    title: o.title || ('A Made-Up Field ' + n),
    creation_date: '18' + String(60 + n),
    creditline: 'Made-up Fund ' + n,
    creators: [{ id: 1, description: o.creator || 'Example Painter (Nowhere, 1840–1926)', role: 'artist' }],
    images: {
      web: { url: museum(acc + '/' + acc + '_web.jpg'), width: '900', height: '675', filesize: '120000', filename: acc + '_web.jpg' },
      print: { url: museum(acc + '/' + acc + '_print.jpg'), width: String(o.width || 3400), height: String(o.height || 2550), filesize: '2900000', filename: acc + '_print.jpg' },
      full: { url: museum(acc + '/' + acc + '_full.tif'), width: '9000', height: '6750', filesize: '99000000', filename: acc + '_full.tif' }
    }
  };
  if (o.noPrint) { delete rec.images.print; }
  if (o.noWeb) { delete rec.images.web; }
  if (o.printUrl) { rec.images.print.url = o.printUrl; }
  if (o.webUrl) { rec.images.web.url = o.webUrl; }
  return rec;
}

// Ten made-up records: four usable (n 1, 2, 5, 9), six left out for different reasons.
function apiRecords() {
  return [
    record(1),
    record(2, { width: 3400, height: 1913 }),           // within 1% of 16:9 -> crop
    record(3, { licence: 'Copyrighted' }),              // not CC0
    record(4, { noPrint: true }),                       // no print picture
    record(5, { width: 2550, height: 3400 }),           // tall -> border
    record(6, { printUrl: 'https://example.com/0000.006/0000.006_print.jpg' }), // foreign host
    record(7, { webUrl: museum('0000.007/0000.007_web.png') }),                // not a JPEG
    record(8, { creator: 'Someone Else (Nowhere, 1900–1990)' }),           // other artist
    record(9, { title: 'A  Made-Up\n  Bridge' }),
    record(10, { width: 2000, height: 1000 })             // would need 1.92 times enlarging -> too small
  ];
}

module.exports = {
  PIC_HOST,
  PAGE_HOST,
  MUSEUM_HOST,
  LISTS_HOST,
  API_HOST,
  INTERFACE_HOST,
  ARTIST,
  pic,
  museum,
  index,
  list,
  listItem,
  bundled,
  artistPage,
  EXPECTED_STEMS,
  emptyPage,
  bigPage,
  COMMONS,
  THUMB_IN,
  ORIG_IN,
  SERVICE_HOST,
  SVC,
  STORE,
  serviceEntry,
  servicePage,
  SITEMAP_ARTISTS,
  sitemapText,
  madeUpNames,
  record,
  apiRecords
};
