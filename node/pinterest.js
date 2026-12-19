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

  return {
    id: String(p.id),
    title: (p.grid_title || p.title || p.seo_alt_text || p.auto_alt_text || '').trim(),
    kind: video ? 'video' : 'image',
    thumb: thumb,
    color: p.dominant_color || '#333',
    aspect: img['236x'] && img['236x'].width ? img['236x'].height / img['236x'].width : 1,
    image: orig,
    video: video,
    // Stable file key: the media hash, so the same pin is never downloaded twice.
    fileKey: video ? video.key : basename(orig),
  };
}

// type: 'all' | 'video' | 'image'. Returns { pins, bookmark } — pass bookmark back for the next page.
async function search(query, type, bookmark) {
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

  let next = rr.bookmark || null;
  if (!next && json.resource && json.resource.options && json.resource.options.bookmarks) {
    next = json.resource.options.bookmarks[0];
  }
  if (next === '-end-') next = null;
  return { pins: pins, bookmark: next };
}

module.exports = { search: search, normalize: normalize };
