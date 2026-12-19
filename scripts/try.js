// Run the Node side outside Premiere: node scripts/try.js "query" [all|video|image] [outDir]
// Searches, prints results, and downloads the first result into outDir.
const path = require('path');
const os = require('os');
const pinterest = require('../node/pinterest');
const { createDownloader } = require('../node/downloader');

(async function () {
  const query = process.argv[2] || 'cinematic city night';
  const type = process.argv[3] || 'all';
  const out = process.argv[4] || path.join(os.tmpdir(), 'pdl-try');
  const page1 = await pinterest.search(query, type);
  console.log(`page 1: ${page1.pins.length} pins, bookmark: ${page1.bookmark ? 'yes' : 'no'}`);
  page1.pins.slice(0, 5).forEach((p) => console.log(` ${p.kind.padEnd(5)} ${p.fileKey} ${p.title.slice(0, 40)}`));
  if (page1.bookmark) {
    const page2 = await pinterest.search(query, type, page1.bookmark);
    console.log(`page 2: ${page2.pins.length} pins`);
  }
  const pin = page1.pins[0];
  if (!pin) return;
  const dl = createDownloader(() => ({ downloadDir: out, ffmpegPath: '' }), path.join(__dirname, '..'));
  let last = -1;
  const file = await dl.ensure(pin, (f) => {
    const pct = Math.floor(f * 10) * 10;
    if (pct !== last) { last = pct; process.stdout.write(pct + '% '); }
  });
  console.log('\nsaved', file);
  console.log('second call (cached):', await dl.ensure(pin));
  console.log('stats', dl.stats());
})().catch((e) => { console.error('FAILED', e); process.exit(1); });
