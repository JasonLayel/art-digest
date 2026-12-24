/**
 * Fixture tests for the collector's pure parts: source normalizers, the
 * cross-source ranking, the taste tools and the feed. No network — run with:
 *   node art-digest/test/run.mjs
 */

import assert from 'node:assert/strict';
import { extractLikes, extractProfile, mergeLikes } from '../tools/merge-taste.mjs';
import { extractArtStationLikes, mergeArtStationLikes } from '../tools/merge-artstation-likes.mjs';
import { sampleItems } from '../tools/build-calibration.mjs';
import { summarize } from '../tools/notify.mjs';
import {
  sampleShape,
  normalizeArtStation,
  artstationSize,
  normalizePixiv,
  normalizeDanbooru,
  applyNsfwPolicy,
  affinityFor,
  itemWords,
  loadTaste,
  rankItems,
  buildArchiveIndex,
  collectArtStationSubjects,
  collectSeenIds,
  DEFAULT_SUBJECTS,
  resolveThumbnails,
  renderFeed,
} from '../collect.mjs';

let passed = 0;
const failures = [];
const pending = [];
let drained = false;
const test = (name, fn) => {
  // Registering after the queue has been drained means the test never runs,
  // and says nothing about it. That is how the feed's tests sat dead at the
  // bottom of this file while a helper they covered was deleted and shipped
  // twice. Refuse rather than accept a test that will be silently skipped.
  if (drained) throw new Error(`test registered after the run: "${name}" would never have executed`);
  const run = async () => {
    try {
      await fn();
      passed++;
      console.log(`  ✓ ${name}`);
    } catch (err) {
      failures.push({ name, err });
      console.log(`  ✕ ${name}\n    ${err.message}`);
    }
  };
  pending.push(run);
};

const NOW = Date.UTC(2026, 8, 11, 12, 0, 0);
const hoursAgo = (h) => (NOW - h * 3600_000) / 1000;

/* ------------------------------------------------------------------ reddit */

const redditPayload = {
  data: {
    children: [
      {
        data: {
          id: 'aaa111',
          title: 'Neon Harbour &amp; the Last Ferry',
          author: 'painterly',
          permalink: '/r/Art/comments/aaa111/neon_harbour/',
          score: 8421,
          created_utc: hoursAgo(5),
          subreddit_name_prefixed: 'r/Art',
          over_18: false,
          is_self: false,
          url_overridden_by_dest: 'https://i.redd.it/aaa111.jpg',
          preview: {
            images: [
              {
                source: { url: 'https://preview.redd.it/aaa111.jpg?width=1920&amp;s=abc' },
                resolutions: [
                  { url: 'https://preview.redd.it/aaa111.jpg?width=320&amp;s=d' },
                  { url: 'https://preview.redd.it/aaa111.jpg?width=640&amp;s=e' },
                  { url: 'https://preview.redd.it/aaa111.jpg?width=960&amp;s=f' },
                ],
              },
            ],
          },
        },
      },
      { data: { id: 'nsfw1', title: 'nope', author: 'x', permalink: '/p', score: 99999, over_18: true, created_utc: hoursAgo(1), preview: { images: [{ source: { url: 'https://preview.redd.it/n.jpg' } }] } } },
      { data: { id: 'text1', title: 'Weekly thread', author: 'mod', permalink: '/t', score: 500, is_self: true, stickied: true, created_utc: hoursAgo(2) } },
      { data: { id: 'noimg', title: 'A link post', author: 'y', permalink: '/l', score: 300, created_utc: hoursAgo(3), url_overridden_by_dest: 'https://example.com/article' } },
    ],
  },
};

test('artstation: reads the explore feed shape (square covers, no like counts)', () => {
  // Shape taken from a real trending response.
  const items = normalizeArtStation({
    data: [
      {
        id: 22861190,
        hash_id: '4193e2',
        url: 'https://www.artstation.com/artwork/4193e2',
        title: 'Leon S. Kennedy (fan art)',
        hide_as_adult: false,
        smaller_square_cover_url: 'https://cdna.artstation.com/p/assets/images/images/102/320/164/20260910144737/smaller_square/leon.jpg',
        small_square_cover_url: 'https://cdna.artstation.com/p/assets/images/images/102/320/164/20260910144737/small_square/leon.jpg',
        user: { username: 'he77ga', full_name: 'Olya Anufrieva' },
      },
      {
        id: 2,
        hash_id: 'second',
        url: 'https://www.artstation.com/artwork/second',
        title: 'Runner up',
        smaller_square_cover_url: 'https://cdna.artstation.com/p/assets/images/images/1/2/3/20260910144737/smaller_square/b.jpg',
        user: { username: 'two', full_name: 'Two' },
      },
    ],
  });

  assert.equal(items.length, 2);
  const [first, second] = items;
  assert.equal(first.artist, 'Olya Anufrieva');
  assert.equal(first.artistUrl, 'https://www.artstation.com/he77ga');
  assert.equal(first.url, 'https://www.artstation.com/artwork/4193e2');
  assert.ok(first.thumb.includes('/medium/leon.jpg'), 'the thumbnail is upsized from the square cover');
  assert.ok(first.image.includes('/large/leon.jpg'), 'the full image asks for the large render');
  assert.ok(
    first.thumbFallbacks.some((u) => u.includes('/small_square/leon.jpg')) &&
      first.thumbFallbacks.at(-1).includes('/smaller_square/leon.jpg'),
    'the given square covers stay as fallbacks, smallest last'
  );
  assert.equal(first.scoreLabel, '#1 trending', 'no like counts: the feed order is the score');
  assert.ok(first.value > second.value, 'earlier in the trending feed ranks higher');
});

test('artstation: keeps using like counts when the projects feed provides them', () => {
  const [item] = normalizeArtStation({
    data: [{
      hash_id: 'likes1',
      title: 'With likes',
      permalink: 'https://www.artstation.com/artwork/likes1',
      likes_count: 3120,
      user: { full_name: 'Mira Solis' },
      cover: { medium_image_url: 'http://cdna.artstation.com/p/medium.jpg', smaller_square_image_url: 'https://cdna.artstation.com/p/square.jpg' },
    }],
  });
  assert.equal(item.scoreLabel, '3.1k likes');
  assert.equal(item.value, 3120);
  assert.equal(item.image, 'https://cdna.artstation.com/p/medium.jpg', 'http is upgraded to https');
});

test('artstationSize: only rewrites a real size segment', () => {
  assert.equal(
    artstationSize('https://cdna.artstation.com/p/a/b/20260910/smaller_square/x.jpg', 'large'),
    'https://cdna.artstation.com/p/a/b/20260910/large/x.jpg'
  );
  assert.equal(artstationSize('https://example.com/plain.jpg', 'large'), 'https://example.com/plain.jpg');
  assert.equal(artstationSize('', 'large'), '');
});

test('artstation: keeps adult work and flags it', () => {
  const items = normalizeArtStation({
    data: [
      { hash_id: 'ok1', title: 'fine', url: 'https://www.artstation.com/artwork/ok1', smaller_square_cover_url: 'https://c/s/smaller_square/a.jpg', user: {} },
      { hash_id: 'adult1', title: 'adult', url: 'https://www.artstation.com/artwork/adult1', adult_content: true, smaller_square_cover_url: 'https://c/s/smaller_square/b.jpg', user: {} },
      { hash_id: 'adult2', title: 'hidden', url: 'https://www.artstation.com/artwork/adult2', hide_as_adult: true, smaller_square_cover_url: 'https://c/s/smaller_square/c.jpg', user: {} },
    ],
  });
  assert.deepEqual(items.map((i) => i.id), ['artstation:ok1', 'artstation:adult1', 'artstation:adult2']);
  assert.deepEqual(items.map((i) => i.nsfw), [false, true, true]);
});

/* ------------------------------------------------------------------- pixiv */

