'use strict';
// Settings live in %APPDATA%\PinDrop\settings.json, outside the extension
// folder, so updates (which overwrite the extension folder) never reset them.
const fs = require('fs');
const os = require('os');
const path = require('path');

const appData = process.env.APPDATA || path.join(os.homedir(), '.config');
const DIR = path.join(appData, 'PinDrop');
const FILE = path.join(DIR, 'settings.json');

const DEFAULTS = {
  downloadDir: path.join(os.homedir(), 'Downloads', 'PinDrop'),
  placeMode: 'insert', // 'insert' (ripple) or 'overwrite' at the playhead
  binName: '', // empty = project root, like files dragged in from Explorer
  prefetchOnHover: true,
  ffmpegPath: '', // optional; only needed for videos without a direct MP4
  skippedVersion: '',
  lastType: 'all',
  lastOrientation: 'any',
};

function load() {
  let saved = {};
  try { saved = JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch (e) {}
  // v1.0 saved the old default bin "Pinterest"; files now go to the project root by default.
  if (!saved.settingsVersion && saved.binName === 'Pinterest') saved.binName = '';
  return Object.assign({}, DEFAULTS, saved, { settingsVersion: 2 });
}

function save(settings) {
  fs.mkdirSync(DIR, { recursive: true });
  fs.writeFileSync(FILE, JSON.stringify(settings, null, 2));
  return settings;
}

module.exports = { load: load, save: save, DEFAULTS: DEFAULTS, FILE: FILE };
