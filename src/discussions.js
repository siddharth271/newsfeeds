import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { canonicalUrl } from './text.js';

// Hacker News threads about the biggest stories, from HN's free search API (Algolia, no
// key, 10,000 requests an hour). The front-page feed rarely links news sites, so each
// story's links are looked up instead. Answers are cached, so a run asks about a link
// at most once in CHECK_AGAIN_MS.
const SEARCH = 'https://hn.algolia.com/api/v1/search';
const STORIES_LOOKED_UP = 60;
const LINKS_PER_STORY = 3;
const CONCURRENCY = 8;
const TIMEOUT_MS = 6000;
const CHECK_AGAIN_MS = 45 * 60 * 1000;
const CACHE_DAYS = 8;
const DAY = 24 * 60 * 60 * 1000;
// A thread more than this far from the story's date is about an older article at the same address
const MAX_GAP_DAYS = 7;
const MIN_POINTS = 10;

/** The busiest HN thread among search hits for exactly this link, or null. */
export function bestThread(hits = [], url, publishedAt) {
  const published = Date.parse(publishedAt);
  let best = null;
  for (const hit of hits) {
    if (!hit?.url || canonicalUrl(hit.url) !== url) continue;
    if ((hit.points ?? 0) < MIN_POINTS) continue;
    if (Number.isFinite(published) && Math.abs(hit.created_at_i * 1000 - published) > MAX_GAP_DAYS * DAY) continue;
    if (!best || hit.points > best.points) best = hit;
  }
  return best && {
    site: 'Hacker News',
    url: `https://news.ycombinator.com/item?id=${best.objectID}`,
    points: best.points,
    comments: best.num_comments ?? 0,
  };
}

/** Puts a thread into a story's discussions, keeping the busier one per site. */
export function mergeDiscussion(story, thread) {
  const others = (story.discussions ?? []).filter(entry => entry.site !== thread.site);
  const current = (story.discussions ?? []).find(entry => entry.site === thread.site);
  const kept = current && (current.points ?? 0) >= thread.points ? current : thread;
  story.discussions = [kept, ...others].sort((a, b) => (b.points ?? -1) - (a.points ?? -1));
}

async function search(url) {
  const query = new URLSearchParams({ query: url, restrictSearchableAttributes: 'url', tags: 'story', hitsPerPage: '5' });
  const response = await fetch(`${SEARCH}?${query}`, { signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return (await response.json()).hits ?? [];
}

/** Adds Hacker News threads to the highest-impact stories. Returns lookup counts. */
export async function enrichDiscussions(stories, cachePath, now = Date.now(), lookup = search) {
  let cache = {};
  try {
    cache = JSON.parse(await readFile(cachePath, 'utf8'));
  } catch {
    // First run
  }

  const chosen = [...stories].sort((a, b) => (b.impact ?? 0) - (a.impact ?? 0)).slice(0, STORIES_LOOKED_UP);
  const jobs = chosen.flatMap(story => [story, ...(story.related ?? [])]
    .slice(0, LINKS_PER_STORY)
    .map(report => ({ story, url: report.url, publishedAt: report.published_date ?? story.published_date })));

  let looked = 0;
  let next = 0;
  await Promise.all(Array.from({ length: CONCURRENCY }, async () => {
    while (next < jobs.length) {
      const job = jobs[next];
      next += 1;
      let entry = cache[job.url];
      if (!entry || now - entry.checkedAt > CHECK_AGAIN_MS) {
        try {
          entry = { checkedAt: now, thread: bestThread(await lookup(job.url), job.url, job.publishedAt) };
          cache[job.url] = entry;
          looked += 1;
        } catch {
          continue;
        }
      }
      if (entry.thread) mergeDiscussion(job.story, entry.thread);
    }
  }));
  const found = chosen.filter(story => story.discussions?.some(entry => entry.site === 'Hacker News')).length;

  for (const [url, entry] of Object.entries(cache)) {
    if (now - entry.checkedAt > CACHE_DAYS * DAY) delete cache[url];
  }
  await mkdir(path.dirname(cachePath), { recursive: true });
  await writeFile(cachePath, JSON.stringify(cache));
  return { looked_up: looked, stories_with_threads: found };
}
