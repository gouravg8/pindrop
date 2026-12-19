'use strict';
// Minimal HTTP helpers on Node's core modules (CEP ships an older Node without fetch).
const https = require('https');
const http = require('http');
const fs = require('fs');
const { URL } = require('url');

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

function open(url, headers, redirectsLeft) {
  if (redirectsLeft === undefined) redirectsLeft = 6;
  return new Promise(function (resolve, reject) {
    const u = new URL(url);
    const lib = u.protocol === 'http:' ? http : https;
    const req = lib.get(
      u,
      { headers: Object.assign({ 'User-Agent': UA, 'Accept-Encoding': 'identity' }, headers || {}), timeout: 30000 },
      function (res) {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          res.resume();
          if (redirectsLeft <= 0) return reject(new Error('Too many redirects'));
          return resolve(open(new URL(res.headers.location, u).toString(), headers, redirectsLeft - 1));
        }
        if (res.statusCode < 200 || res.statusCode >= 300) {
          res.resume();
          const err = new Error('HTTP ' + res.statusCode + ' for ' + u.hostname);
          err.status = res.statusCode;
          return reject(err);
        }
        resolve(res);
      }
    );
    req.on('timeout', function () { req.destroy(new Error('Request timed out')); });
    req.on('error', reject);
  });
}

async function getText(url, headers) {
  const res = await open(url, headers);
  return new Promise(function (resolve, reject) {
    const chunks = [];
    res.on('data', function (c) { chunks.push(c); });
    res.on('end', function () { resolve(Buffer.concat(chunks).toString('utf8')); });
    res.on('error', reject);
  });
}

async function getJSON(url, headers) {
  const text = await getText(url, Object.assign({ Accept: 'application/json' }, headers || {}));
  try {
    return JSON.parse(text);
  } catch (e) {
    throw new Error('Unexpected response (not JSON) from ' + new URL(url).hostname);
  }
}

// Streams url to dest via dest.part, renaming only on success, so a half-written
// file never looks complete. onProgress(received, total) — total may be 0 if unknown.
async function download(url, dest, onProgress, headers) {
  const res = await open(url, headers);
  const total = parseInt(res.headers['content-length'] || '0', 10);
  const part = dest + '.part';
  let received = 0;
  await new Promise(function (resolve, reject) {
    const out = fs.createWriteStream(part);
    res.on('data', function (c) {
      received += c.length;
      if (onProgress) onProgress(received, total);
    });
    res.on('error', function (e) { out.destroy(); reject(e); });
    out.on('error', reject);
    out.on('finish', resolve);
    res.pipe(out);
  }).catch(function (e) {
    try { fs.unlinkSync(part); } catch (_) {}
    throw e;
  });
  if (total && received < total) {
    try { fs.unlinkSync(part); } catch (_) {}
    throw new Error('Download was cut off');
  }
  fs.renameSync(part, dest);
  return dest;
}

async function head(url, headers) {
  try {
    const res = await open(url, headers);
    res.destroy();
    return true;
  } catch (e) {
    return false;
  }
}

module.exports = { UA: UA, open: open, getText: getText, getJSON: getJSON, download: download, head: head };
