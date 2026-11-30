/**
 * The archive, read as a measure of whether a word discriminates.
 *
 * Frequency in what you like is only half the question. The other half is
 * whether the word tells two pieces apart, and the only honest answer comes
 * from the stream the digest actually shows.
 */

/**
 * How much of a stream of picks a word would match.
 *
 * "daily" earned a real weight from the likes and then matched 26% of every
 * digest, since Pixiv labels every pick "Daily ranking #N". "1girl" rides on
 * one anime illustration in six. A word like that adds a flat bonus to a
 * whole genre and ranks nothing inside it.
 */
export function corpusShare(term, corpus) {
  if (!corpus?.length) return 0;
  const needle = String(term).toLowerCase();
  const re = needle.includes(' ')
    ? null
    : new RegExp(`(^|[^a-z0-9])${needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^a-z0-9]|$)`);
  let hits = 0;
  for (const text of corpus) if (re ? re.test(text) : text.includes(needle)) hits++;
  return hits / corpus.length;
}

/** One lowercased haystack per archived pick: everything the digest matches on. */
export const itemText = (item) =>
  [item?.title, item?.artist, item?.context, (item?.tags || []).join(' ')]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();

/**
 * Every pick the archive ever showed, as text.
 *
 * Tags are included because tags are most of what the scorer reads on a
 * Pixiv or Danbooru pick; a corpus without them would rate "1girl" rare and
 * let it straight back in.
 */
export async function buildCorpus(dir = new URL('../data/archive/', import.meta.url).pathname) {
  const corpus = [];
  try {
    const { readdir, readFile } = await import('node:fs/promises');
    const names = (await readdir(dir)).filter((n) => /^\d{4}-\d{2}-\d{2}\.json$/.test(n));
    for (const name of names) {
      try {
        const day = JSON.parse(await readFile(dir + name, 'utf8'));
        for (const item of day.items || []) corpus.push(itemText(item));
      } catch {
        // One unreadable day is not a reason to rate every word rare.
      }
    }
  } catch {
    // No archive is fine: every word then passes, as it did before there was one.
  }
  return corpus;
}
