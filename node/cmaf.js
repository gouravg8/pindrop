'use strict';
// Turns a Pinterest HLS stream into a normal MP4 without ffmpeg.
//
// Pinterest streams are CMAF: the whole video is one fragmented-MP4 file (.cmfv) and the
// audio another (.cmfa); the playlists just point at byte ranges inside them. We download
// both files and rewrite them as one progressive MP4 (ftyp + moov + mdat, "fast start"),
// copying the coded samples untouched. No re-encoding, so it is fast and lossless.
const http = require('./http');

// ---------- HLS playlists ----------

function resolveUrl(base, ref) {
  return new URL(ref, base).toString();
}

function attr(line, name) {
  const m = line.match(new RegExp(name + '=("([^"]*)"|[^,]*)'));
  return m ? (m[2] !== undefined ? m[2] : m[1]) : null;
}

// Returns the list of byte pieces making up one rendition: [{ url, start, length }], where
// start/length are null for "the whole file".
function piecesOf(playlistText, playlistUrl) {
  const lines = playlistText.split(/\r?\n/);
  const pieces = [];
  let pendingRange = null;
  let lastEnd = {};
  function range(spec, url) {
    if (!spec) return { start: null, length: null };
    const parts = spec.split('@');
    const length = parseInt(parts[0], 10);
    const start = parts[1] !== undefined ? parseInt(parts[1], 10) : (lastEnd[url] || 0);
    lastEnd[url] = start + length;
    return { start: start, length: length };
  }
  let hasMap = false;
  lines.forEach(function (line) {
    if (line.indexOf('#EXT-X-MAP:') === 0) {
      hasMap = true;
      const url = resolveUrl(playlistUrl, attr(line, 'URI'));
      pieces.push(Object.assign({ url: url }, range(attr(line, 'BYTERANGE'), url)));
    } else if (line.indexOf('#EXT-X-BYTERANGE:') === 0) {
      pendingRange = line.slice('#EXT-X-BYTERANGE:'.length).trim();
    } else if (line && line[0] !== '#') {
      const url = resolveUrl(playlistUrl, line.trim());
      pieces.push(Object.assign({ url: url }, range(pendingRange, url)));
      pendingRange = null;
    }
  });
  if (!hasMap) throw new Error('Unsupported stream format (no fMP4 init segment)');
  return pieces;
}

async function resolveStream(masterUrl) {
  const master = await http.getText(masterUrl);
  const lines = master.split(/\r?\n/);
  let best = null;
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].indexOf('#EXT-X-STREAM-INF:') !== 0) continue;
    const res = attr(lines[i], 'RESOLUTION') || '0x0';
    const wh = res.split('x').map(Number);
    const bw = parseInt(attr(lines[i], 'BANDWIDTH') || '0', 10);
    let uri = null;
    for (let j = i + 1; j < lines.length; j++) {
      if (lines[j] && lines[j][0] !== '#') { uri = lines[j].trim(); break; }
    }
    const score = wh[0] * wh[1] * 1e4 + bw / 1e3;
    if (uri && (!best || score > best.score)) best = { score: score, uri: uri, audioGroup: attr(lines[i], 'AUDIO') };
  }
  if (!best) throw new Error('No video found in stream');
  const videoUrl = resolveUrl(masterUrl, best.uri);
  const video = piecesOf(await http.getText(videoUrl), videoUrl);

  let audio = null;
  const audioLine = lines.find(function (l) {
    return l.indexOf('#EXT-X-MEDIA:') === 0 && attr(l, 'TYPE') === 'AUDIO' && attr(l, 'URI') &&
      (!best.audioGroup || attr(l, 'GROUP-ID') === best.audioGroup);
  });
  if (audioLine) {
    const audioUrl = resolveUrl(masterUrl, attr(audioLine, 'URI'));
    audio = piecesOf(await http.getText(audioUrl), audioUrl);
  }
  return { video: video, audio: audio };
}