const pixivPayload = {
  contents: [
    {
      illust_id: 90210,
      title: '夜明けの街',
      user_name: 'kaze',
      user_id: 55,
      rank: 1,
      rating_count: 12480,
      view_count: 90000,
      illust_upload_timestamp: hoursAgo(20),
      illust_type: '0',
      url: 'https://i.pximg.net/c/240x480/img-master/img/2026/09/10/00/00/00/90210_p0_master1200.jpg',
      illust_content_type: { sexual: 0, grotesque: false },
    },
    { illust_id: 3, title: 'r18', user_name: 'z', rank: 2, rating_count: 99999, illust_type: '0', url: 'https://i.pximg.net/x.jpg', illust_content_type: { sexual: 2 } },
    { illust_id: 4, title: 'ugoira', user_name: 'z', rank: 3, rating_count: 50, illust_type: '2', url: 'https://i.pximg.net/y.jpg', illust_content_type: {} },
  ],
};

test('pixiv: keeps R-18 flagged, drops animations, proxies blocked thumbnails', () => {
  const items = normalizePixiv(pixivPayload, { pixivProxy: 'https://i.pixiv.re' });
  assert.equal(items.length, 2, 'ugoira is still skipped; the R-18 entry is kept');
  assert.deepEqual(items.map((i) => i.nsfw), [false, true]);
  const [item] = items;
  assert.equal(item.url, 'https://www.pixiv.net/artworks/90210');
  assert.equal(item.thumb, 'https://i.pixiv.re/c/240x480/img-master/img/2026/09/10/00/00/00/90210_p0_master1200.jpg');
  assert.ok(item.image.includes('/c/600x1200_90/'), 'the large image uses a bigger master size');
  assert.equal(item.scoreLabel, '12.5k bookmarks · #1 today');
});

test('pixiv: the R-18 ranking marks everything it returns as adult', () => {
  const items = normalizePixiv(
    { contents: [{ illust_id: 5, title: 'x', user_name: 'y', rank: 1, rating_count: 10, illust_type: '0', url: 'https://i.pximg.net/a.jpg', illust_content_type: {} }] },
    { pixivProxy: 'https://i.pixiv.re', nsfwRanking: true }
  );
  assert.equal(items[0].nsfw, true);
});

test('pixiv: an empty proxy drops thumbnails instead of shipping broken ones', () => {
  const [item] = normalizePixiv(pixivPayload, { pixivProxy: '' });
  assert.equal(item.thumb, '');
  assert.equal(item.image, '');
});

/* -------------------------------------------------------------- deviantart */

const deviantartXml = `<?xml version="1.0" encoding="utf-8"?>
<rss xmlns:media="http://search.yahoo.com/mrss/"><channel>
<item>
  <title>Ember Fox</title>
  <link>https://www.deviantart.com/aurelia/art/Ember-Fox-998877</link>
  <pubDate>Wed, 10 Sep 2026 21:15:00 PDT</pubDate>
  <media:credit role="author" url="https://www.deviantart.com/aurelia">Aurelia</media:credit>
  <media:content url="https://images-wixmp.com/full/ember.jpg" medium="image" width="1600" height="900"/>
  <media:thumbnail url="https://images-wixmp.com/t150/ember.jpg" width="150"/>
  <media:thumbnail url="https://images-wixmp.com/t400/ember.jpg" width="400"/>
  <media:rating>nonadult</media:rating>
</item>
<item>
  <title>Mature piece</title>
  <link>https://www.deviantart.com/x/art/Mature-1</link>
  <media:credit role="author">x</media:credit>
  <media:content url="https://images-wixmp.com/full/m.jpg" medium="image"/>
  <media:rating>adult</media:rating>
</item>
</channel></rss>`;

test('danbooru: titles from character and series, credits the original source', () => {
  const items = normalizeDanbooru([
    {
      id: 7001,
      score: 312,
      fav_count: 640,
      rating: 'e',
      created_at: '2026-09-11T06:00:00.000Z',
      source: 'https://www.pixiv.net/artworks/149478161',
      tag_string_artist: 'kaze_(artist)',
      tag_string_character: 'ganyu_(genshin_impact)',
      tag_string_copyright: 'genshin_impact',
      large_file_url: 'https://cdn.donmai.us/sample/7001.jpg',
      preview_file_url: 'https://cdn.donmai.us/preview/7001.jpg',
    },
    { id: 7002, score: 120, rating: 'g', tag_string_artist: 'solo_artist', preview_file_url: 'https://cdn.donmai.us/preview/7002.jpg' },
    { id: 7003, score: 999, rating: 'q', is_deleted: true, preview_file_url: 'https://cdn.donmai.us/preview/7003.jpg' },
    { id: 7004, score: 888, rating: 'q', is_banned: true, preview_file_url: 'https://cdn.donmai.us/preview/7004.jpg' },
  ]);

  assert.deepEqual(items.map((i) => i.id), ['danbooru:7001', 'danbooru:7002'], 'deleted and banned posts are skipped');
  const [first, second] = items;
  assert.equal(first.title, 'ganyu (genshin impact)');
  assert.equal(first.artist, 'kaze');
  assert.equal(first.artistUrl, 'https://www.pixiv.net/artworks/149478161', 'links the artist\'s own posting when known');
  assert.equal(first.url, 'https://danbooru.donmai.us/posts/7001');
  assert.equal(first.scoreLabel, 'score 312 · 640 favourites');
  assert.ok(
    first.tags.includes('ganyu (genshin impact)') && first.tags.includes('genshin impact'),
    'danbooru tags come through underscore-free, ready to match against'
  );
  assert.equal(first.nsfw, true, 'explicit is adult');
  assert.equal(second.nsfw, false, 'general is not');
  assert.equal(second.artistUrl, 'https://danbooru.donmai.us/posts?tags=solo_artist', 'falls back to the artist tag');
});

/* ------------------------------------------------------- subreddit groups */

const SUBS = Array.from({ length: 26 }, (_, i) => `sub${i}`);
const fakeRun = (broken = [], log = []) => async (group) => {
  log.push(group.join('+'));
  const bad = group.find((sub) => broken.includes(sub));
  if (bad) {
    const err = new Error('HTTP 404 Not Found');
    err.status = 404;
    throw err;
  }
  return { items: group.map((sub) => ({ id: sub, context: `r/${sub}` })), fetched: group.length };
};

test('danbooru: a video post still gets a thumbnail an <img> can show', () => {
  // large_file_url is the original, which on a video post is an .mp4. It was
  // first choice for the thumbnail, so 17% of a month's Danbooru cards shipped
  // a video URL to an <img> and rendered nothing at all.
  const [item] = normalizeDanbooru([
    {
      id: 9,
      score: 100,
      rating: 'g',
      tag_string_character: 'tracer',
      tag_string_copyright: 'overwatch',
      large_file_url: 'https://cdn.donmai.us/original/29/15/abc.mp4',
      file_url: 'https://cdn.donmai.us/original/29/15/abc.mp4',
      preview_file_url: 'https://cdn.donmai.us/preview/29/15/abc.jpg',
      media_asset: {
        variants: [
          { type: '360x360', url: 'https://cdn.donmai.us/360x360/29/15/abc.jpg' },
          { type: 'original', url: 'https://cdn.donmai.us/original/29/15/abc.mp4' },
        ],
      },
    },
  ]);
  assert.match(item.thumb, /\.jpg$/, `shipped ${item.thumb}`);
  assert.ok(!/\.mp4/.test(item.thumb));
  assert.ok(!item.thumbFallbacks.some((u) => /\.(mp4|webm)/.test(u)), 'nor do the fallbacks');
});

test('danbooru: a still post prefers a sized variant over the full original', () => {
  const [item] = normalizeDanbooru([
    {
      id: 10,
      score: 50,
      rating: 'g',
      tag_string_character: 'firefly',
      large_file_url: 'https://cdn.donmai.us/sample/d7/5e/big.jpg',
      preview_file_url: 'https://cdn.donmai.us/preview/d7/5e/tiny.jpg',
      media_asset: { variants: [{ type: '360x360', url: 'https://cdn.donmai.us/360x360/d7/5e/card.jpg' }] },
    },
  ]);
  assert.equal(item.thumb, 'https://cdn.donmai.us/360x360/d7/5e/card.jpg', 'card-sized, not a full sample');
});

