#!/usr/bin/env node
/**
 * Is Reddit refusing us, or is a name in the list dead?
 *
 * Ten days of nothing, and the error carries both 429 and 404. Those mean
 * opposite things: 429 is Reddit throttling the runner, 404 is a subreddit
 * that is gone or gone private — and one dead name inside a multireddit can
 * take its whole group down with it, which would look exactly like this.
 *
 * Asks one subreddit at a time, slowly, and reports each separately.
 */

const BOT_UA = 'art-digest/1.0 (+https://github.com/JasonLayel/art-digest)';
const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';

const SUBS = (process.env.PROBE_SUBS || 'Art,conceptart,ImaginaryArchitecture,ImaginaryCityscapes,ImaginaryLandscapes,ImaginaryWildlands,ImaginaryMythology,DigitalArt,painting,rule34')
  .split(',').map((s) => s.trim()).filter(Boolean);

const ask = async (url, ua) => {
  try {
    const res = await fetch(url, { headers: { 'User-Agent': ua }, signal: AbortSignal.timeout(20_000) });
    const text = await res.text();
    let n = null;
    try { n = (JSON.parse(text)?.data?.children || []).length; } catch { n = (text.match(/<entry>/g) || []).length || null; }
    return { status: res.status, n };
  } catch (err) {
    return { status: 'error', note: err.message.slice(0, 40) };
  }
};

const out = ['## Is Reddit refusing us, or is a name dead?', ''];

// One slow request first: if even this fails, grouping is not the problem.
const single = await ask(`https://www.reddit.com/r/${SUBS[0]}/top.json?t=day&limit=5&raw_json=1`, BROWSER_UA);
out.push(`A single request for \`r/${SUBS[0]}\`: **${single.status}**${single.n != null ? ` (${single.n} posts)` : ''}`, '');

out.push('| subreddit | json | rss | verdict |', '|---|---|---|---|');
for (const sub of SUBS) {
  const json = await ask(`https://www.reddit.com/r/${sub}/top.json?t=day&limit=5&raw_json=1`, BROWSER_UA);
  await new Promise((r) => setTimeout(r, 2500));
  const rss = await ask(`https://www.reddit.com/r/${sub}/top.rss?t=day&limit=5`, BROWSER_UA);
  await new Promise((r) => setTimeout(r, 2500));
  const verdict =
    json.status === 404 || rss.status === 404 ? '**gone or private**'
      : json.status === 200 || rss.status === 200 ? 'reachable'
      : json.status === 429 && rss.status === 429 ? 'throttled'
      : 'unclear';
  out.push(`| r/${sub} | ${json.status}${json.n != null ? ` (${json.n})` : ''} | ${rss.status}${rss.n != null ? ` (${rss.n})` : ''} | ${verdict} |`);
}

out.push('', '### Does the bot user-agent fare differently?', '');
const asBot = await ask(`https://www.reddit.com/r/${SUBS[0]}/top.json?t=day&limit=5&raw_json=1`, BOT_UA);
out.push(`- browser UA: **${single.status}** · declared bot UA: **${asBot.status}**`);
out.push(
  '',
  single.status === 429 && asBot.status === 429
    ? '> Both refused on a single slow request, so this is the runner being blocked, not the pacing or the grouping. Only credentials, or collecting from somewhere else, will change it.'
    : '> At least one route answered, so the shape of the requests is worth fixing before giving up on Reddit.'
);

const text = out.join('\n');
console.log(text);
if (process.env.GITHUB_STEP_SUMMARY) {
  const { appendFileSync } = await import('node:fs');
  appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${text}\n`);
}
