#!/usr/bin/env node
/*
 * Frame Art - the Mac's local settings.
 *
 * The real file is mac/local-settings.json. It is git-ignored, because it holds the TV's
 * address, the certificate profile name and paths on this Mac. The committed template is
 * mac/local-settings.example.json and holds placeholders only.
 *
 * Use from Node:  const settings = require('./settings.js').load();
 * Use from sh:    node mac/settings.js [--settings FILE] check
 *                 node mac/settings.js [--settings FILE] get <key>
 */
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const REPO_DIR = path.resolve(__dirname, '..');
const DEFAULT_FILE = path.join(REPO_DIR, 'mac', 'local-settings.json');
const EXAMPLE_FILE = path.join(REPO_DIR, 'mac', 'local-settings.example.json');
const FORMAT = 'frame-art-local-settings';
const VERSION = 1;
const DEFAULT_DEV_PORT = 26101;
const DEFAULT_BUILD_DIR = '~/.frame-art/build';
const DEFAULT_SEED_FILE = '~/.frame-art/seed.json';
/* The template's placeholder values, refused so a copied but unedited file never passes. */
const EXAMPLE_PROFILE = 'your-certificate-profile-name';
const EXAMPLE_PATH_PART = '/path/to/';

/* Keys the shell scripts may read with "get". */
const GET_KEYS = Object.freeze([
  'tvAddress', 'tvDevPort', 'target', 'tz', 'sdb', 'certificateProfile', 'buildDir',
  'seed', 'seed.uploadStatePath', 'seed.manifestPath', 'seed.sourceBase', 'seed.seedFile', 'seed.seedId'
]);

function isIPv4(text) {
  if (typeof text !== 'string') return false;
  const parts = text.split('.');
  if (parts.length !== 4) return false;
  return parts.every((p) => /^(0|[1-9][0-9]{0,2})$/.test(p) && Number(p) <= 255);
}

function expandHome(p, home) {
  if (typeof p !== 'string') return p;
  const h = home || os.homedir();
  if (p === '~') return h;
  if (p.startsWith('~/')) return path.join(h, p.slice(2));
  return p;
}

/* The real path of the nearest folder that exists, plus the rest, so /var and /private/var match. */
function realish(p) {
  let cur = path.resolve(p);
  const rest = [];
  for (;;) {
    try {
      return path.join(fs.realpathSync(cur), ...rest.reverse());
    } catch (e) {
      const parent = path.dirname(cur);
      if (parent === cur) return path.resolve(p);
      rest.push(path.basename(cur));
      cur = parent;
    }
  }
}

function isInside(child, parent) {
  const check = (c, p) => {
    const rel = path.relative(p, c);
    return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
  };
  return check(path.resolve(child), path.resolve(parent)) || check(realish(child), realish(parent));
}

function hasControl(text) {
  return /[\u0000-\u001f\u007f]/.test(text);
}

function isCommandName(text) {
  return /^[A-Za-z0-9._-]+$/.test(text);
}

function isPathLike(text) {
  return text.startsWith('/') || text === '~' || text.startsWith('~/');
}

/* The documentation ranges the template uses: never a real TV's address. */
function isExampleAddress(text) {
  return /^(192\.0\.2|203\.0\.113)\./.test(String(text));
}

function stillExample(key, what) {
  return '"' + key + '" is still the example value from the template. Put in ' + what + '.';
}

/*
 * check(raw, opts) -> problems[] in plain words. raw is the parsed JSON, before ~ expansion.
 * opts: { repoDir, home }
 */
