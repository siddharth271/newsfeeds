import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

// CISA's Known Exploited Vulnerabilities catalog: flaws attackers are using right now.
// Free, no key. It is about 2 MB, so it is only downloaded again when CISA changes it.
const KEV_URL = 'https://www.cisa.gov/sites/default/files/feeds/known_exploited_vulnerabilities.json';
const RADAR_DAYS = 30;
const DAY = 24 * 60 * 60 * 1000;
const DESCRIPTION_CHARS = 260;

const CVE = /\bCVE-\d{4}-\d{4,7}\b/gi;
const EXPLOITED = /\b(actively exploited|exploited in the wild|active exploitation|exploited as (?:a )?zero-days?|zero-day attacks?|exploited zero-days?)\b/i;
const CVSS = /\bCVSS(?:\s*v\d(?:\.\d)?)?(?:\s*(?:base\s*)?score)?(?:\s*(?:of|:))?\s*(\d{1,2}(?:\.\d)?)\b/gi;

/** Every CVE ID in a text, upper-cased and without repeats. */
export function findCves(text = '') {
  return [...new Set((text.match(CVE) ?? []).map(id => id.toUpperCase()))];
}

/** The highest CVSS score quoted in a text, or null. */
export function findCvss(text = '') {
  let best = null;
  for (const match of text.matchAll(CVSS)) {
    const score = Number(match[1]);
    if (score >= 0 && score <= 10 && (best === null || score > best)) best = score;
  }
  return best;
}

/** Adds cves, exploited and cvss to stories that talk about security flaws. */
export function tagSecurity(stories, exploitedIds = new Set()) {
  let tagged = 0;
  for (const story of stories) {
    const text = [story.title, story.summary, ...(story.related ?? []).map(report => report.title)].join(' ');
    const cves = findCves(text);
    const cvss = findCvss(text);
    const exploited = cves.some(id => exploitedIds.has(id)) || EXPLOITED.test(text);
    if (cves.length) story.cves = cves;
    if (cvss !== null) story.cvss = cvss;
    if (exploited) story.exploited = true;
    if (cves.length || exploited || cvss !== null) tagged += 1;
  }
  return tagged;
}

/** The last month of the catalog, newest first, in the shape the app shows. */
export function buildRadar(catalog, now) {
  return (catalog?.vulnerabilities ?? [])
    .filter(item => now - Date.parse(item.dateAdded) <= RADAR_DAYS * DAY)
    .sort((a, b) => b.dateAdded.localeCompare(a.dateAdded) || b.cveID.localeCompare(a.cveID))
    .map(item => ({
      cve: item.cveID,
      vendor: item.vendorProject,
      product: item.product,
      name: item.vulnerabilityName,
      description: (item.shortDescription ?? '').slice(0, DESCRIPTION_CHARS),
      added: item.dateAdded,
      due: item.dueDate,
      ransomware: item.knownRansomwareCampaignUse === 'Known',
    }));
}

/**
 * The catalog, from CISA when it has changed and from the cache otherwise. A failure
 * leaves the cached copy in use; with no cache at all it returns null.
 */
export async function loadCatalog(cacheDir, userAgent) {
  const dataPath = path.join(cacheDir, 'kev.json');
  const metaPath = path.join(cacheDir, 'kev-meta.json');
  let cached = null;
  let meta = {};
  try {
    cached = JSON.parse(await readFile(dataPath, 'utf8'));
    meta = JSON.parse(await readFile(metaPath, 'utf8'));
  } catch {
    // First run, or the cache was evicted
  }

  try {
    const headers = { 'User-Agent': userAgent, Accept: 'application/json' };
    if (cached && meta.lastModified) headers['If-Modified-Since'] = meta.lastModified;
    if (cached && meta.etag) headers['If-None-Match'] = meta.etag;
    const response = await fetch(KEV_URL, { headers, signal: AbortSignal.timeout(30000) });
    if (response.status === 304 && cached) return { catalog: cached, fresh: false };
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const catalog = await response.json();
    if (!Array.isArray(catalog?.vulnerabilities)) throw new Error('Unexpected catalog format');
    await mkdir(cacheDir, { recursive: true });
    await writeFile(dataPath, JSON.stringify(catalog));
    await writeFile(metaPath, JSON.stringify({
      lastModified: response.headers.get('last-modified'),
      etag: response.headers.get('etag'),
    }));
    return { catalog, fresh: true };
  } catch (error) {
    console.error(`KEV catalog failed: ${error.message}`);
    return { catalog: cached, fresh: false };
  }
}
