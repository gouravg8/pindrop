'use strict';
// Downloads pins into the download folder. Files are named pin_<mediaHash>.<ext>, so a
// pin already on disk is reused instantly, and Clear Downloads only removes our own files.
const fs = require('fs');
const path = require('path');
const { spawn, execFileSync } = require('child_process');
const http = require('./http');
const cmaf = require('./cmaf');

const PREFIX = 'pin_';
const MAX_PARALLEL = 3;

function createDownloader(getSettings, extRoot) {
  const inflight = new Map(); // fileKey -> { promise, listeners:Set, progress }
  const queue = [];
  let running = 0;

  function dir() {
    const d = getSettings().downloadDir;
    fs.mkdirSync(d, { recursive: true });
    return d;
  }

  function extFor(pin) {
    if (pin.kind === 'video') return '.mp4';
    const m = pin.image.split('?')[0].match(/\.(jpe?g|png|gif|webp)$/i);
    return m ? '.' + m[1].toLowerCase() : '.jpg';
  }

  function targetPath(pin) {
    return path.join(dir(), PREFIX + pin.fileKey.replace(/[^a-z0-9_-]/gi, '') + extFor(pin));
  }

  function existing(pin) {
    const p = targetPath(pin);
    try {
      if (fs.statSync(p).size > 0) return p;
    } catch (e) {}
    return null;
  }

  function findFfmpeg() {
    const configured = getSettings().ffmpegPath;
    const bundled = path.join(extRoot, 'bin', process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg');
    const options = [configured, bundled].filter(Boolean);
    for (let i = 0; i < options.length; i++) if (fs.existsSync(options[i])) return options[i];
    try {
      execFileSync(process.platform === 'win32' ? 'where' : 'which', ['ffmpeg'], { stdio: 'ignore' });
      return 'ffmpeg';
    } catch (e) {
      return null;
    }
  }

  function ffmpegHls(src, dest, durationSec, onProgress) {
    const bin = findFfmpeg();
    if (!bin) {
      return Promise.reject(new Error(
        'Could not download this video. Installing ffmpeg (Settings) may help.'));
    }
    const part = dest + '.part.mp4';
    return new Promise(function (resolve, reject) {
      const p = spawn(bin, ['-y', '-loglevel', 'error', '-stats', '-user_agent', http.UA,
        '-i', src, '-c', 'copy', '-bsf:a', 'aac_adtstoasc', part], { windowsHide: true });
      let errText = '';
      p.stderr.on('data', function (d) {
        const s = d.toString();
        errText = (errText + s).slice(-2000);
        const m = s.match(/time=(\d+):(\d+):(\d+\.?\d*)/);
        if (m && durationSec) {
          const t = (+m[1]) * 3600 + (+m[2]) * 60 + parseFloat(m[3]);
          onProgress(Math.min(t / durationSec, 0.99));
        }
      });
      p.on('error', reject);
      p.on('close', function (code) {
        if (code === 0) {
          fs.renameSync(part, dest);
          resolve(dest);
        } else {
          try { fs.unlinkSync(part); } catch (e) {}
          reject(new Error('ffmpeg failed: ' + errText.trim().split('\n').pop()));
        }
      });
    });
  }

  async function fetchPin(pin, onProgress) {
    const dest = targetPath(pin);
    const report = function (got, total) { if (total) onProgress(got / total); };
    if (pin.kind === 'image') {
      try {
        return await http.download(pin.image, dest, report);
      } catch (e) {
        // A few originals 403; fall back to the largest resized version.
        return http.download(pin.image.replace('/originals/', '/736x/'), dest, report);
      }
    }
    // 1) A direct MP4, when Pinterest has one (about 1 in 3 videos).
    let lastErr = null;
    const mp4s = pin.video.mp4 || [];
    for (let i = 0; i < mp4s.length; i++) {
      try {
        return await http.download(mp4s[i], dest, report, { Referer: 'https://www.pinterest.com/' });
      } catch (e) {
        lastErr = e;
      }
    }
    if (!pin.video.hls) throw lastErr || new Error('No downloadable video found for this pin');
    // 2) The stream, rebuilt into a normal MP4 in JavaScript (no ffmpeg needed).
    try {
      const mp4 = await cmaf.downloadHls(pin.video.hls, onProgress);
      const part = dest + '.part';
      fs.writeFileSync(part, mp4);
      fs.renameSync(part, dest);
      return dest;
    } catch (e) {
      lastErr = e;
    }
    // 3) Last resort: ffmpeg, only if the user has it.
    if (findFfmpeg()) return ffmpegHls(pin.video.hls, dest, pin.video.duration, onProgress);
    throw new Error('Could not download this video: ' + lastErr.message);
  }

  function pump() {
    while (running < MAX_PARALLEL && queue.length) {
      const job = queue.shift();
      running++;
      job().finally(function () { running--; pump(); });
    }
  }

  // Returns a promise for the local file path. Concurrent calls for the same pin share
  // one download; onProgress(0..1) is called for every caller.
  function ensure(pin, onProgress) {
    const done = existing(pin);
    if (done) return Promise.resolve(done);

    let entry = inflight.get(pin.fileKey);
    if (!entry) {
      entry = { listeners: new Set(), progress: 0 };
      entry.promise = new Promise(function (resolve, reject) {
        queue.push(function () {
          return fetchPin(pin, function (f) {
            entry.progress = f;
            entry.listeners.forEach(function (l) { l(f); });
          }).then(resolve, reject);
        });
        pump();
      }).finally(function () { inflight.delete(pin.fileKey); });
      inflight.set(pin.fileKey, entry);
    }
    if (onProgress) {
      entry.listeners.add(onProgress);
      onProgress(entry.progress);
    }
    return entry.promise;
  }

  function stats() {
    let count = 0;
    let bytes = 0;
    let d;
    try { d = dir(); } catch (e) { return { count: 0, bytes: 0 }; }
    fs.readdirSync(d).forEach(function (f) {
      if (f.indexOf(PREFIX) !== 0) return;
      try { bytes += fs.statSync(path.join(d, f)).size; count++; } catch (e) {}
    });
    return { count: count, bytes: bytes };
  }

  // Deletes only files this plugin created (pin_*), never anything else in the folder.
  function clear() {
    const d = dir();
    let removed = 0;
    fs.readdirSync(d).forEach(function (f) {
      if (f.indexOf(PREFIX) !== 0) return;
      try { fs.unlinkSync(path.join(d, f)); removed++; } catch (e) {}
    });
    return removed;
  }

  return { ensure: ensure, existing: existing, stats: stats, clear: clear, dir: dir };
}

module.exports = { createDownloader: createDownloader };