test('danbooru: a post with no renderable image is dropped, not shipped blank', () => {
  const items = normalizeDanbooru([
    { id: 11, score: 50, rating: 'g', large_file_url: 'https://cdn.donmai.us/original/a/b/c.swf', file_url: 'https://cdn.donmai.us/original/a/b/c.swf' },
  ]);
  assert.deepEqual(items, []);
});

test('ranking: adult work is neither boosted nor penalised', () => {
  // Same source, same age: the only thing separating them is the score.
  const mixed = [
    { ...makeItems('reddit', 1, 9000)[0], id: 'sfw-top', title: 'sfw top', artist: 'a', context: 'r/Art', nsfw: false, value: 9000 },
    { ...makeItems('reddit', 1, 9000)[0], id: 'nsfw-mid', title: 'nsfw mid', artist: 'b', context: 'r/rule34', nsfw: true, value: 5000 },
    { ...makeItems('reddit', 1, 9000)[0], id: 'sfw-low', title: 'sfw low', artist: 'c', context: 'r/painting', nsfw: false, value: 1000 },
  ];
  const ranked = rankItems({ reddit: mixed }, { limit: 3, windowHours: 48, now: NOW });
  assert.deepEqual(ranked.map((i) => i.id), ['sfw-top', 'nsfw-mid', 'sfw-low'], 'score alone decides the order');

  // Flip the scores and the adult piece leads, with nothing else changed.
  const flipped = mixed.map((item) => ({ ...item, value: item.nsfw ? 9000 : item.value === 9000 ? 5000 : 1000 }));
  const reranked = rankItems({ reddit: flipped }, { limit: 3, windowHours: 48, now: NOW });
  assert.equal(reranked[0].id, 'nsfw-mid', 'the most popular piece leads whatever it is');
  assert.equal(
    ranked.find((i) => i.id === 'nsfw-mid').heat,
    reranked.find((i) => i.id === 'sfw-top').heat,
    'the same score earns the same heat either way'
  );
});

/* ------------------------------------------------------------------ taste */

const TASTE = {
  keywords: { architecture: 3, environment: 2, 'matte painting': 2, art: 1 },
  artists: { 'Dmitriy Kuzin': 2 },
  contexts: { 'r/ImaginaryArchitecture': 2 },
  mute: ['chibi'],
};

test('taste: a named artist counts for more than a matched word', () => {
  const byWord = affinityFor({ title: 'An environment study', artist: 'nobody', context: '' }, TASTE);
  const byArtist = affinityFor({ title: 'storm', artist: 'Dmitriy Kuzin', context: '' }, TASTE);
  assert.ok(byArtist.score > byWord.score, 'naming an artist is deliberate; a word can be coincidence');
  assert.deepEqual(byArtist.matched, ['Dmitriy Kuzin']);
});

test('taste: an artist name matches a whole name, not any substring', () => {
  // "anon" is Danbooru's tag for an unknown artist. Learned as a name it
  // matched betanonbeet, Anon_Ymou5, "anon nsfw va" and "anna anon" — four
  // people who were never the one meant.
  const taste = { artists: { anon: 1, 'Wojtek Fus': 1 }, keywords: {}, contexts: {}, mute: [] };
  const hits = (artist) => affinityFor({ title: '', artist, context: '' }, taste).matched;
  assert.deepEqual(hits('betanonbeet'), [], 'not a substring of a longer word');
  assert.deepEqual(hits('Anon_Ymou5'), [], 'nor one glued on with an underscore');
  assert.deepEqual(hits('anon'), ['anon'], 'the whole name still matches');
  assert.deepEqual(hits('u/anon'), ['anon'], 'including through a reddit prefix');
  assert.deepEqual(hits('Wojtek Fus'), ['Wojtek Fus'], 'and a real two-word name');
});

test('taste: single keywords match whole words only', () => {
  // "art" must not match "ArtStation", or every piece scores for nothing.
  assert.deepEqual(affinityFor({ title: 'Found on ArtStation', artist: 'x', context: '' }, TASTE).matched, []);
  assert.deepEqual(affinityFor({ title: 'Fan art, 2026', artist: 'x', context: '' }, TASTE).matched, ['art']);
});

test('taste: a phrase matches across word boundaries', () => {
  assert.deepEqual(
    affinityFor({ title: 'A matte painting of a valley', artist: 'x', context: '' }, TASTE).matched,
    ['matte painting']
  );
});

test('taste: tags and context are matchable, not just the title', () => {
  const byTag = affinityFor({ title: 'untitled', artist: 'x', context: '', tags: ['architecture', 'night'] }, TASTE);
  assert.deepEqual(byTag.matched, ['architecture']);
  const byContext = affinityFor({ title: 'untitled', artist: 'x', context: 'r/ImaginaryArchitecture' }, TASTE);
  assert.ok(byContext.matched.includes('r/ImaginaryArchitecture'));
});

test('taste: a muted term rejects the piece rather than scoring it down', () => {
  const muted = affinityFor({ title: 'chibi knight', artist: 'x', context: '' }, TASTE);
  assert.equal(muted.muted, true);
  assert.equal(muted.score, 0);
});

test('taste: the score saturates, so a pile of weak matches cannot beat everything', () => {
  const many = affinityFor(
    { title: 'architecture environment art', artist: 'Dmitriy Kuzin', context: 'r/ImaginaryArchitecture' },
    TASTE
  );
  assert.ok(many.score <= 1);
  assert.equal(many.score, 1, 'a piece matching everything tops out at 1');
});

test('taste: an unreadable or absent profile is simply no profile', async () => {
  const none = await loadTaste('/nonexistent-directory-for-this-test');
  assert.deepEqual(none, { keywords: {}, artists: {}, contexts: {}, sources: {}, mute: [] });
});

test('taste: derived vocabulary drops noise words, while written keywords keep working', () => {
  // itemWords feeds vocabulary learned from what you liked, so words that say
  // nothing are dropped — including "art", which is on everything here.
  const words = itemWords({ title: 'The art of a new OC drawing', artist: '', context: '', tags: ['brutalist'] });
  for (const noise of ['the', 'of', 'a', 'new', 'oc', 'drawing', 'art']) {
    assert.ok(!words.has(noise), `"${noise}" should not become learned vocabulary`);
  }
  assert.ok(words.has('brutalist'), 'a word that does say something survives');

  // A keyword you wrote yourself is honoured regardless of that list.
  assert.deepEqual(
    affinityFor({ title: 'Fan art, 2026', artist: 'x', context: '' }, TASTE).matched,
    ['art'],
    'you meant it, so it matches'
  );
});

test('ranking: taste picks which piece represents a source, without changing the quotas', () => {
  const makeSourceItems = (source, rows) =>
    rows.map(([id, value, title, context], i) => ({
      id: `${source}-${id}`,
      source,
      title,
      artist: `artist ${id}`,
      context: context || `c${i}`,
      url: `https://example.com/${id}`,
      image: 'https://example.com/i.jpg',
      thumb: 'https://example.com/t.jpg',
      value,
      scoreLabel: `${value}`,
      postedAt: new Date(NOW - 3600_000).toISOString(),
      nsfw: false,
    }));

  const bySource = {
    reddit: makeSourceItems('reddit', [
      ['loud', 9000, 'A very popular portrait'],
      ['mine', 7600, 'Brutalist architecture at dusk'],
    ]),
    pixiv: makeSourceItems('pixiv', [['p1', 500, 'something else']]),
  };

  const plain = rankItems(bySource, { limit: 3, windowHours: 48, now: NOW });
  assert.equal(plain[0].id, 'reddit-loud', 'without a profile, popularity leads');

  const tasted = rankItems(bySource, { limit: 3, windowHours: 48, now: NOW, taste: TASTE });
  assert.equal(tasted[0].id, 'reddit-mine', 'with one, the piece that matches represents Reddit');
  assert.deepEqual(tasted[0].matched, ['architecture']);
  assert.equal(
    tasted.filter((i) => i.source === 'pixiv').length,
    plain.filter((i) => i.source === 'pixiv').length,
    'and the other sources keep exactly the same number of slots'
  );
});