function check(raw, opts) {
  const o = opts || {};
  const repoDir = o.repoDir || REPO_DIR;
  const home = o.home || os.homedir();
  const problems = [];
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    return ['The settings file must hold one JSON object.'];
  }
  if (raw.format !== undefined && raw.format !== FORMAT) problems.push('"format" must be "' + FORMAT + '".');
  if (raw.version !== undefined && raw.version !== VERSION) problems.push('"version" must be ' + VERSION + '.');

  if (!isIPv4(raw.tvAddress)) {
    problems.push('"tvAddress" must be the TV\'s IPv4 address, like 192.0.2.10.');
  } else if (isExampleAddress(raw.tvAddress)) {
    problems.push(stillExample('tvAddress', 'the TV\'s own address (on the TV: Settings, General, Network, Network Status)'));
  }
  if (raw.tvDevPort !== undefined && !(Number.isInteger(raw.tvDevPort) && raw.tvDevPort >= 1 && raw.tvDevPort <= 65535)) {
    problems.push('"tvDevPort" must be a whole number from 1 to 65535 (the TV\'s developer port is usually 26101).');
  }

  const toolText = (key) => {
    const v = raw[key];
    if (v === undefined || v === null) return null;
    if (typeof v !== 'string' || v === '' || hasControl(v)) {
      problems.push('"' + key + '" must be text.');
      return null;
    }
    return v;
  };
  const toolsDir = toolText('toolsDir');
  const tzPath = toolText('tzPath');
  const sdbPath = toolText('sdbPath');
  if (toolsDir !== null && !isPathLike(toolsDir)) problems.push('"toolsDir" must be a full path or start with ~/.');
  for (const [key, v] of [['tzPath', tzPath], ['sdbPath', sdbPath]]) {
    if (v !== null && !isCommandName(v) && !isPathLike(v)) {
      problems.push('"' + key + '" must be a command name, a full path or a path starting with ~/.');
    }
  }
  if (toolsDir === null && (tzPath === null || sdbPath === null)) {
    problems.push('Say where Samsung\'s TV tools are: "toolsDir" (the folder holding sdb and tizen-core/tz), or both "tzPath" and "sdbPath".');
  }

  if (typeof raw.certificateProfile !== 'string' || raw.certificateProfile.trim() === '' || hasControl(raw.certificateProfile)) {
    problems.push('"certificateProfile" must be the name of the certificate profile made for this TV.');
  } else if (raw.certificateProfile.trim() === EXAMPLE_PROFILE) {
    problems.push(stillExample('certificateProfile', 'the name of the certificate profile made for this TV'));
  }

  // Any path still holding the template's "/path/to/" part.
  const examplePath = (key, value) => {
    if (typeof value === 'string' && value.includes(EXAMPLE_PATH_PART)) {
      problems.push(stillExample(key, 'the real path on this Mac'));
    }
  };
  examplePath('toolsDir', raw.toolsDir);
  examplePath('tzPath', raw.tzPath);
  examplePath('sdbPath', raw.sdbPath);
  examplePath('buildDir', raw.buildDir);
  if (raw.seed && typeof raw.seed === 'object' && !Array.isArray(raw.seed)) {
    examplePath('seed.uploadStatePath', raw.seed.uploadStatePath);
    examplePath('seed.manifestPath', raw.seed.manifestPath);
    examplePath('seed.seedFile', raw.seed.seedFile);
  }

  const outside = (key, value) => {
    if (typeof value !== 'string' || value === '' || hasControl(value) || !isPathLike(value)) {
      problems.push('"' + key + '" must be a full path or start with ~/.');
      return;
    }
    if (isInside(expandHome(value, home), repoDir)) {
      problems.push('"' + key + '" must be outside the repository, so nothing private can be committed by mistake.');
    }
  };
  outside('buildDir', raw.buildDir === undefined ? DEFAULT_BUILD_DIR : raw.buildDir);

  if (raw.seed !== undefined && raw.seed !== null) {
    const s = raw.seed;
    if (typeof s !== 'object' || Array.isArray(s)) {
      problems.push('"seed" must be an object, or left out.');
    } else {
      if (typeof s.uploadStatePath !== 'string' || s.uploadStatePath === '' || !isPathLike(s.uploadStatePath)) {
        problems.push('"seed.uploadStatePath" must be the full path (or ~/ path) of the Mac\'s upload record.');
      }
      if (s.manifestPath !== undefined && s.manifestPath !== null &&
          (typeof s.manifestPath !== 'string' || !isPathLike(s.manifestPath))) {
        problems.push('"seed.manifestPath" must be a full path or start with ~/, or be left out.');
      }
      if (s.sourceBase !== undefined && s.sourceBase !== null) {
        if (typeof s.sourceBase !== 'string' || !/^https:\/\/[^\s/?#@]+\/([^\s?#]*\/)?$/.test(s.sourceBase)) {
          problems.push('"seed.sourceBase" must be an https address ending with /, or be left out.');
        }
      }
      if (s.seedId !== undefined && s.seedId !== null &&
          (typeof s.seedId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(s.seedId))) {
        problems.push('"seed.seedId" must be short plain text (letters, digits, dot, dash), or be left out.');
      }
      outside('seed.seedFile', s.seedFile === undefined ? DEFAULT_SEED_FILE : s.seedFile);
    }
  }
  return problems;
}

class SettingsError extends Error {
  constructor(message, problems, code) {
    super(message);
    this.name = 'SettingsError';
    this.problems = problems || [];
    this.code = code || 'invalid';
  }
}

function howToCreate(file) {
  const rel = path.relative(process.cwd(), EXAMPLE_FILE) || EXAMPLE_FILE;
  const target = path.relative(process.cwd(), file) || file;
  return [
    'No settings file at ' + target + '.',
    'Make one from the template, then fill in your own values:',
    '  cp ' + shellWord(rel) + ' ' + shellWord(target),
    'It is git-ignored and never leaves this Mac.'
  ].join('\n');
}

