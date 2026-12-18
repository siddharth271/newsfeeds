import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

// Package security advisories from GitHub's public advisory database. In Actions the
// workflow's own token raises the limit from 60 to 1,000 requests an hour; locally it
// works without one. A failure keeps the last good copy from the cache.
const API = 'https://api.github.com/advisories';
const DAY = 24 * 60 * 60 * 1000;
const ADVISORY_DAYS = 14;
const MALWARE_DAYS = 7;
const MALWARE_PAGES = 6;
const MALWARE_EXAMPLES = 4;
const SUMMARY_CHARS = 200;
const TIMEOUT_MS = 20000;

async function getPage(query, token) {
  const headers = { Accept: 'application/vnd.github+json', 'User-Agent': 'LitzBot/1.0', 'X-GitHub-Api-Version': '2022-11-28' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const response = await fetch(`${API}?${new URLSearchParams(query)}`, { headers, signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.json();
}

const packagesOf = advisory => (advisory.vulnerabilities ?? [])
  .map(item => item.package)
  .filter(pkg => pkg?.ecosystem && pkg?.name);

/**
 * Which stack items an advisory concerns. A tool matches high and critical advisories
 * that name one of its packages ("npm:next", or a prefix ending in "*"); a language
 * matches critical advisories anywhere in its ecosystem.
 */
export function stackForAdvisory(advisory, catalog) {
  const packages = packagesOf(advisory);
  const ids = [];
  for (const item of catalog) {
    const byPackage = (item.packages ?? []).some(spec => {
      const [ecosystem, name] = spec.split(/:(.*)/);
      return packages.some(pkg => pkg.ecosystem === ecosystem
        && (name.endsWith('*') ? pkg.name.startsWith(name.slice(0, -1)) : pkg.name === name));
    });
    const byEcosystem = advisory.severity === 'critical' && !!item.ecosystem
      && packages.some(pkg => pkg.ecosystem === item.ecosystem);
    if (byPackage || byEcosystem) ids.push(item.id);
  }
  return ids;
}

/** The advisories the app shows: recent, serious, and about something in the catalog. */
export function shapeAdvisories(advisories, catalog, now) {
  const seen = new Set();
  return advisories
    .filter(advisory => now - Date.parse(advisory.published_at) <= ADVISORY_DAYS * DAY && !seen.has(advisory.ghsa_id) && seen.add(advisory.ghsa_id))
    .map(advisory => {
      const packages = packagesOf(advisory);
      const fixed = (advisory.vulnerabilities ?? []).map(item => item.first_patched_version).filter(Boolean);
      return {
        id: advisory.ghsa_id,
        summary: (advisory.summary ?? '').slice(0, SUMMARY_CHARS),
        severity: advisory.severity,
        cve: advisory.cve_id ?? null,
        ecosystem: packages[0]?.ecosystem ?? null,
        packages: [...new Set(packages.map(pkg => pkg.name))].slice(0, 5),
        fixed_in: [...new Set(fixed)].slice(0, 3),
        published_date: advisory.published_at,
        url: advisory.html_url,
        stack: stackForAdvisory(advisory, catalog),
      };
    })
    .filter(advisory => advisory.stack.length > 0 && /^https:\/\/github\.com\/advisories\//.test(advisory.url))
    .sort((a, b) => b.published_date.localeCompare(a.published_date));
}

/** How many malicious packages were found per ecosystem this week, with a few names. */
export function malwareSummary(advisories, now) {
  const byEcosystem = new Map();
  for (const advisory of advisories) {
    if (now - Date.parse(advisory.published_at) > MALWARE_DAYS * DAY) continue;
    for (const pkg of packagesOf(advisory)) {
      const entry = byEcosystem.get(pkg.ecosystem) ?? { ecosystem: pkg.ecosystem, count: 0, examples: [] };
      entry.count += 1;
      if (entry.examples.length < MALWARE_EXAMPLES && !entry.examples.includes(pkg.name)) entry.examples.push(pkg.name);
      byEcosystem.set(pkg.ecosystem, entry);
    }
  }
  return [...byEcosystem.values()].sort((a, b) => b.count - a.count);
}

/** Fetches serious advisories and the week's malware reports. Falls back to the cache. */
export async function loadAdvisories(catalog, cachePath, now = Date.now(), token = process.env.GITHUB_TOKEN, get = getPage) {
  const since = new Date(now - ADVISORY_DAYS * DAY).toISOString().slice(0, 10);
  const malwareSince = new Date(now - MALWARE_DAYS * DAY).toISOString().slice(0, 10);
  try {
    const [critical, high] = await Promise.all(['critical', 'high'].map(severity =>
      get({ type: 'reviewed', severity, per_page: '100', published: `>=${since}` }, token)));
    const malware = [];
    for (let page = 1; page <= MALWARE_PAGES; page += 1) {
      const batch = await get({ type: 'malware', per_page: '100', page: String(page), published: `>=${malwareSince}` }, token);
      malware.push(...batch);
      if (batch.length < 100) break;
    }
    const result = { advisories: shapeAdvisories([...critical, ...high], catalog, now), malware: malwareSummary(malware, now) };
    await mkdir(path.dirname(cachePath), { recursive: true });
    await writeFile(cachePath, JSON.stringify(result));
    return { ...result, fresh: true };
  } catch (error) {
    console.error(`Advisories failed: ${error.message}`);
    try {
      return { ...JSON.parse(await readFile(cachePath, 'utf8')), fresh: false };
    } catch {
      return { advisories: [], malware: [], fresh: false };
    }
  }
}
