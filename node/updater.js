'use strict';
// Self-update from GitHub Releases. Each release carries PinterestDownloader-vX.Y.Z.zip
// (built by .github/workflows/release.yml). Installing = unzip over the extension folder.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const http = require('./http');

function installedVersion(extRoot) {
  const xml = fs.readFileSync(path.join(extRoot, 'CSXS', 'manifest.xml'), 'utf8');
  const m = xml.match(/ExtensionBundleVersion="([^"]+)"/);
  return m ? m[1] : '0.0.0';
}

function repoOf(extRoot) {
  try {
    return JSON.parse(fs.readFileSync(path.join(extRoot, 'config.json'), 'utf8')).githubRepo;
  } catch (e) {
    return null;
  }
}

// Numeric semver compare: >0 if a is newer than b.
function compare(a, b) {
  const pa = String(a).replace(/^v/, '').split(/[.-]/).map(function (x) { return parseInt(x, 10) || 0; });
  const pb = String(b).replace(/^v/, '').split(/[.-]/).map(function (x) { return parseInt(x, 10) || 0; });
  for (let i = 0; i < 3; i++) {
    if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) - (pb[i] || 0);
  }
  return 0;
}

async function check(extRoot) {
  const repo = repoOf(extRoot);
  if (!repo) throw new Error('No githubRepo set in config.json');
  const rel = await http.getJSON('https://api.github.com/repos/' + repo + '/releases/latest', {
    Accept: 'application/vnd.github+json',
  });
  const assets = rel.assets || [];
  const asset = assets.find(function (a) { return /^PinterestDownloader.*\.zip$/i.test(a.name); }) ||
    assets.find(function (a) { return /\.zip$/i.test(a.name); });
  const current = installedVersion(extRoot);
  const latest = String(rel.tag_name || '').replace(/^v/, '');
  return {
    current: current,
    latest: latest,
    available: !!asset && compare(latest, current) > 0,
    notes: rel.body || '',
    url: rel.html_url,
    assetUrl: asset ? asset.browser_download_url : null,
  };
}

function run(cmd, args) {
  return new Promise(function (resolve, reject) {
    execFile(cmd, args, { windowsHide: true, maxBuffer: 1 << 20 }, function (err, stdout, stderr) {
      if (err) reject(new Error((stderr || err.message).toString().trim()));
      else resolve(stdout);
    });
  });
}

function extract(zip, dest) {
  if (process.platform === 'win32') {
    const q = function (s) { return "'" + s.replace(/'/g, "''") + "'"; };
    return run('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command',
      'Expand-Archive -LiteralPath ' + q(zip) + ' -DestinationPath ' + q(dest) + ' -Force']);
  }
  return run('unzip', ['-oq', zip, '-d', dest]);
}

function findRoot(dir) {
  if (fs.existsSync(path.join(dir, 'CSXS', 'manifest.xml'))) return dir;
  const subs = fs.readdirSync(dir).map(function (f) { return path.join(dir, f); })
    .filter(function (p) { return fs.statSync(p).isDirectory(); });
  for (let i = 0; i < subs.length; i++) {
    if (fs.existsSync(path.join(subs[i], 'CSXS', 'manifest.xml'))) return subs[i];
  }
  return null;
}

function copyDir(src, dest) {
  fs.mkdirSync(dest, { recursive: true });
  fs.readdirSync(src).forEach(function (name) {
    const s = path.join(src, name);
    const d = path.join(dest, name);
    if (fs.statSync(s).isDirectory()) copyDir(s, d);
    else fs.copyFileSync(s, d);
  });
}

function rmrf(p) {
  try { fs.rmSync(p, { recursive: true, force: true }); } catch (e) {}
}

// onProgress(0..1) covers the download; extraction/copy are quick.
async function install(info, extRoot, onProgress) {
  if (!info.assetUrl) throw new Error('This release has no .zip attached');
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'pdl-update-'));
  try {
    const zip = path.join(work, 'update.zip');
    await http.download(info.assetUrl, zip, function (got, total) {
      if (total && onProgress) onProgress(got / total);
    });
    const out = path.join(work, 'x');
    await extract(zip, out);
    const root = findRoot(out);
    if (!root) throw new Error('The release zip does not contain the extension');
    // Sanity check before touching the live install.
    const newVersion = installedVersion(root);
    copyDir(root, extRoot);
    return newVersion;
  } finally {
    rmrf(work);
  }
}

module.exports = { check: check, install: install, installedVersion: installedVersion, compare: compare };
