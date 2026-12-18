import { parseFeed } from './parse.js';

// New versions of the tools in the stack catalog, from each GitHub repo's public release
// feed (github.com/<repo>/releases.atom). Free and needs no token.
const DAY = 24 * 60 * 60 * 1000;
const RELEASE_DAYS = 30;
const PER_PROJECT = 3;
const NOTES_CHARS = 220;
const CONCURRENCY = 6;

const VERSION = /\d+(?:\.\d+)+/g;
const PRERELEASE = /(alpha|beta|-next\b|canary|nightly|snapshot|preview|\brc\d*\b|-rc|\.pre\b|-pre\b|\bdev\b|\d(?:a|b|rc)\d+\b)/i;
const SECURITY = /\bsecurity\b|\bCVE-\d{4}-\d{4,7}\b/i;
const BREAKING = /\bbreaking changes?\b|backwards?[- ]incompatible|\bnot backwards? compatible\b/i;
// Conventional commits and changelogs mark them in capitals: "BREAKING:", "BREAKING CHANGE"
const BREAKING_MARK = /\bBREAKING\b/;
const NO_BREAKING = /\b(?:no|without) breaking changes?\b/gi;

/** True when release notes announce changes that can break code built on the old version. */
export function hasBreakingChanges(text = '') {
  const rest = text.replace(NO_BREAKING, '');
  return BREAKING.test(rest) || BREAKING_MARK.test(rest);
}

/** The version a release title names: the last dotted number, so dates and branch names are skipped. */
export function versionOf(title = '') {
  return title.match(VERSION)?.at(-1) ?? null;
}

export const isPrerelease = title => PRERELEASE.test(title);

/** major for x.0.0 (or 0.x.0), minor for x.y.0, patch otherwise. */
export function releaseKind(version) {
  const [major = 0, minor = 0, patch = 0] = version.split('.').map(Number);
  if (patch === 0 && (minor === 0 || major === 0)) return 'major';
  return patch === 0 ? 'minor' : 'patch';
}

/** Stable releases of one project from the last month, newest first. */
export function pickReleases(entries, item, now) {
  const only = item.releasePattern ? new RegExp(item.releasePattern) : null;
  const seen = new Set();
  const releases = [];
  const sorted = [...entries].sort((a, b) => (b.publishedAt ?? '').localeCompare(a.publishedAt ?? ''));
  for (const entry of sorted) {
    if (!entry.title || !entry.url || !entry.publishedAt) continue;
    if (now - Date.parse(entry.publishedAt) > RELEASE_DAYS * DAY) continue;
    if (only && !only.test(entry.title)) continue;
    if (isPrerelease(entry.title)) continue;
    const version = versionOf(entry.title);
    if (!version || seen.has(version)) continue;
    seen.add(version);
    const notes = (entry.excerpt ?? '').slice(0, NOTES_CHARS);
    const body = `${entry.title} ${entry.text ?? entry.excerpt ?? ''}`;
    releases.push({
      id: `${item.id}@${version}`,
      stack: [item.id],
      project: item.label,
      version,
      title: entry.title,
      url: entry.url,
      published_date: entry.publishedAt,
      kind: releaseKind(version),
      security: SECURITY.test(body),
      breaking: hasBreakingChanges(body),
      notes,
    });
    if (releases.length === PER_PROJECT) break;
  }
  return releases;
}

/** Every catalog item with a repo, fetched a few at a time. A failed repo is skipped. */
export async function fetchReleases(stack, fetchText, now) {
  const withRepo = stack.filter(item => item.repo);
  const releases = [];
  const failed = [];
  let next = 0;
  await Promise.all(Array.from({ length: CONCURRENCY }, async () => {
    while (next < withRepo.length) {
      const item = withRepo[next];
      next += 1;
      try {
        releases.push(...pickReleases(parseFeed(await fetchText(`https://github.com/${item.repo}/releases.atom`), { keepText: true }), item, now));
      } catch (error) {
        failed.push(`${item.repo}: ${error.message}`);
      }
    }
  }));
  releases.sort((a, b) => b.published_date.localeCompare(a.published_date));
  return { releases, failed };
}