// Downloads one rendition into a Buffer. When every piece lives in the same file (the usual
// Pinterest layout) the file is fetched once in full instead of piece by piece.
async function fetchPieces(pieces, onBytes) {
  const urls = Array.from(new Set(pieces.map(function (p) { return p.url; })));
  if (urls.length === 1) return fetchBuffer(urls[0], null, onBytes);
  const parts = [];
  for (let i = 0; i < pieces.length; i++) {
    const p = pieces[i];
    const hdr = p.start !== null ? { Range: 'bytes=' + p.start + '-' + (p.start + p.length - 1) } : null;
    parts.push(await fetchBuffer(p.url, hdr, onBytes));
  }
  return Buffer.concat(parts);
}

async function fetchBuffer(url, headers, onBytes) {
  const res = await http.open(url, Object.assign({ Referer: 'https://www.pinterest.com/' }, headers || {}));
  const total = parseInt(res.headers['content-length'] || '0', 10);
  return new Promise(function (resolve, reject) {
    const chunks = [];
    let got = 0;
    res.on('data', function (c) { chunks.push(c); got += c.length; if (onBytes) onBytes(c.length, total); });
    res.on('end', function () {
      if (total && got < total) reject(new Error('Download was cut off'));
      else resolve(Buffer.concat(chunks));
    });
    res.on('error', reject);
  });
}

// ---------- MP4 reading ----------

const CONTAINERS = { moov: 1, trak: 1, mdia: 1, minf: 1, stbl: 1, mvex: 1, moof: 1, traf: 1, edts: 1 };

function readBoxes(buf, start, end) {
  const out = [];
  let o = start;
  while (o + 8 <= end) {
    let size = buf.readUInt32BE(o);
    const type = buf.toString('latin1', o + 4, o + 8);
    let hdr = 8;
    if (size === 1) { size = Number(buf.readBigUInt64BE(o + 8)); hdr = 16; }
    else if (size === 0) size = end - o;
    if (size < hdr || o + size > end) break;
    out.push({ type: type, start: o, end: o + size, body: o + hdr });
    o += size;
  }
  return out;
}

function child(buf, box, type) {
  if (!CONTAINERS[box.type]) return null;
  return readBoxes(buf, box.body, box.end).find(function (b) { return b.type === type; }) || null;
}

function children(buf, box) {
  return readBoxes(buf, box.body, box.end);
}

function raw(buf, box) {
  return buf.slice(box.start, box.end);
}

function parseTrack(buf) {
  const top = readBoxes(buf, 0, buf.length);
  const moov = top.find(function (b) { return b.type === 'moov'; });
  if (!moov) throw new Error('Stream has no moov box');
  const trak = child(buf, moov, 'trak');
  const tkhd = child(buf, trak, 'tkhd');
  const mdia = child(buf, trak, 'mdia');
  const mdhd = child(buf, mdia, 'mdhd');
  const hdlr = child(buf, mdia, 'hdlr');
  const minf = child(buf, mdia, 'minf');
  const stbl = child(buf, minf, 'stbl');
  const stsd = child(buf, stbl, 'stsd');

  const mdhdV = buf[mdhd.body];
  const timescale = buf.readUInt32BE(mdhd.body + (mdhdV === 1 ? 20 : 12));
  const language = buf.readUInt16BE(mdhd.body + (mdhdV === 1 ? 32 : 20));
  const handler = buf.toString('latin1', hdlr.body + 8, hdlr.body + 12);

  // Width/height are the last 8 bytes of tkhd in both versions.
  const width = buf.readUInt32BE(tkhd.end - 8);
  const height = buf.readUInt32BE(tkhd.end - 4);

  // Edit list: media_time is the composition offset we must keep (B-frames / audio priming).
  let mediaTime = 0;
  const edts = child(buf, trak, 'edts');
  const elst = edts && child(buf, edts, 'elst');
  if (elst) {
    const v = buf[elst.body];
    const n = buf.readUInt32BE(elst.body + 4);
    let p = elst.body + 8;
    for (let i = 0; i < n; i++) {
      const mt = v === 1 ? Number(buf.readBigInt64BE(p + 8)) : buf.readInt32BE(p + 4);
      p += v === 1 ? 20 : 12;
      if (mt >= 0) { mediaTime = mt; break; }
    }
  }

  let trex = { duration: 0, size: 0, flags: 0 };
  const mvex = child(buf, moov, 'mvex');
  const trexBox = mvex && child(buf, mvex, 'trex');
  if (trexBox) {
    trex = {
      duration: buf.readUInt32BE(trexBox.body + 12),
      size: buf.readUInt32BE(trexBox.body + 16),
      flags: buf.readUInt32BE(trexBox.body + 20),
    };
  }

  const minfKeep = children(buf, minf).filter(function (b) { return b.type !== 'stbl'; })
    .map(function (b) { return raw(buf, b); });

  const track = {
    buf: buf, handler: handler, timescale: timescale, language: language, width: width, height: height,
    mediaTime: mediaTime, hdlr: raw(buf, hdlr), stsd: raw(buf, stsd), minfKeep: minfKeep,
    samples: [], chunks: [],
  };
  parseFragments(buf, top, trex, track);
  if (!track.samples.length) throw new Error('Stream has no samples');
  return track;
}