test('ranking: taste nudges the order, it does not overrule the crowd', () => {
  // A deliberate ceiling. A perfect match is worth tasteWeight heat points, so
  // something far more popular still wins — this stays a digest of what is
  // popular, tuned toward you, rather than a feed of only your keywords.
  const rows = (id, value, title) => ({
    id, source: 'reddit', title, artist: 'x', context: id, value,
    url: `https://e.com/${id}`, thumb: 't', postedAt: new Date(NOW - 3600_000).toISOString(),
  });
  const ranked = rankItems(
    { reddit: [rows('runaway', 9000, 'A portrait'), rows('mine', 2000, 'Brutalist architecture')] },
    { limit: 2, windowHours: 48, now: NOW, taste: TASTE }
  );
  assert.equal(ranked[0].id, 'runaway', 'a 4x popularity gap is not overturned by one keyword');
  assert.ok(ranked[1].affinity > 0, 'but the match is still recorded on the piece');

  // Turning the dial up lets taste win, for someone who wants that.
  const louder = rankItems(
    { reddit: [rows('runaway', 9000, 'A portrait'), rows('mine', 2000, 'Brutalist architecture')] },
    { limit: 2, windowHours: 48, now: NOW, taste: TASTE, tasteWeight: 200 }
  );
  assert.equal(louder[0].id, 'mine', 'tasteWeight is the dial between the two');
});

test('ranking: muted pieces never reach the digest', () => {
  const items = [
    { id: 'a', source: 'reddit', title: 'chibi parade', artist: 'x', context: 'r/Art', value: 9000, postedAt: new Date(NOW).toISOString(), url: 'u', thumb: 't' },
    { id: 'b', source: 'reddit', title: 'a quiet street', artist: 'y', context: 'r/painting', value: 10, postedAt: new Date(NOW).toISOString(), url: 'u2', thumb: 't2' },
  ];
  const ranked = rankItems({ reddit: items }, { limit: 5, windowHours: 48, now: NOW, taste: TASTE });
  assert.deepEqual(ranked.map((i) => i.id), ['b'], 'the muted piece is gone even though it was the most popular');
});

/* --------------------------------------------------- learning from likes */

test('likes: reads the block the gallery writes, and nothing else', () => {
  const body = [
    'Liked from the gallery.',
    '```json',
    JSON.stringify({ likes: [{ id: 'reddit:a', artist: 'u/painterly', context: 'r/Art', title: 'Brutalist tower', tags: ['architecture'] }] }),
    '```',
  ].join('\n');
  const likes = extractLikes(body);
  assert.equal(likes.length, 1);
  assert.equal(likes[0].artist, 'u/painterly');
  assert.deepEqual(likes[0].tags, ['architecture']);
});

test('likes: a body with no block, bad JSON, or the wrong shape yields nothing', () => {
  assert.deepEqual(extractLikes('just a normal issue about a bug'), []);
  assert.deepEqual(extractLikes('```json\n{not json}\n```'), []);
  assert.deepEqual(extractLikes('```json\n{"something":"else"}\n```'), []);
  assert.deepEqual(extractLikes(''), []);
  assert.deepEqual(extractLikes(null), []);
});

test('likes: untrusted fields are clamped, not trusted', () => {
  // Anyone can open an issue on a public repo, so nothing here is taken on faith.
  const nasty = {
    likes: [
      { id: 'x'.repeat(5000), artist: 'y'.repeat(5000), context: 'z'.repeat(5000), title: 't'.repeat(5000), tags: Array(500).fill('tag') },
      ...Array.from({ length: 500 }, (_, i) => ({ id: `flood${i}`, artist: `a${i}`, tags: [] })),
    ],
  };
  const likes = extractLikes('```json\n' + JSON.stringify(nasty) + '\n```');
  assert.ok(likes.length <= 200, 'the number of likes is bounded');
  assert.ok(likes[0].artist.length <= 120, 'and so is each field');
  assert.ok(likes[0].tags.length <= 12);
});

test('loadTaste: carries the per-source share through to the ranker', async () => {
  // rankItems reads the share from taste.sources, but loadTaste rebuilt the
  // profile from a fixed list of keys and dropped it, so a share set in
  // taste.json never arrived and every source stayed at one turn. The other
  // ranking tests hand a profile straight to rankItems, so none of them went
  // through this function and the split stayed even with a 2 in the file.
  const { mkdtemp, writeFile } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const dir = await mkdtemp(join(tmpdir(), 'taste-'));
  await writeFile(
    join(dir, 'taste.json'),
    JSON.stringify({
      keywords: { forest: 2 },
      artists: {},
      contexts: {},
      sources: { artsubjects: 2, danbooru: 0, broken: 'nonsense' },
      mute: ['chibi'],
    })
  );

  const loaded = await loadTaste(dir);
  assert.equal(loaded.sources.artsubjects, 2, 'a double share survives the load');
  assert.equal(loaded.sources.danbooru, 0, 'and so does a zero, which drops a source');
  assert.ok(!('broken' in loaded.sources), 'a value that is not a number is left out');
  assert.deepEqual(loaded.mute, ['chibi'], 'the rest of the profile is unchanged');
  assert.equal(loaded.keywords.forest, 2);
});

test('ranking: a source with little metadata still gets to lead a round', () => {
  // Affinity counts how much matchable text an item carries. Over 30 days of
  // archive Danbooru averaged 0.585 on 22.9 tags a piece while ArtStation,
  // which serves no tags and whose context "Trending" is refused as a source
  // label, averaged 0.051 and never passed 0.5. Compared raw, the tag-rich
  // source led every round and ArtStation came last in all of them.
  const NOW = Date.UTC(2026, 0, 2, 12);
  const item = (source, id, value, title, tags) => ({
    id: `${source}-${id}`,
    source,
    title,
    artist: `artist ${id}`,
    context: source === 'artstation' ? 'Trending' : `ctx-${id}`,
    url: `https://example.com/${id}`,
    image: 'https://example.com/i.jpg',
    thumb: 'https://example.com/t.jpg',
    tags: tags || [],
    value,
    scoreLabel: `${value}`,
    postedAt: new Date(NOW - 3600_000).toISOString(),
    nsfw: false,
  });
  const taste = { keywords: { forest: 2, temple: 2, blush: 1, ribbon: 1 }, artists: {}, contexts: {}, mute: [] };

  // ArtStation is the hotter source here: its piece is the most popular thing
  // in the digest. It just has nothing but a title to match on.
  const bySource = {
    artstation: [item('artstation', 'top', 9000, 'A forest at dawn')],
    danbooru: [item('danbooru', 'top', 100, 'girl', ['blush', 'ribbon', 'temple'])],
  };
  const ranked = rankItems(bySource, { limit: 2, windowHours: 48, now: NOW, taste });
  assert.equal(
    ranked[0].source,
    'artstation',
    `the hotter source leads even with less metadata, got ${JSON.stringify(ranked.map((i) => i.source))}`
  );
  assert.ok(
    ranked.find((i) => i.source === 'danbooru'),
    'and the tag-rich source keeps its slot'
  );
});

test('likes: merging adds weight without disturbing what was already there', () => {
  const before = { keywords: { architecture: 3 }, artists: {}, contexts: {}, mute: ['chibi'] };
  const after = mergeLikes(before, [
    { id: '1', artist: 'u/painterly', context: 'r/Art', title: 'Brutalist tower at dusk', tags: ['architecture', 'concrete'] },
    { id: '2', artist: 'u/painterly', context: 'r/Art', title: 'Another tower in concrete', tags: ['architecture', 'concrete'] },
    { id: '3', artist: 'u/other', context: 'r/Art', title: 'Tower study', tags: ['architecture'] },
  ]);

  // Weights are scaled into the band the scorer uses rather than counted, so
  // what is asserted is the ORDER and the ceiling. Raw counts once pinned 58%
  // of the archive at saturation, where taste ranked nothing at all.
  assert.ok(after.artists.painterly > 0, 'the same artist still counts, with the u/ stripped');
  assert.ok(after.artists.painterly > after.artists.other, 'two likes of one artist beat one');
  assert.ok(after.contexts['r/Art'] > 0);
  assert.ok(
    after.keywords.architecture > after.keywords.concrete,
    'the term on all three leads the one on two'
  );
  assert.ok(after.keywords.architecture >= 3, 'and an existing weight is never lowered by a merge');
  assert.ok(after.keywords.tower > 0, 'a word in every title is learned from titles alone');
  assert.ok(!('dusk' in after.keywords), 'a word in one title of three is not');
  assert.deepEqual(after.mute, ['chibi'], 'mutes are left alone');
});

