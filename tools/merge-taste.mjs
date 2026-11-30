#!/usr/bin/env node
/**
 * Folds pieces you hearted in the gallery into taste.json.
 *
 *   node tools/merge-taste.mjs <issue-body-file> [taste.json]
 *
 * The gallery cannot POST anywhere, so it hands you a prefilled issue and this
 * reads the JSON block out of it. The body is untrusted input — anyone can open
 * an issue on a public repo — so the workflow checks who wrote it and this
 * takes only the fields it understands, with every weight bounded.
 */

import { readFile, writeFile } from 'node:fs/promises';
import { itemWords } from '../collect.mjs';
import { buildCorpus, corpusShare } from './corpus.mjs';

const MAX_WEIGHT = 10;
const MAX_LIKES = 200;
const MAX_TERMS = 400;
const MAX_MUTE = 40;

/** The first fenced JSON block, or nothing. */
export function extractLikes(body) {
  const block = String(body || '').match(/```json\s*([\s\S]*?)```/i);
  if (!block) return [];
  let parsed;
  try {
    parsed = JSON.parse(block[1]);
  } catch {
    return [];
  }
  const likes = Array.isArray(parsed) ? parsed : parsed?.likes;
  if (!Array.isArray(likes)) return [];
  return likes.slice(0, MAX_LIKES).map((like) => ({
    id: String(like?.id ?? '').slice(0, 200),
    artist: String(like?.artist ?? '').slice(0, 120),
    context: String(like?.context ?? '').slice(0, 120),
    title: String(like?.title ?? '').slice(0, 300),
    tags: Array.isArray(like?.tags) ? like.tags.slice(0, 12).map((t) => String(t).slice(0, 60)) : [],
  }));
}

/** A weight table from untrusted input: names and numbers, both bounded. */
function cleanTable(raw, max) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  return Object.fromEntries(
    Object.entries(raw)
      .map(([name, weight]) => [String(name).trim().slice(0, 120), Number(weight)])
      .filter(([name, weight]) => name && Number.isFinite(weight) && weight > 0)
      .map(([name, weight]) => [name, Math.round(Math.min(MAX_WEIGHT, weight) * 100) / 100])
      .sort((a, b) => b[1] - a[1])
      .slice(0, max)
  );
}

/**
 * A whole profile out of the issue, for the calibration page to replace rather
 * than add to.
 *
 * Merging is right for hearts: each one is another yes on top of what is known.
 * It is wrong for a calibration, whose whole point is that the profile being
 * merged into was a guess — two months of digests matched it 7% of the time.
 * Adding to a wrong profile keeps it wrong, so this replaces.
 *
 * The body is untrusted either way. The workflow checks who wrote it; this
 * takes only the four fields it understands, with every weight and list bounded.
 */
export function extractProfile(body) {
  const block = String(body || '').match(/```json\s*([\s\S]*?)```/i);
  if (!block) return null;
  let parsed;
  try {
    parsed = JSON.parse(block[1]);
  } catch {
    return null;
  }
  const profile = parsed?.profile;
  if (!profile || typeof profile !== 'object' || Array.isArray(profile)) return null;

  const mute = (Array.isArray(profile.mute) ? profile.mute : [])
    .map((term) => String(term).trim().slice(0, 120))
    .filter(Boolean)
    .slice(0, MAX_MUTE);

  // Source shares decide how much of the digest each site gets, so 0 is
  // meaningful here where it is dropped everywhere else, and the ceiling is
  // low: this sets a share of 24 slots, not a score.
  const sources = {};
  if (profile.sources && typeof profile.sources === 'object' && !Array.isArray(profile.sources)) {
    for (const [name, weight] of Object.entries(profile.sources).slice(0, 20)) {
      const key = String(name).trim().slice(0, 60);
      const n = Number(weight);
      if (key && Number.isFinite(n) && n >= 0) sources[key] = Math.min(4, Math.round(n));
    }
  }

  const next = {
    keywords: cleanTable(profile.keywords, MAX_TERMS),
    artists: cleanTable(profile.artists, MAX_TERMS),
    contexts: cleanTable(profile.contexts, MAX_TERMS),
    sources,
    mute: [...new Set(mute)],
  };

  // A profile with nothing positive in it would silence the digest rather than
  // steer it, so it is treated as no profile at all.
  const positives =
    Object.keys(next.keywords).length + Object.keys(next.artists).length + Object.keys(next.contexts).length;
  return positives ? next : null;
}

