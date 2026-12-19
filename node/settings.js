'use strict';
// Settings live in %APPDATA%\PinterestDownloader\settings.json, outside the extension
// folder, so updates (which overwrite the extension folder) never reset them.
const fs = require('fs');
const os = require('os');
const path = require('path');

const appData = process.env.APPDATA || path.join(os.homedir(), '.config');
const DIR = path.join(appData, 'PinterestDownloader');
const FILE = path.join(DIR, 'settings.json');

const DEFAULTS = {
  downloadDir: path.join(os.homedir(), 'Downloads', 'PinterestDownloader'),
  placeMode: 'insert', // 'insert' (ripple) or 'overwrite' at the playhead
  binName: 'Pinterest',
  prefetchOnHover: true,
  ffmpegPath: '', // optional; only needed for videos without a direct MP4
  skippedVersion: '',
  lastType: 'all',
  lastOrientation: 'any',
};

function load() {
  try {
    return Object.assign({}, DEFAULTS, JSON.parse(fs.readFileSync(FILE, 'utf8')));
  } catch (e) {
    return Object.assign({}, DEFAULTS);
  }
}

function save(settings) {
  fs.mkdirSync(DIR, { recursive: true });
  fs.writeFileSync(FILE, JSON.stringify(settings, null, 2));
  return settings;
}

module.exports = { load: load, save: save, DEFAULTS: DEFAULTS, FILE: FILE };