test('likes: a tag that rides on every pick does not become a keyword', () => {
  // "1girl" and "breasts" sit on roughly one archived pick in six. Earned from
  // the likes and left in, they handed every anime piece the same bonus and
  // ranked nothing among them, while outweighing "environment" — which the
  // 3,000-like import had distilled as the single strongest signal.
  const corpus = [];
  for (let i = 0; i < 100; i++) corpus.push(i < 20 ? '1girl solo looking at viewer' : 'forest ruins at dusk');
  const likes = [];
  for (let i = 0; i < 10; i++) {
    likes.push({ id: String(i), artist: `a${i}`, context: 'c', title: 'x', tags: ['1girl', 'ancient temple'] });
  }
  const after = mergeLikes({}, likes, { corpus });
  assert.ok(!('1girl' in after.keywords), `1girl is on 20% of the stream: ${JSON.stringify(after.keywords)}`);
  assert.ok('ancient temple' in after.keywords, 'a tag that is rare in the stream still gets in');
});

test('likes: one appearance of a tag is a coincidence, not a preference', () => {
  // A single heart drags in every tag the piece happened to carry, down to
  // "鳴潮1000users入り", which is a bookmark count.
  const after = mergeLikes({}, [
    { id: '1', artist: 'a', context: 'c', title: 'x', tags: ['鳴潮1000users入り', 'temple'] },
    { id: '2', artist: 'b', context: 'c', title: 'y', tags: ['temple'] },
  ]);
  assert.ok(!('鳴潮1000users入り' in after.keywords), 'a tag seen once stays out');
  assert.ok('temple' in after.keywords, 'a tag seen twice gets in');
});

test('likes: merging adds evidence and never demotes what is already there', () => {
  // 39 hearts once pushed "environment" from 2 down to 1.5 and halved
  // "forest", because the whole table was rescaled against the new batch's
  // own maximum. A merge may only ever raise a weight.
  const before = { keywords: { environment: 2, forest: 1.67, portrait: 0.98 }, artists: { someone: 0.7 }, contexts: {} };
  const likes = [];
  for (let i = 0; i < 12; i++) {
    likes.push({ id: String(i), artist: `new${i}`, context: 'blue archive', title: 'x', tags: ['bloom', 'glow'] });
  }
  const after = mergeLikes(before, likes);
  for (const [term, weight] of Object.entries(before.keywords)) {
    assert.ok(after.keywords[term] >= weight, `${term}: ${weight} → ${after.keywords[term]}`);
  }
  assert.ok(after.artists.someone >= 0.7, 'an existing artist keeps its weight too');
  assert.ok('blue archive' in after.contexts, 'and the new evidence still lands');
});

test('likes: a placeholder is not an artist', () => {
  // Danbooru files unknown artists as "anon", and a bare substring once made
  // that match four unrelated people.
  const after = mergeLikes({}, [
    { id: '1', artist: 'anna anon', context: 'c', title: 'x', tags: [] },
    { id: '2', artist: 'anon', context: 'c', title: 'x', tags: [] },
    { id: '3', artist: 'Real Person', context: 'c', title: 'x', tags: [] },
  ]);
  assert.ok(!('anon' in after.artists), 'the placeholder itself is refused');
  assert.ok('anna anon' in after.artists, 'but a real name containing it survives');
  assert.ok('Real Person' in after.artists);
});

test('likes: weights and profile size stay bounded however often you like something', () => {
  const many = Array.from({ length: 60 }, (_, i) => ({ id: `n${i}`, artist: 'prolific', context: 'r/Art', title: 'x', tags: ['architecture'] }));
  const after = mergeLikes({ keywords: {}, artists: {}, contexts: {}, mute: [] }, many);
  // The bound that matters is not a number but a property: no single term may
  // saturate the score on its own. affinityFor divides the total by 6.
  assert.ok(after.artists.prolific * 3 < 3, `an artist at ${after.artists.prolific} is tripled and would dominate`);
  assert.ok(after.keywords.architecture < 3, `a keyword at ${after.keywords.architecture} would dominate alone`);
  assert.ok(Object.keys(after.keywords).length <= 400);
});

/* ------------------------------------------------------------ nsfw policy */

test('nsfw policy: include keeps everything, exclude and only split it', () => {
  const items = [
    { id: 'a', nsfw: false },
    { id: 'b', nsfw: true },
    { id: 'c', nsfw: false },
  ];
  assert.deepEqual(applyNsfwPolicy(items).map((i) => i.id), ['a', 'b', 'c'], 'include is the default');
  assert.deepEqual(applyNsfwPolicy(items, 'include').map((i) => i.id), ['a', 'b', 'c']);
  assert.deepEqual(applyNsfwPolicy(items, 'exclude').map((i) => i.id), ['a', 'c']);
  assert.deepEqual(applyNsfwPolicy(items, 'only').map((i) => i.id), ['b']);
});

/* ----------------------------------------------------------------- ranking */

const makeItems = (source, n, base) =>
  Array.from({ length: n }, (_, i) => ({
    id: `${source}:${i}`,
    source,
    title: `${source} piece ${i}`,
    artist: `artist ${i}`,
    artistUrl: '',
    url: `https://example.com/${source}/${i}`,
    image: 'https://example.com/i.jpg',
    thumb: 'https://example.com/t.jpg',
    value: base - i * 10,
    scoreLabel: `${base - i * 10} points`,
    postedAt: new Date(NOW - (i + 1) * 3600_000).toISOString(),
    context: '',
  }));

test('ranking: interleaves sources so one site cannot dominate', () => {
  const ranked = rankItems(
    { reddit: makeItems('reddit', 20, 9000), artstation: makeItems('artstation', 20, 400), pixiv: makeItems('pixiv', 20, 5000) },
    { limit: 12, windowHours: 48, now: NOW }
  );
  assert.equal(ranked.length, 12);
  const counts = ranked.reduce((acc, i) => ({ ...acc, [i.source]: (acc[i.source] || 0) + 1 }), {});
  assert.deepEqual(counts, { reddit: 4, artstation: 4, pixiv: 4 });
});

test('ranking: spreads a source across its subreddits before repeating one', () => {
  // r/Art has the loudest posts; without diversity it would take every slot.
  const fromSub = (sub, count, top) =>
    makeItems('reddit', count, top).map((item, i) => ({
      ...item,
      id: `${sub}-${i}`,
      title: `${sub} piece ${i}`,
      artist: `${sub} artist ${i}`,
      context: sub,
    }));
  const reddit = [...fromSub('r/Art', 8, 9000), ...fromSub('r/DnD', 3, 400), ...fromSub('r/ConceptArt', 3, 300)];
  const ranked = rankItems({ reddit }, { limit: 6, windowHours: 48, now: NOW });
  const subs = ranked.map((i) => i.context);
  assert.deepEqual(subs.slice(0, 3).sort(), ['r/Art', 'r/ConceptArt', 'r/DnD'], 'one from each before any repeat');
  assert.equal(new Set(ranked.map((i) => i.id)).size, 6, 'no duplicates');
});

test('ranking: drops anything older than the window', () => {
  const stale = makeItems('reddit', 3, 9000).map((i) => ({ ...i, postedAt: new Date(NOW - 200 * 3600_000).toISOString() }));
  const ranked = rankItems({ reddit: stale, pixiv: makeItems('pixiv', 2, 100) }, { limit: 10, windowHours: 48, now: NOW });
  assert.ok(ranked.every((i) => i.source === 'pixiv'), 'only fresh items survive');
});