function parseFragments(buf, top, trex, track) {
  let time = null;
  top.forEach(function (moof) {
    if (moof.type !== 'moof') return;
    children(buf, moof).forEach(function (traf) {
      if (traf.type !== 'traf') return;
      const tfhd = child(buf, traf, 'tfhd');
      const tf = buf.readUIntBE(tfhd.body + 1, 3);
      let p = tfhd.body + 8;
      let base = moof.start;
      if (tf & 0x1) { base = Number(buf.readBigUInt64BE(p)); p += 8; }
      if (tf & 0x2) p += 4;
      let defDur = trex.duration;
      let defSize = trex.size;
      let defFlags = trex.flags;
      if (tf & 0x8) { defDur = buf.readUInt32BE(p); p += 4; }
      if (tf & 0x10) { defSize = buf.readUInt32BE(p); p += 4; }
      if (tf & 0x20) { defFlags = buf.readUInt32BE(p); p += 4; }

      const tfdt = child(buf, traf, 'tfdt');
      if (tfdt && time === null) {
        time = buf[tfdt.body] === 1 ? Number(buf.readBigUInt64BE(tfdt.body + 4)) : buf.readUInt32BE(tfdt.body + 4);
      }
      if (time === null) time = 0;

      let cursor = base;
      children(buf, traf).forEach(function (trun) {
        if (trun.type !== 'trun') return;
        const v = buf[trun.body];
        const f = buf.readUIntBE(trun.body + 1, 3);
        const count = buf.readUInt32BE(trun.body + 4);
        let q = trun.body + 8;
        if (f & 0x1) { cursor = base + buf.readInt32BE(q); q += 4; }
        let firstFlags = null;
        if (f & 0x4) { firstFlags = buf.readUInt32BE(q); q += 4; }
        const chunk = { first: track.samples.length, count: count, time: time };
        for (let i = 0; i < count; i++) {
          let dur = defDur;
          let size = defSize;
          let flags = i === 0 && firstFlags !== null ? firstFlags : defFlags;
          let cto = 0;
          if (f & 0x100) { dur = buf.readUInt32BE(q); q += 4; }
          if (f & 0x200) { size = buf.readUInt32BE(q); q += 4; }
          if (f & 0x400) { flags = buf.readUInt32BE(q); q += 4; }
          if (f & 0x800) { cto = v === 1 ? buf.readInt32BE(q) : buf.readUInt32BE(q); q += 4; }
          if (cursor + size > buf.length) throw new Error('Stream data is truncated');
          track.samples.push({ offset: cursor, size: size, duration: dur, sync: !(flags & 0x10000), cto: cto });
          cursor += size;
          time += dur;
        }
        if (count) track.chunks.push(chunk);
      });
    });
  });
}

// ---------- MP4 writing ----------

function u8(n) { const b = Buffer.alloc(1); b.writeUInt8(n); return b; }
function u16(n) { const b = Buffer.alloc(2); b.writeUInt16BE(n); return b; }
function u32(n) { const b = Buffer.alloc(4); b.writeUInt32BE(n >>> 0); return b; }
function i32(n) { const b = Buffer.alloc(4); b.writeInt32BE(n); return b; }
function u64(n) { const b = Buffer.alloc(8); b.writeBigUInt64BE(BigInt(n)); return b; }

function box(type) {
  const parts = Array.prototype.slice.call(arguments, 1);
  const body = Buffer.concat(parts);
  return Buffer.concat([u32(body.length + 8), Buffer.from(type, 'latin1'), body]);
}

