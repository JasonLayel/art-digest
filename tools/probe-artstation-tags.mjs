#!/usr/bin/env node
/**
 * Can an ArtStation pick be given something to match on?
 *
 * ArtStation items reach the digest with no tags and the context "Trending",
 * which the profile refuses to learn because it is a source label. Title and
 * artist are all that is left, so across 30 days of archive ArtStation scored
 * a mean affinity of 0.051 and NOTHING above 0.5, while Danbooru — 22.9 tags
 * a piece — scored 0.585. The score was reading how much text an item carries,
 * not how much it is liked, and ArtStation is the site this digest is for.
 *
 * So: does the trending listing already carry taggable fields we discard, and
 * does the per-project endpoint serve tags to someone it does not recognise?
 * Reports key names and counts, never anybody's personal data.
 */

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';
const HEADERS = {
  'User-Agent': UA,
  Accept: 'application/json, text/plain, */*',
  'Accept-Language': 'en-US,en;q=0.9',
  Referer: 'https://www.artstation.com/',
  'X-Requested-With': 'XMLHttpRequest',
};

const TRENDING =
  'https://www.artstation.com/api/v2/community/explore/projects/trending.json?page=1&dimension=all&per_page=50';

async function get(label, url) {
  try {
    const res = await fetch(url, { headers: HEADERS });
    const text = await res.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {
      /* not JSON */
    }
    console.log(`${label}: HTTP ${res.status} ${res.headers.get('content-type') || ''} ${text.length}b`);
    return { ok: res.ok, json, status: res.status };
  } catch (err) {
    console.log(`${label}: threw ${err.message}`);
    return { ok: false, json: null, status: 0 };
  }
}

/** Fields that could carry subject vocabulary, and what each holds. */
const TAGGY = ['tags', 'categories', 'medium', 'mediums', 'software_items', 'tag_list', 'keywords', 'subject_matter'];

const describe = (obj, label) => {
  if (!obj || typeof obj !== 'object') return;
  const present = TAGGY.filter((k) => k in obj);
  console.log(`  ${label}: taggable fields present: ${present.length ? present.join(', ') : 'NONE'}`);
  for (const key of present) {
    const v = obj[key];
    if (Array.isArray(v)) {
      const names = v
        .map((e) => (typeof e === 'string' ? e : e?.name || e?.title || ''))
        .filter(Boolean);
      console.log(`    ${key}: ${v.length} entries${names.length ? ` -> ${names.slice(0, 8).join(', ')}` : ' (no name field)'}`);
    } else {
      console.log(`    ${key}: ${JSON.stringify(v)?.slice(0, 80)}`);
    }
  }
};

const main = async () => {
  console.log('== 1. does the trending listing already carry tags we throw away?');
  const trending = await get('trending', TRENDING);
  const rows = trending.json?.data ?? trending.json?.projects ?? [];
  console.log(`  rows: ${rows.length}`);
  if (rows[0]) {
    console.log(`  all keys on a row: ${Object.keys(rows[0]).sort().join(', ')}`);
    describe(rows[0], 'row 0');
    const withTags = rows.filter((r) => TAGGY.some((k) => Array.isArray(r?.[k]) && r[k].length)).length;
    console.log(`  rows carrying any non-empty taggable array: ${withTags}/${rows.length}`);
  }

  console.log('\n== 2. does the per-project endpoint serve tags to a stranger?');
  const hashes = rows
    .map((r) => r?.hash_id || r?.hashId || r?.id)
    .filter(Boolean)
    .slice(0, 3);
  if (!hashes.length) console.log('  no hashes to try (listing failed)');
  for (const hash of hashes) {
    const one = await get(`  project ${hash}`, `https://www.artstation.com/projects/${hash}.json`);
    if (one.json) {
      describe(one.json, `project ${hash}`);
      console.log(`    (keys: ${Object.keys(one.json).sort().slice(0, 30).join(', ')})`);
    }
    await new Promise((r) => setTimeout(r, 1500));
  }

  console.log('\n== verdict');
  console.log('  Fields found above are what an ArtStation pick could be scored on.');
  console.log('  Nothing found in 1 and a refusal in 2 means the data is simply not');
  console.log('  served, and the fix has to be on the scoring side instead.');
};

main().catch((err) => {
  console.error(err.message);
  process.exitCode = 1;
});