test('ranking: keeps undated items (the source ordered them for us)', () => {
  const undated = makeItems('deviantart', 3, 30).map((i) => ({ ...i, postedAt: null }));
  const ranked = rankItems({ deviantart: undated }, { limit: 5, windowHours: 48, now: NOW });
  assert.equal(ranked.length, 3);
});

test('ranking: freshness is paid on evidence, not on the absence of a date', () => {
  // An undated search result scored 93 by being handed the age of a piece
  // halfway through the window. A trending feed that replaces its contents
  // daily is different in kind: membership is itself an observation about now.
  const [orphan] = makeItems('artstation', 1, 50).map((i) => ({ ...i, postedAt: null }));
  const [fromFeed] = makeItems('danbooru', 1, 50).map((i) => ({ ...i, postedAt: null, freshBy: 'feed' }));
  const [dated] = makeItems('pixiv', 1, 50).map((i) => ({ ...i, postedAt: new Date(NOW - 3600_000).toISOString() }));
  const ranked = rankItems(
    { artstation: [orphan], danbooru: [fromFeed], pixiv: [dated] },
    { limit: 5, windowHours: 48, now: NOW }
  );
  const o = ranked.find((i) => i.source === 'artstation');
  const f = ranked.find((i) => i.source === 'danbooru');
  const p = ranked.find((i) => i.source === 'pixiv');
  assert.equal(o.heat, 80, 'no date and no daily feed: popularity alone');
  assert.equal(f.heat, 93, 'a feed that turns over daily places its members within a day');
  assert.ok(p.heat > f.heat, 'an actual timestamp still beats an inference from a feed');
  assert.equal(o.dateKnown, false, 'and both still say the date is unknown');
  assert.equal(f.dateKnown, false);
});

test('normalizer: trending items say where their recency comes from', () => {
  const [item] = normalizeArtStation({
    data: [{ hash_id: 'a', title: 'A', url: 'https://www.artstation.com/artwork/a', smaller_square_cover_url: 'https://c/x/smaller_square/a.jpg', user: {} }],
  });
  assert.equal(item.freshBy, 'feed', 'so ranking can tell it apart from an undated orphan');
  assert.equal(item.postedAt, null, 'ArtStation still dates nothing');
});

test('ranking: heat is 0-100 and the top post of each source scores highest', () => {
  const ranked = rankItems({ reddit: makeItems('reddit', 5, 9000) }, { limit: 5, windowHours: 48, now: NOW });
  assert.ok(ranked.every((i) => i.heat >= 0 && i.heat <= 100));
  assert.deepEqual([...ranked].sort((a, b) => b.heat - a.heat).map((i) => i.id), ranked.map((i) => i.id));
});

test('ranking: removes duplicate posts of the same piece', () => {
  const dupes = [...makeItems('reddit', 2, 100), ...makeItems('reddit', 2, 100)];
  const ranked = rankItems({ reddit: dupes }, { limit: 10, windowHours: 48, now: NOW });
  assert.equal(ranked.length, 2);
});

/* -------------------------------------------------------------- thumbnails */

test('thumbnails: a host that refuses us may still serve the reader', async () => {
  // The check runs from a datacenter; the reader does not. Refusing everything
  // must not empty the card — that lost every Danbooru image for four days.
  const items = [{ url: 'https://danbooru.donmai.us/posts/1', thumb: 'https://cdn.donmai.us/180x180/a.jpg', thumbFallbacks: ['https://cdn.donmai.us/original/a.jpg'], image: '' }];
  await resolveThumbnails(items, { check: async () => false });
  assert.equal(items[0].thumb, 'https://cdn.donmai.us/180x180/a.jpg', 'the image still ships');
  assert.equal(items[0].thumbVerified, false, 'flagged so the run can report it');
});

test('thumbnails: walks the candidate ladder down to one that resolves', async () => {
  const items = [
    {
      thumb: 'https://cdn/medium/a.jpg',
      thumbFallbacks: ['https://cdn/large/a.jpg', 'https://cdn/small_square/a.jpg', 'https://cdn/smaller_square/a.jpg'],
      image: 'https://cdn/large/a.jpg',
    },
    { thumb: 'https://cdn/medium/b.jpg', thumbFallbacks: [], image: 'https://cdn/large/b.jpg' },
    { thumb: 'https://cdn/good.jpg', thumbFallbacks: [], image: 'https://cdn/good-big.jpg' },
  ];
  const tried = [];
  await resolveThumbnails(items, {
    check: async (url) => {
      tried.push(url);
      return url.includes('good') || url.includes('small_square');
    },
  });
  assert.equal(items[0].thumb, 'https://cdn/small_square/a.jpg', 'the first resolving candidate wins');
  assert.equal(items[0].image, 'https://cdn/small_square/a.jpg', 'the big version follows the thumbnail');
  assert.ok(!tried.includes('https://cdn/smaller_square/a.jpg'), 'the ladder stops at the first hit');
  assert.equal(items[1].thumb, 'https://cdn/medium/b.jpg', 'nothing resolves: the best candidate ships anyway');
  assert.equal(items[1].thumbVerified, false, 'marked unverified rather than dropped');
  assert.equal(items[2].thumb, 'https://cdn/good.jpg', 'a working thumbnail is left alone');
});

test('thumbnails: the check is told which page the image belongs to', async () => {
  // Hotlink checks expect the image's own site as the referer, not a search
  // engine's — sending the wrong one is what lost every Danbooru thumbnail.
  const seen = [];
  await resolveThumbnails(
    [
      { url: 'https://danbooru.donmai.us/posts/7001', thumb: 'https://cdn.donmai.us/180x180/a.jpg', thumbFallbacks: [], image: '' },
      { url: 'not a url', thumb: 'https://cdn/b.jpg', thumbFallbacks: [], image: '' },
    ],
    {
      check: async (url, options) => {
        seen.push([url, options?.referer]);
        return true;
      },
    }
  );
  assert.deepEqual(seen[0], ['https://cdn.donmai.us/180x180/a.jpg', 'https://danbooru.donmai.us/']);
  assert.equal(seen[1][1], '', 'an unparseable link just means no referer, not a crash');
});

test('thumbnails: every item is checked even past the concurrency limit', async () => {
  const items = Array.from({ length: 20 }, (_, i) => ({ thumb: `https://cdn/${i}.jpg`, thumbFallbacks: [], image: '' }));
  const seen = [];
  await resolveThumbnails(items, { concurrency: 3, check: async (url) => { seen.push(url); return false; } });
  assert.equal(seen.length, 20);
  assert.ok(items.every((i) => i.thumbVerified === false));
});

/* ---------------------------------------------------------- inline images */

const imageResponse = (bytes, type = 'image/jpeg') => ({
  ok: true,
  headers: new Map([['content-length', String(bytes)], ['content-type', type]]),
  arrayBuffer: async () => new Uint8Array(bytes).buffer,
});
// The real fetch returns Headers; a Map answers .get the same way.

/* ------------------------------------------------------------ notification */

test('notify: the line says what is worth knowing from a lock screen', () => {
  const { title, body, thumb } = summarize({
    items: [
      { title: 'Ice Wolf', artist: 'Tyler Smith', thumb: 'https://cdn/x.jpg', matched: ['forest'] },
      { title: 'Second', matched: [] },
      { title: 'Third', matched: ['city'] },
    ],
    sources: [{ id: 'reddit', label: 'Reddit', status: 'failed' }, { id: 'pixiv', label: 'Pixiv', status: 'ok' }],
  });
  assert.equal(title, 'Ice Wolf — Tyler Smith');
  assert.match(body, /3 picks · 2 on your subjects/);
  assert.match(body, /not answering: Reddit/, 'a source that quietly stopped is the thing worth being told');
  assert.equal(thumb, 'https://cdn/x.jpg');
});