function shellWord(text) {
  return /^[A-Za-z0-9_./:=@%+,-]+$/.test(text) ? text : "'" + text.replace(/'/g, "'\\''") + "'";
}

/*
 * normalise(raw, opts) -> settings with ~ expanded and defaults filled. Assumes check() passed.
 */
function normalise(raw, opts) {
  const home = (opts && opts.home) || os.homedir();
  const toolsDir = raw.toolsDir ? expandHome(raw.toolsDir, home) : null;
  const tool = (explicit, rel) => {
    if (explicit) return isCommandName(explicit) ? explicit : expandHome(explicit, home);
    return path.join(toolsDir, rel);
  };
  const tvDevPort = raw.tvDevPort === undefined ? DEFAULT_DEV_PORT : raw.tvDevPort;
  const out = {
    format: FORMAT,
    version: VERSION,
    tvAddress: raw.tvAddress,
    tvDevPort: tvDevPort,
    target: raw.tvAddress + ':' + tvDevPort,
    toolsDir: toolsDir,
    tz: tool(raw.tzPath, path.join('tizen-core', 'tz')),
    sdb: tool(raw.sdbPath, 'sdb'),
    certificateProfile: raw.certificateProfile,
    buildDir: path.resolve(expandHome(raw.buildDir === undefined ? DEFAULT_BUILD_DIR : raw.buildDir, home)),
    seed: null
  };
  if (raw.seed) {
    out.seed = {
      uploadStatePath: path.resolve(expandHome(raw.seed.uploadStatePath, home)),
      manifestPath: raw.seed.manifestPath ? path.resolve(expandHome(raw.seed.manifestPath, home)) : null,
      sourceBase: raw.seed.sourceBase || null,
      seedFile: path.resolve(expandHome(raw.seed.seedFile === undefined ? DEFAULT_SEED_FILE : raw.seed.seedFile, home)),
      seedId: raw.seed.seedId || null
    };
  }
  return out;
}

/*
 * load(file = mac/local-settings.json, opts { repoDir, home }) -> settings.
 * Throws SettingsError (code 'missing' | 'unreadable' | 'invalid') with plain words.
 */
function load(file, opts) {
  const f = path.resolve(file || DEFAULT_FILE);
  if (!fs.existsSync(f)) throw new SettingsError(howToCreate(f), [], 'missing');
  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(f, 'utf8'));
  } catch (e) {
    throw new SettingsError('The settings file is not valid JSON: ' + path.basename(f), [], 'unreadable');
  }
  const problems = check(raw, opts);
  if (problems.length) {
    throw new SettingsError('The settings file needs fixing:\n- ' + problems.join('\n- '), problems, 'invalid');
  }
  return normalise(raw, opts);
}

function getKey(settings, key) {
  if (key === 'seed') return settings.seed ? 'yes' : 'no';
  if (key.startsWith('seed.')) {
    if (!settings.seed) return '';
    const v = settings.seed[key.slice(5)];
    return v === null || v === undefined ? '' : String(v);
  }
  const v = settings[key];
  return v === null || v === undefined ? '' : String(v);
}

function parseArgs(argv) {
  const args = { settings: null, rest: [] };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--settings') {
      if (i + 1 >= argv.length) throw new SettingsError('--settings needs a file name.', [], 'usage');
      args.settings = argv[++i];
    } else {
      args.rest.push(argv[i]);
    }
  }
  return args;
}

/* cli(argv, io { out, err }) -> exit code. 0 good, 1 settings problem, 2 usage or missing file. */
function cli(argv, io) {
  const out = (io && io.out) || ((t) => process.stdout.write(t + '\n'));
  const err = (io && io.err) || ((t) => process.stderr.write(t + '\n'));
  let args;
  try {
    args = parseArgs(argv);
  } catch (e) {
    err(e.message);
    return 2;
  }
  const cmd = args.rest[0];
  if (cmd !== 'check' && cmd !== 'get') {
    err('Use: node mac/settings.js [--settings FILE] check | get <key>');
    return 2;
  }
  if (cmd === 'get' && (args.rest.length !== 2 || !GET_KEYS.includes(args.rest[1]))) {
    err('Use: node mac/settings.js get <key>, where key is one of: ' + GET_KEYS.join(', '));
    return 2;
  }
  let settings;
  try {
    settings = load(args.settings || DEFAULT_FILE);
  } catch (e) {
    err(e.message);
    return e.code === 'missing' ? 2 : 1;
  }
  if (cmd === 'check') {
    out('Settings look right.');
    return 0;
  }
  out(getKey(settings, args.rest[1]));
  return 0;
}

module.exports = {
  REPO_DIR, DEFAULT_FILE, EXAMPLE_FILE, FORMAT, VERSION, DEFAULT_DEV_PORT, DEFAULT_BUILD_DIR, DEFAULT_SEED_FILE, GET_KEYS,
  EXAMPLE_PROFILE, EXAMPLE_PATH_PART, isExampleAddress,
  SettingsError, load, check, normalise, getKey, expandHome, isInside, isIPv4, cli, howToCreate, shellWord
};

if (require.main === module) {
  process.exitCode = cli(process.argv.slice(2));
}
