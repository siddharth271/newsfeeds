import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

// EPSS, from FIRST.org: the chance a flaw is exploited in the next 30 days, from 0 to 1.
// Free, no key. Scores change once a day, so they are cached for the day.
const API = 'https://api.first.org/data/v1/epss';
const BATCH = 100;
const TIMEOUT_MS = 15000;

async function fetchScores(cves) {
  const response = await fetch(`${API}?cve=${cves.join(',')}&limit=${BATCH}`, { signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const { data = [] } = await response.json();
  return data.map(row => [row.cve, { epss: Number(Number(row.epss).toFixed(4)), percentile: Number(Number(row.percentile).toFixed(4)) }]);
}

/** The highest score among an item's CVEs, or null when none has one. */
export function bestScore(cves = [], scores = {}) {
  let best = null;
  for (const cve of cves) {
    const score = scores[cve];
    if (score && (!best || score.epss > best.epss)) best = score;
  }
  return best;
}

/**
 * Adds `epss` and `epss_percentile` to stories with CVEs and to radar entries.
 * A failure leaves items without scores. Returns how many items got one.
 */
export async function enrichEpss(stories, radar, cachePath, now = Date.now(), lookup = fetchScores) {
  const today = new Date(now).toISOString().slice(0, 10);
  let cache = { date: today, scores: {} };
  try {
    const saved = JSON.parse(await readFile(cachePath, 'utf8'));
    if (saved.date === today) cache = saved;
  } catch {
    // First run of the day
  }

  const wanted = new Set([...stories.flatMap(story => story.cves ?? []), ...radar.map(entry => entry.cve)]);
  const missing = [...wanted].filter(cve => !(cve in cache.scores));
  for (let start = 0; start < missing.length; start += BATCH) {
    const batch = missing.slice(start, start + BATCH);
    try {
      const found = new Map(await lookup(batch));
      // CVEs EPSS doesn't know yet are remembered as null, so they aren't asked about again today
      for (const cve of batch) cache.scores[cve] = found.get(cve) ?? null;
    } catch (error) {
      console.error(`EPSS lookup failed: ${error.message}`);
      break;
    }
  }

  let scored = 0;
  const apply = (item, cves) => {
    const score = bestScore(cves, cache.scores);
    if (!score) return;
    item.epss = score.epss;
    item.epss_percentile = score.percentile;
    scored += 1;
  };
  for (const story of stories) if (story.cves?.length) apply(story, story.cves);
  for (const entry of radar) apply(entry, [entry.cve]);

  await mkdir(path.dirname(cachePath), { recursive: true });
  await writeFile(cachePath, JSON.stringify(cache));
  return scored;
}