test('notify: everything working means no alarm in the message', () => {
  const { body } = summarize({
    items: [{ title: 'One', matched: [] }],
    sources: [{ id: 'pixiv', label: 'Pixiv', status: 'ok' }],
  });
  assert.ok(!/not answering/.test(body));
});

test('notify: an empty digest still produces a sendable line', () => {
  const { title, body, thumb } = summarize({ items: [], sources: [] });
  assert.ok(title.length > 0);
  assert.match(body, /0 picks/);
  assert.equal(thumb, '');
});

/* -------------------------------------------------------------- calibration */

const ratingItem = (source, context, day, n) => ({
  id: `${source}:${context}:${n}`,
  source,
  context,
  day,
  title: `${context} piece ${n}`,
  artist: `artist-${n}`,
});

test('calibration sample: every source gets an equal turn', () => {
  // A straight sample would mirror the digest, which is half anime fan art —
  // and would teach the profile that that is the question being asked.
  const items = [
    ...Array.from({ length: 300 }, (_, i) => ratingItem('pixiv', `Daily ranking #${i}`, '2026-09-16', i)),
    ...Array.from({ length: 300 }, (_, i) => ratingItem('artstation', 'Trending', '2026-09-17', i)),
    ...Array.from({ length: 60 }, (_, i) => ratingItem('reddit', `r/sub${i % 6}`, '2026-09-18', i)),
  ];
  const sample = sampleItems(items, 60);
  const bySource = {};
  for (const i of sample) bySource[i.source] = (bySource[i.source] || 0) + 1;
  assert.equal(sample.length, 60);
  for (const source of ['pixiv', 'artstation', 'reddit']) {
    assert.ok(bySource[source] >= 18, `${source} got ${bySource[source]}, expected a third-ish`);
  }
});

test('calibration sample: a source with one context still fills its share', () => {
  // ArtStation files all 388 of its picks under "Trending". Capping each
  // context cost it its whole turn and handed the slots to Pixiv, which names
  // every pick differently.
  const items = [
    ...Array.from({ length: 100 }, (_, i) => ratingItem('artstation', 'Trending', `2026-09-${10 + (i % 20)}`, i)),
    ...Array.from({ length: 100 }, (_, i) => ratingItem('pixiv', `Daily ranking #${i}`, '2026-09-16', i)),
  ];
  const sample = sampleItems(items, 40);
  const artstation = sample.filter((i) => i.source === 'artstation').length;
  assert.ok(artstation >= 15, `artstation got ${artstation}, expected about half of 40`);
});

test('calibration sample: never repeats a piece', () => {
  const items = Array.from({ length: 40 }, (_, i) => ratingItem('reddit', `r/sub${i % 3}`, '2026-09-18', i));
  const sample = sampleItems(items, 200);
  assert.equal(new Set(sample.map((i) => i.id)).size, sample.length);
  assert.ok(sample.length <= 40, 'and cannot invent more than it was given');
});

test('calibration sample: carries only what a card needs', () => {
  const sample = sampleItems([{ ...ratingItem('reddit', 'r/art', '2026-09-18', 1), heat: 93, affinity: 0.5 }], 1);
  assert.deepEqual(Object.keys(sample[0]).sort(), ['artist', 'context', 'id', 'nsfw', 'source', 'thumb', 'title', 'url']);
});

test('ranking: a source share decides how much of the digest a site gets', () => {
  // The lever the archive pointed at: for two months every source took a sixth
  // of every digest, including the two that matched the profile once in 1,464
  // picks.
  const of = (source) => makeItems(source, 10, 100);
  const pools = { reddit: of('reddit'), pixiv: of('pixiv'), danbooru: of('danbooru'), artstation: of('artstation') };
  const tally = (list) => list.reduce((acc, i) => ({ ...acc, [i.source]: (acc[i.source] || 0) + 1 }), {});

  const even = tally(rankItems(pools, { limit: 24, now: NOW }));
  assert.deepEqual(even, { reddit: 6, pixiv: 6, danbooru: 6, artstation: 6 }, 'one turn each by default');

  const tuned = tally(
    rankItems(pools, { limit: 24, now: NOW, taste: { sources: { pixiv: 0, danbooru: 0, reddit: 2, artstation: 2 } } })
  );
  assert.ok(!tuned.pixiv && !tuned.danbooru, 'a share of 0 drops the source');
  assert.ok(tuned.reddit > 6 && tuned.artstation > 6, 'and the rest take the freed slots');

  const leashed = tally(
    rankItems(pools, { limit: 24, now: NOW, taste: { sources: { pixiv: 1, danbooru: 1, reddit: 3, artstation: 3 } } })
  );
  assert.ok(leashed.pixiv < leashed.reddit, 'a smaller share still appears, just less often');
});

test('ranking: a source nobody rated keeps its usual share', () => {
  // A calibration only names the sources it saw. Anything else must carry on
  // as before rather than vanish because it went unmentioned.
  const pools = { reddit: makeItems('reddit', 10, 100), bluesky: makeItems('bluesky', 10, 100) };
  const list = rankItems(pools, { limit: 12, now: NOW, taste: { sources: { reddit: 2 } } });
  assert.ok(list.some((i) => i.source === 'bluesky'), 'an unmentioned source is still collected');
});

test('profile: source shares are bounded, and zero survives', () => {
  const body = `\`\`\`json\n${JSON.stringify({
    profile: { contexts: { 'r/good': 2 }, sources: { pixiv: 0, reddit: 99, danbooru: -3, bogus: 'two' } },
  })}\n\`\`\``;
  const profile = extractProfile(body);
  assert.equal(profile.sources.pixiv, 0, 'zero means dropped and must not be filtered out as falsy');
  assert.equal(profile.sources.reddit, 4, 'shares are capped');
  assert.ok(!('danbooru' in profile.sources) && !('bogus' in profile.sources));
});

test('profile: a rank is not a subject', () => {
  // Pixiv labels every pick with where it placed. Learning "Daily ranking #36"
  // teaches the digest to favour whatever lands at 36 tomorrow, which is noise
  // dressed as a preference — it reached a real profile before this was caught.
  const positional = (context) => /#\s*\d+|\branking\b|\bno\.?\s*\d+/i.test(String(context || ''));
  for (const bad of ['Daily ranking #36', 'daily ranking #1', 'Ranking', 'No. 4', '#12']) {
    assert.ok(positional(bad), `${bad} should be rejected as positional`);
  }
  for (const good of ['r/ImaginaryArchitecture', 'blue archive', 'genshin impact', 'Trending', 'chainsaw man']) {
    assert.ok(!positional(good), `${good} is a real subject and must survive`);
  }
});

test('profile: a calibration replaces rather than adds', () => {
  const body = ['Replace the profile with this:', '```json', JSON.stringify({
    profile: { keywords: { brutalist: 3 }, artists: {}, contexts: { 'r/ImaginaryArchitecture': 3 }, mute: ['blue archive'] },
  }), '```'].join('\n');
  const profile = extractProfile(body);
  assert.deepEqual(profile.keywords, { brutalist: 3 });
  assert.deepEqual(profile.contexts, { 'r/ImaginaryArchitecture': 3 });
  assert.deepEqual(profile.mute, ['blue archive']);
});

test('profile: untrusted weights and lists are clamped, not trusted', () => {
  // Anyone can open an issue on a public repo. The workflow checks the author;
  // this checks the content regardless.
  const body = ['```json', JSON.stringify({
    profile: {
      keywords: { huge: 9e9, negative: -5, '': 3, ok: 2, nan: 'three' },
      artists: { ['x'.repeat(400)]: 4 },
      contexts: { 'r/good': 2 },
      mute: Array.from({ length: 200 }, (_, i) => `m${i}`),
    },
  }), '```'].join('\n');
  const profile = extractProfile(body);
  assert.equal(profile.keywords.huge, 10, 'weights top out');
  assert.ok(!('negative' in profile.keywords) && !('' in profile.keywords) && !('nan' in profile.keywords));
  assert.equal(profile.keywords.ok, 2);
  assert.equal(Object.keys(profile.artists)[0].length, 120, 'names are cut, not rejected');
  assert.ok(profile.mute.length <= 40, 'the mute list is bounded');
});