const bump = (table, key, by = 1) => {
  const name = String(key || '').trim();
  if (!name) return;
  table[name] = Math.min(MAX_WEIGHT, (Number(table[name]) || 0) + by);
};

/** Adds what the likes say to a profile, without disturbing what is already there. */
/** A context that names a rank rather than a subject: Pixiv labels every pick
 *  "Daily ranking #42", which describes where it placed and nothing else. */
const isPositional = (context) => /#\s*\d+|\branking\b|\bno\.?\s*\d+/i.test(String(context || ''));

/** Danbooru tags an unknown artist; a placeholder is not a person. */
const PLACEHOLDERS = new Set(['anon', 'anonymous', 'unknown', 'various', 'n/a', 'none', 'artist request']);

/** A source's own label is not a subject either. */
const isSourceLabel = (context) => /^(trending|top today|latest)$/i.test(String(context || '').trim());

export function mergeLikes(taste, likes, { corpus = [], ceiling = 0.08 } = {}) {
  const base = {
    keywords: { ...(taste.keywords || {}) },
    artists: { ...(taste.artists || {}) },
    contexts: { ...(taste.contexts || {}) },
  };
  // Counted apart from the profile, so that what the likes say can be judged
  // and scaled on its own before it is allowed anywhere near what is already
  // there. Folding them into one table is what let 39 hearts demote a word
  // distilled from 3,000 likes.
  const gained = { keywords: {}, artists: {}, contexts: {} };
  // Counted apart from weight: a tag contributes 1 and a title word 0.5, so
  // a floor on weight alone would demand four sightings of a title word and
  // two of a tag for the same reason.
  const seen = {};

  for (const like of likes) {
    const artist = String(like.artist || '').replace(/^u\//, '').trim();
    if (artist && !PLACEHOLDERS.has(artist.toLowerCase())) bump(gained.artists, artist, 1);
    // "Daily ranking #42" would teach the digest to favour whatever lands at
    // 42 tomorrow, and "Trending" would boost a whole source twice over.
    if (like.context && !isPositional(like.context) && !isSourceLabel(like.context)) {
      bump(gained.contexts, like.context, 1);
    }
    // Tags are deliberate vocabulary; words from a title are a weaker guess.
    for (const tag of like.tags) {
      const term = String(tag).toLowerCase().trim();
      if (!term) continue;
      bump(gained.keywords, term, 1);
      seen[term] = (seen[term] || 0) + 1;
    }
    for (const word of itemWords({ title: like.title })) {
      bump(gained.keywords, word, 0.5);
      seen[word] = (seen[word] || 0) + 1;
    }
  }

  /**
   * A tag has to clear two bars to become a keyword.
   *
   * Repeat evidence, because one appearance in a batch this small is a
   * coincidence: a single heart drags in every tag the piece happened to
   * carry, down to "鳴潮1000users入り", which is a bookmark count.
   *
   * And a share of the stream under the ceiling, because frequency in the
   * likes measures how common a tag is on the platform, not how much you
   * like it. "1girl" and "breasts" are each on one archived pick in six, so
   * they would hand every anime piece the same bonus and rank nothing among
   * them — while outweighing "environment", which is on one in twenty-seven.
   *
   * Artists and contexts are exempt: there are few of them per batch, and one
   * deliberate heart on a named artist or a named series is already a signal.
   */
  const repeats = Math.max(2, Math.round(likes.length * 0.02));
  gained.keywords = Object.fromEntries(
    Object.entries(gained.keywords).filter(
      ([term]) =>
        (term in base.keywords || (seen[term] || 0) >= repeats) && corpusShare(term, corpus) <= ceiling
    )
  );

  /**
   * Scale what the likes gained into the band the scorer uses, then add.
   *
   * affinityFor divides the total by a saturation constant of 6, so a single
   * term at weight 10 maxes the score by itself. Letting counts accumulate
   * unscaled is what once pinned 58% of the archive at the ceiling, where
   * taste became a flat bonus and ranked nothing.
   */
  const add = (into, from, { peak, keep }) => {
    const entries = Object.entries(from)
      .filter(([, w]) => w > 0)
      .sort((a, b) => b[1] - a[1])
      .slice(0, keep);
    const max = entries.length ? entries[0][1] : 0;
    const out = { ...into };
    for (const [term, weight] of entries) {
      const earned = Math.max(0.25, Math.round((weight / max) * peak * 100) / 100);
      // Never below what the term already had: a merge adds evidence, and no
      // batch of likes is a reason to think less of a word than before.
      out[term] = Math.min(MAX_WEIGHT, Math.max(Number(out[term]) || 0, earned));
    }
    return Object.fromEntries(
      Object.entries(out)
        .sort((a, b) => b[1] - a[1])
        .slice(0, keep)
    );
  };

  return {
    keywords: add(base.keywords, gained.keywords, { peak: 2, keep: MAX_TERMS }),
    // An artist is tripled inside affinityFor, so its peak is a third of a
    // keyword's to land in the same place.
    artists: add(base.artists, gained.artists, { peak: 0.7, keep: MAX_TERMS }),
    contexts: add(base.contexts, gained.contexts, { peak: 3, keep: MAX_TERMS }),
    sources: { ...(taste.sources || {}) },
    mute: [...new Set(taste.mute || [])],
  };
}

async function main() {
  const [bodyPath, tastePath = new URL('../taste.json', import.meta.url).pathname] = process.argv.slice(2);
  if (!bodyPath) {
    console.error('usage: node tools/merge-taste.mjs <issue-body-file> [taste.json]');
    process.exit(2);
  }

  const body = await readFile(bodyPath, 'utf8');

  let current = {};
  try {
    current = JSON.parse(await readFile(tastePath, 'utf8'));
  } catch {
    /* no profile yet is fine */
  }
  const comment = current._comment;

  // A calibration replaces; hearts add. Replacement is checked for first,
  // because a calibration body also parses as a likes block would.
  const profile = extractProfile(body);
  if (profile) {
    if (comment) profile._comment = comment;
    await writeFile(tastePath, `${JSON.stringify(profile, null, 2)}\n`);
    const dropped = Object.entries(profile.sources).filter(([, w]) => w === 0).map(([s]) => s);
    console.log(
      `Replaced the profile from a calibration: ${Object.keys(profile.contexts).length} contexts, ` +
        `${Object.keys(profile.keywords).length} keywords, ${Object.keys(profile.artists).length} artists, ` +
        `${profile.mute.length} muted` +
        (dropped.length ? `, and no longer collecting from ${dropped.join(', ')}` : '') +
        '.'
    );
    return;
  }

  const likes = extractLikes(body);
  if (!likes.length) {
    console.log('No usable likes or profile block found; leaving taste.json alone.');
    return;
  }

  // Without the archive every word rates rare and the ceiling lets them all
  // through, so the corpus is built before anything is weighed.
  const corpus = await buildCorpus();
  const merged = mergeLikes(current, likes, { corpus });
  if (comment) merged._comment = comment;

  await writeFile(tastePath, `${JSON.stringify(merged, null, 2)}\n`);
  console.log(
    `Merged ${likes.length} like(s): ${Object.keys(merged.artists).length} artists, ` +
      `${Object.keys(merged.keywords).length} keywords, ${Object.keys(merged.contexts).length} contexts.`
  );
  if (corpus.length) {
    console.log(`Checked each word against ${corpus.length} past picks for whether it discriminates.`);
  } else {
    console.log('No archive to check words against, so every word was taken at face value.');
  }
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  main().catch((err) => {
    console.error(err.message);
    process.exitCode = 1;
  });
}
