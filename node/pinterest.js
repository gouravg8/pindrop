'use strict';
// Pinterest search through the same internal endpoint the website uses.
// This is unofficial: if Pinterest changes it, only this file needs fixing.
const { getJSON } = require('./http');

const BASE = 'https://www.pinterest.com/resource/BaseSearchResource/get/';

function firstVideoList(p) {
  if (p.videos && p.videos.video_list) return p.videos.video_list;
  // Idea/story pins keep their video inside story_pin_data pages.
  const pages = (p.story_pin_data && p.story_pin_data.pages) || [];
  for (let i = 0; i < pages.length; i++) {
    const blocks = pages[i].blocks || [];
    for (let j = 0; j < blocks.length; j++) {
      const v = blocks[j].video;
      if (v && v.video_list) return v.video_list;
    }
  }
  return null;
}

function basename(url) {
  return url.split('?')[0].split('/').pop().replace(/\.[a-z0-9]+$/i, '');
}

// Who to credit. native_creator is the uploader when Pinterest knows it; otherwise the
// pinner (often a re-poster). p.link, when present, points at the original post.
function creditOf(p) {
  const person = p.native_creator || p.pinner || null;
  let source = typeof p.link === 'string' && /^https?:\/\//.test(p.link) ? p.link : null;
  if (source && /(^|\.)pinterest\.[a-z.]+\//i.test(source.replace(/^https?:\/\//, ''))) source = null;
  const username = person && person.username ? person.username : null;
  return {
    name: person ? (person.full_name || person.username || '').trim() : '',
    username: username,
    profileUrl: username ? 'https://www.pinterest.com/' + encodeURIComponent(username) + '/' : null,
    source: source,
  };
}

// One line, ready to paste into a video description.
function creditText(c) {
  const parts = [];
  if (c.name || c.profileUrl) {
    parts.push('Credit: ' + [c.name, c.profileUrl].filter(Boolean).join(' – '));
  }
  if (c.source) parts.push('Original: ' + c.source);
  return parts.length ? parts.join(' | ') : 'Credit: Pinterest (creator unknown)';
}

function normalize(p) {
  if (!p || p.type !== 'pin' || !p.images) return null;
  const img = p.images;
  const thumb = (img['474x'] || img['236x'] || img['736x'] || img.orig || {}).url;
  const orig = (img.orig || img['736x'] || {}).url;
  if (!thumb || !orig) return null;

  const list = firstVideoList(p);
  let video = null;
  if (list) {
    const variants = Object.keys(list).map(function (k) { return Object.assign({ key: k }, list[k]); });
    const mp4s = variants.filter(function (v) { return /\.mp4(\?|$)/.test(v.url); })
      .sort(function (a, b) { return (b.width || 0) - (a.width || 0); });
    const hls = variants.find(function (v) { return /\.m3u8(\?|$)/.test(v.url); });
    const ref = mp4s[0] || hls || variants[0];
    if (ref) {
      const candidates = mp4s.map(function (v) { return v.url; });
      // Pinterest serves a 720p MP4 next to every HLS stream: .../hls/ab/cd/ef/<hash>.m3u8
      // becomes .../720p/ab/cd/ef/<hash>.mp4
      if (hls) {
        const guess = hls.url.replace('/hls/', '/720p/').replace(/\.m3u8(\?.*)?$/, '.mp4');
        if (candidates.indexOf(guess) === -1) candidates.push(guess);
      }
      video = {
        mp4: candidates,
        hls: hls ? hls.url : null,
        width: ref.width || 0,
        height: ref.height || 0,
        duration: Math.round((ref.duration || 0) / 1000),
        key: basename(ref.url),
      };
    }
  }

  // Orientation from the real media size: video dimensions, else the original image.
  const w = (video && video.width) || (img.orig && img.orig.width) || 0;
  const h = (video && video.height) || (img.orig && img.orig.height) || 0;
  const ratio = w && h ? h / w : 1;
  const orientation = ratio < 0.95 ? 'horizontal' : ratio > 1.05 ? 'vertical' : 'square';

  return {
    id: String(p.id),
    title: (p.grid_title || p.title || p.seo_alt_text || p.auto_alt_text || '').trim(),
    kind: video ? 'video' : 'image',
    thumb: thumb,
    color: p.dominant_color || '#333',
    aspect: img['236x'] && img['236x'].width ? img['236x'].height / img['236x'].width : ratio,
    orientation: orientation,
    credit: creditOf(p),
    image: orig,
    video: video,
    // Stable file key: the media hash, so the same pin is never downloaded twice.
    fileKey: video ? video.key : basename(orig),
  };
}

// Most Pinterest results are vertical (about 9 in 10). Adding "horizontal" to the query
// makes 85-99% of results horizontal, so the strict filter below has plenty to keep.
const WIDE_WORDS = /\b(horizontal|landscape|widescreen|16[:x]9)\b/i;

function effectiveQuery(query, orientation) {
  if (orientation === 'horizontal' && !WIDE_WORDS.test(query)) return query + ' horizontal';
  return query;
}

// type: 'all' | 'video' | 'image'; orientation: 'any' | 'horizontal' | 'vertical'.
// Returns { pins, bookmark, scanned } — pass bookmark back for the next page.
async function search(query, type, bookmark, orientation) {
  query = effectiveQuery(query, orientation);
  const scope = type === 'video' ? 'videos' : 'pins';
  const options = { query: query, scope: scope, page_size: 25, redux_normalize_feed: true };
  if (bookmark) options.bookmarks = [bookmark];
  const sourceUrl = '/search/' + scope + '/?q=' + encodeURIComponent(query);
  const url = BASE + '?source_url=' + encodeURIComponent(sourceUrl) +
    '&data=' + encodeURIComponent(JSON.stringify({ options: options, context: {} }));

  const json = await getJSON(url, {
    'X-Requested-With': 'XMLHttpRequest',
    'X-Pinterest-PWS-Handler': 'www/search/[scope].js',
    'X-Pinterest-Source-Url': sourceUrl,
    Referer: 'https://www.pinterest.com/',
  });

  const rr = json && json.resource_response;
  if (!rr || rr.status === 'failure') {
    throw new Error((rr && rr.message) || 'Pinterest search failed');
  }
  const data = rr.data || {};
  const raw = Array.isArray(data) ? data : data.results || [];
  let pins = raw.map(normalize).filter(Boolean);
  if (type === 'video') pins = pins.filter(function (p) { return p.kind === 'video'; });
  if (type === 'image') pins = pins.filter(function (p) { return p.kind === 'image'; });
  if (orientation === 'horizontal' || orientation === 'vertical') {
    pins = pins.filter(function (p) { return p.orientation === orientation; });
  }

  let next = rr.bookmark || null;
  if (!next && json.resource && json.resource.options && json.resource.options.bookmarks) {
    next = json.resource.options.bookmarks[0];
  }
  if (next === '-end-') next = null;
  return { pins: pins, bookmark: next, scanned: raw.length };
}

module.exports = { search: search, normalize: normalize, creditText: creditText };