function fullBox(type, version, flags) {
  const head = Buffer.from([version, (flags >> 16) & 255, (flags >> 8) & 255, flags & 255]);
  return box.apply(null, [type, head].concat(Array.prototype.slice.call(arguments, 3)));
}

const MATRIX = Buffer.concat([u32(0x10000), u32(0), u32(0), u32(0), u32(0x10000), u32(0), u32(0), u32(0), u32(0x40000000)]);

function sttsBox(samples) {
  const runs = [];
  samples.forEach(function (s) {
    const last = runs[runs.length - 1];
    if (last && last[1] === s.duration) last[0]++;
    else runs.push([1, s.duration]);
  });
  return fullBox('stts', 0, 0, u32(runs.length), Buffer.concat(runs.map(function (r) { return Buffer.concat([u32(r[0]), u32(r[1])]); })));
}

function cttsBox(samples) {
  if (!samples.some(function (s) { return s.cto !== 0; })) return null;
  const negative = samples.some(function (s) { return s.cto < 0; });
  const runs = [];
  samples.forEach(function (s) {
    const last = runs[runs.length - 1];
    if (last && last[1] === s.cto) last[0]++;
    else runs.push([1, s.cto]);
  });
  return fullBox('ctts', negative ? 1 : 0, 0, u32(runs.length),
    Buffer.concat(runs.map(function (r) { return Buffer.concat([u32(r[0]), negative ? i32(r[1]) : u32(r[1])]); })));
}

function stssBox(samples) {
  const idx = [];
  samples.forEach(function (s, i) { if (s.sync) idx.push(i + 1); });
  if (idx.length === samples.length) return null; // every sample is a sync sample
  return fullBox('stss', 0, 0, u32(idx.length), Buffer.concat(idx.map(u32)));
}

function stscBox(chunks) {
  const runs = [];
  chunks.forEach(function (c, i) {
    const last = runs[runs.length - 1];
    if (!last || last[1] !== c.count) runs.push([i + 1, c.count]);
  });
  return fullBox('stsc', 0, 0, u32(runs.length),
    Buffer.concat(runs.map(function (r) { return Buffer.concat([u32(r[0]), u32(r[1]), u32(1)]); })));
}

function stszBox(samples) {
  return fullBox('stsz', 0, 0, u32(0), u32(samples.length), Buffer.concat(samples.map(function (s) { return u32(s.size); })));
}

function chunkOffsetBox(offsets, wide) {
  return wide
    ? fullBox('co64', 0, 0, u32(offsets.length), Buffer.concat(offsets.map(u64)))
    : fullBox('stco', 0, 0, u32(offsets.length), Buffer.concat(offsets.map(u32)));
}

const MOVIE_TS = 1000;

function trakBox(t, id, offsets, wide) {
  const mediaDur = t.samples.reduce(function (a, s) { return a + s.duration; }, 0);
  const isAudio = t.handler === 'soun';
  // Edit list starts presentation at mediaTime. For audio that skips encoder priming, so the
  // visible length shrinks; for video it offsets B-frame reordering and the length is unchanged.
  const shown = isAudio ? Math.max(0, mediaDur - t.mediaTime) : mediaDur;
  const movieDur = Math.round(shown * MOVIE_TS / t.timescale);
  t.movieDuration = movieDur;

  const tkhd = fullBox('tkhd', 0, 3, u32(0), u32(0), u32(id), u32(0), u32(movieDur), Buffer.alloc(8),
    u16(0), u16(isAudio ? 1 : 0), u16(isAudio ? 0x0100 : 0), u16(0), MATRIX, u32(t.width), u32(t.height));
  const elst = t.mediaTime > 0
    ? box('edts', fullBox('elst', 0, 0, u32(1), u32(movieDur), i32(t.mediaTime), u16(1), u16(0)))
    : Buffer.alloc(0);
  const mdhd = fullBox('mdhd', 0, 0, u32(0), u32(0), u32(t.timescale), u32(mediaDur), u16(t.language), u16(0));
  const stblParts = [t.stsd, sttsBox(t.samples), cttsBox(t.samples), stssBox(t.samples),
    stscBox(t.chunks), stszBox(t.samples), chunkOffsetBox(offsets, wide)].filter(Boolean);
  const minf = box.apply(null, ['minf'].concat(t.minfKeep, [box.apply(null, ['stbl'].concat(stblParts))]));
  return box('trak', tkhd, elst, box('mdia', mdhd, t.hdlr, minf));
}