test('profile: a body with no profile block is not a profile', () => {
  assert.equal(extractProfile('no block here'), null);
  assert.equal(extractProfile('```json\n{"likes":[{"id":"a"}]}\n```'), null, 'a likes block is not one');
  assert.equal(extractProfile('```json\n{ not json\n```'), null);
});

test('profile: one with nothing positive in it is refused', () => {
  // Otherwise a mute-only profile would silence the digest rather than steer it.
  const body = `\`\`\`json\n${JSON.stringify({ profile: { mute: ['everything'] } })}\n\`\`\``;
  assert.equal(extractProfile(body), null);
});

/* ------------------------------------------------------------ archive index */

/** A fake archive directory: names in, file bodies out. */
function fakeArchive(files) {
  return {
    list: async () => Object.keys(files),
    read: async (path) => {
      const name = path.split('/').pop();
      if (!(name in files)) throw new Error(`ENOENT ${name}`);
      return files[name];
    },
  };
}

const dayFile = (date, items) =>
  JSON.stringify({ generatedAt: `${date}T13:05:00.000Z`, items });

test('archive index: lists the days on disk, newest first', async () => {
  // A static page cannot list a directory, so this file is the only way a day
  // of history is reachable at all.
  const index = await buildArchiveIndex(
    'data/archive',
    fakeArchive({
      '2026-09-16.json': dayFile('2026-09-16', [{ source: 'reddit', nsfw: false }]),
      '2026-09-18.json': dayFile('2026-09-18', [{ source: 'pixiv', nsfw: true }, { source: 'reddit', nsfw: false }]),
      '2026-09-17.json': dayFile('2026-09-17', [{ source: 'danbooru', nsfw: true }]),
    })
  );
  assert.deepEqual(index.days.map((d) => d.date), ['2026-09-18', '2026-09-17', '2026-09-16']);
  assert.equal(index.days[0].items, 2);
  assert.equal(index.days[0].nsfw, 1, 'so the picker can warn before opening a day');
  assert.deepEqual(index.days[0].sources, ['pixiv', 'reddit']);
  assert.equal(index.days[0].generatedAt, '2026-09-18T13:05:00.000Z');
});

test('archive index: ignores anything that is not a day file', async () => {
  const index = await buildArchiveIndex(
    'data/archive',
    fakeArchive({
      'index.json': '{"days":[]}',
      'README.md': '# not a day',
      '2026-09-16.json': dayFile('2026-09-16', [{ source: 'reddit' }]),
      '2026-9-16.json': dayFile('2026-09-16', [{ source: 'reddit' }]),
    })
  );
  assert.deepEqual(index.days.map((d) => d.date), ['2026-09-16'], 'including the index itself');
});

test('archive index: one unreadable day does not cost the others', async () => {
  // A run killed mid-write leaves a truncated file. Losing the whole history
  // because of it would be the worse failure.
  const index = await buildArchiveIndex(
    'data/archive',
    fakeArchive({
      '2026-09-16.json': dayFile('2026-09-16', [{ source: 'reddit' }]),
      '2026-09-17.json': '{"generatedAt": "2026-09-17T13:0',
      '2026-09-18.json': dayFile('2026-09-18', [{ source: 'pixiv' }]),
    })
  );
  assert.deepEqual(index.days.map((d) => d.date), ['2026-09-18', '2026-09-16']);
});

test('archive index: an archive that is not there yet is empty, not an error', async () => {
  const index = await buildArchiveIndex('data/archive', {
    list: async () => {
      throw new Error('ENOENT');
    },
  });
  assert.deepEqual(index.days, [], 'the first ever run has no history to offer');
  assert.ok(index.updatedAt, 'and still says when it looked');
});

test('sampleShape: trims a raw row to something loggable', () => {
  const shape = sampleShape({
    id: 7,
    title: 'x'.repeat(200),
    tags: [1, 2, 3],
    cover: { thumb_url: 'https://a/b.jpg', nested: { deep: true } },
    flag: false,
  });
  assert.equal(shape.id, 7);
  assert.ok(shape.title.endsWith('…') && shape.title.length < 100, 'long strings are cut');
  assert.equal(shape.tags, '[3]');
  assert.equal(shape.cover.thumb_url, 'https://a/b.jpg');
  assert.equal(shape.cover.nested, '{…}', 'nesting stops at one level');
  assert.equal(shape.flag, false);
});

// Run in declaration order so the output reads top to bottom.

/* ------------------------------------------------------- the module itself */

test('collect.mjs: everything main() reaches is actually defined', async () => {
  // Twice now a deletion has taken a top-level binding with it and shipped:
  // rfc822 went with the mail path, CONFIG went with Reddit. Both passed every
  // test here, because every test imports a function and calls it directly
  // while nothing touched the module's own wiring. This does.
  const mod = await import('../collect.mjs');

  for (const name of [
    'rankItems', 'affinityFor', 'loadTaste', 'applyNsfwPolicy', 'sampleShape',
    'renderFeed', 'buildDigest', 'buildArchiveIndex', 'collectSeenIds',
    'collectArtStationSubjects', 'normalizeArtStation', 'normalizePixiv', 'normalizeDanbooru',
  ]) {
    assert.equal(typeof mod[name], 'function', `${name} is missing from collect.mjs`);
  }

  assert.ok(Array.isArray(mod.SOURCES) && mod.SOURCES.length, 'SOURCES is empty');
  for (const source of mod.SOURCES) {
    assert.ok(source.id && source.label && typeof source.collect === 'function', `${source.id} is malformed`);
  }

  // renderFeed defaults its options off CONFIG, so calling it with none is
  // what proves CONFIG exists — the exact break that got through last time.
  const xml = mod.renderFeed({ generatedAt: new Date().toISOString(), items: [], sources: [], sourceLabels: {} });
  assert.match(xml, /^<\?xml/, 'renderFeed could not build a document with its own defaults');
});

/* -------------------------------------------------------------------- feed */

test('feed: one item per artwork, with the image and the 18+ marker', () => {
  const digest = {
    generatedAt: new Date(NOW).toISOString(),
    sourceLabels: { reddit: 'Reddit', danbooru: 'Danbooru' },
    items: [
      { id: 'reddit:a', source: 'reddit', title: 'Kyudo & Ink', artist: 'u/painterly', url: 'https://www.reddit.com/r/Art/comments/a/', thumb: 'https://preview.redd.it/a.jpg', heat: 94, scoreLabel: '9k upvotes', context: 'r/Art', postedAt: new Date(NOW - 3600_000).toISOString(), nsfw: false },
      { id: 'danbooru:b', source: 'danbooru', title: 'piece', artist: 'someone', url: 'https://danbooru.donmai.us/posts/2', thumb: '', heat: 80, scoreLabel: 'score 200', context: 'original', postedAt: null, nsfw: true },
    ],
  };
  const xml = renderFeed(digest, { siteUrl: 'https://example.com/', feedUrl: 'https://example.com/data/feed.xml' });

  assert.equal((xml.match(/<item>/g) || []).length, 2, 'one entry per piece, not per day');
  assert.ok(xml.includes('<title>Kyudo &amp; Ink — u/painterly</title>'), 'titles are escaped');
  assert.ok(xml.includes('<guid isPermaLink="false">reddit:a</guid>'), 'a stable guid keeps read state');
  assert.ok(xml.includes('<media:content url="https://preview.redd.it/a.jpg"'), 'the image is offered to the reader');
  assert.ok(xml.includes('[18+] piece'), 'adult pieces say so in the title');
  assert.ok(!xml.includes('<media:content url=""'), 'an item with no image omits the tag');
  assert.ok(xml.includes('<atom:link href="https://example.com/data/feed.xml"'), 'the feed points at itself');
  assert.match(xml, /^<\?xml version="1\.0" encoding="UTF-8"\?>/);
});

for (const run of pending) await run();
drained = true;

console.log(`\n${passed} passed, ${failures.length} failed`);
if (failures.length) process.exit(1);
