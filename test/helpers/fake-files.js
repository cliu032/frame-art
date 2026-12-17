/*
 * A fake tizen.filesystem for the record tests: openFile(path, 'r' | 'w'), pathExists(path), and file
 * handles with readString(), writeString(text) and close(). Files live in memory (files[path]).
 * Failure switches make each call throw, as a real file system can:
 *   failOpenRead, failOpenWrite, failRead, failWrite, failExists (true, or a path)
 *   writePartial: a write keeps only the first half of the text (a damaged file)
 * It notes every call and whether every opened handle was closed.
 */
'use strict';

function createFakeFiles(initial = {}, switches = {}) {
  const files = Object.assign({}, initial);
  const log = [];
  const handles = [];
  const sw = switches;
  const hit = (flag, path) => flag === true || (typeof flag === 'string' && flag === path);

  const filesystem = {
    pathExists(path) {
      log.push(['pathExists', path]);
      if (hit(sw.failExists, path)) { throw new Error('IOError'); }
      return Object.prototype.hasOwnProperty.call(files, path);
    },
    openFile(path, mode) {
      log.push(['openFile', path, mode]);
      if (mode === 'r') {
        if (hit(sw.failOpenRead, path)) { throw new Error('IOError'); }
        if (!Object.prototype.hasOwnProperty.call(files, path)) {
          const e = new Error('NotFoundError');
          e.name = 'NotFoundError';
          throw e;
        }
      } else if (mode === 'w') {
        if (hit(sw.failOpenWrite, path)) { throw new Error('IOError'); }
        files[path] = '';
      } else {
        throw new Error('TypeMismatchError');
      }
      const h = {
        path,
        mode,
        closed: false,
        readString() {
          log.push(['readString', path]);
          if (hit(sw.failRead, path)) { throw new Error('IOError'); }
          return files[path];
        },
        writeString(text) {
          log.push(['writeString', path, String(text).length]);
          if (hit(sw.failWrite, path)) { throw new Error('IOError'); }
          const t = String(text);
          files[path] = sw.writePartial ? t.slice(0, Math.floor(t.length / 2)) : t;
        },
        close() {
          log.push(['close', path]);
          h.closed = true;
        }
      };
      handles.push(h);
      return h;
    }
  };

  return {
    g: { tizen: { filesystem } },
    files,
    log,
    switches: sw,
    allClosed: () => handles.every((h) => h.closed)
  };
}

module.exports = { createFakeFiles };