// tracks: parsed tracks (video first). Returns a Buffer holding a progressive MP4.
function writeMp4(tracks) {
  // Interleave chunks from all tracks by start time so playback reads sequentially.
  const order = [];
  tracks.forEach(function (t, ti) {
    t.chunks.forEach(function (c, ci) { order.push({ ti: ti, ci: ci, at: c.time / t.timescale }); });
  });
  order.sort(function (a, b) { return a.at - b.at || a.ti - b.ti; });

  const relOffsets = tracks.map(function () { return []; });
  let mdatSize = 0;
  order.forEach(function (o) {
    const t = tracks[o.ti];
    const c = t.chunks[o.ci];
    relOffsets[o.ti][o.ci] = mdatSize;
    for (let i = c.first; i < c.first + c.count; i++) mdatSize += t.samples[i].size;
  });
  const wide = mdatSize > 0xfffffff0;

  const ftyp = box('ftyp', Buffer.from('isom', 'latin1'), u32(0x200), Buffer.from('isomiso2avc1mp41', 'latin1'));
  const mdatHeader = wide ? 16 : 8;

  function buildMoov(base) {
    const traks = tracks.map(function (t, i) {
      return trakBox(t, i + 1, relOffsets[i].map(function (r) { return base + r; }), wide);
    });
    const duration = Math.max.apply(null, tracks.map(function (t) { return t.movieDuration; }));
    const mvhd = fullBox('mvhd', 0, 0, u32(0), u32(0), u32(MOVIE_TS), u32(duration), u32(0x10000), u16(0x100),
      Buffer.alloc(10), MATRIX, Buffer.alloc(24), u32(tracks.length + 1));
    return box.apply(null, ['moov', mvhd].concat(traks));
  }

  // moov size doesn't depend on the offset values, so build once to measure, then for real.
  const moovSize = buildMoov(0).length;
  const moov = buildMoov(ftyp.length + moovSize + mdatHeader);

  const mdatHead = wide
    ? Buffer.concat([u32(1), Buffer.from('mdat', 'latin1'), u64(mdatSize + 16)])
    : Buffer.concat([u32(mdatSize + 8), Buffer.from('mdat', 'latin1')]);
  const out = Buffer.allocUnsafe(ftyp.length + moov.length + mdatHead.length + mdatSize);
  let w = 0;
  [ftyp, moov, mdatHead].forEach(function (b) { b.copy(out, w); w += b.length; });
  order.forEach(function (o) {
    const t = tracks[o.ti];
    const c = t.chunks[o.ci];
    for (let i = c.first; i < c.first + c.count; i++) {
      const s = t.samples[i];
      t.buf.copy(out, w, s.offset, s.offset + s.size);
      w += s.size;
    }
  });
  return out;
}

function remux(videoBuf, audioBuf) {
  const tracks = [parseTrack(videoBuf)];
  if (audioBuf) tracks.push(parseTrack(audioBuf));
  return writeMp4(tracks);
}

// Downloads the stream at masterUrl and returns a progressive MP4 Buffer.
// onProgress(0..1) is approximate: video and audio sizes are only known once each starts.
async function downloadHls(masterUrl, onProgress) {
  const stream = await resolveStream(masterUrl);
  const totals = { video: 0, audio: 0 };
  const got = { video: 0, audio: 0 };
  function tracker(kind) {
    return function (n, total) {
      if (total && !totals[kind]) totals[kind] = total;
      got[kind] += n;
      const t = (totals.video || 1) + (stream.audio ? (totals.audio || (totals.video || 1) * 0.15) : 0);
      if (onProgress) onProgress(Math.min(0.98, (got.video + got.audio) / t));
    };
  }
  const bufs = await Promise.all([
    fetchPieces(stream.video, tracker('video')),
    stream.audio ? fetchPieces(stream.audio, tracker('audio')) : Promise.resolve(null),
  ]);
  return remux(bufs[0], bufs[1]);
}

module.exports = { downloadHls: downloadHls, remux: remux, resolveStream: resolveStream };
