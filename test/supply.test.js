import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { bestScore, enrichEpss } from '../src/epss.js';
import { malwareSummary, shapeAdvisories, stackForAdvisory } from '../src/advisories.js';
import { hasBreakingChanges, pickReleases } from '../src/releases.js';
import { assembleFeeds } from '../src/curate.js';

const NOW = Date.parse('2026-12-18T08:00:00Z');
const CATALOG = JSON.parse(readFileSync(new URL('../stack.json', import.meta.url), 'utf8'));
const tempFile = name => path.join(mkdtempSync(path.join(tmpdir(), 'litz-')), name);

test('EPSS gives each item the highest score among its CVEs', () => {
  const scores = { 'CVE-1': { epss: 0.02, percentile: 0.5 }, 'CVE-2': { epss: 0.9, percentile: 0.99 }, 'CVE-3': null };
  assert.deepEqual(bestScore(['CVE-1', 'CVE-2', 'CVE-3'], scores), { epss: 0.9, percentile: 0.99 });
  assert.equal(bestScore(['CVE-3', 'CVE-9'], scores), null);
});

test('enrichEpss scores stories and radar entries, asking once a day per CVE', async () => {
  const cachePath = tempFile('epss.json');
  let asked = [];
  const lookup = async cves => {
    asked.push(...cves);
    return [['CVE-1', { epss: 0.5, percentile: 0.9 }]];
  };
  const story = { cves: ['CVE-1', 'CVE-2'] };
  const entry = { cve: 'CVE-1' };
  assert.equal(await enrichEpss([story, { title: 'no cves' }], [entry], cachePath, NOW, lookup), 2);
  assert.equal(story.epss, 0.5);
  assert.equal(entry.epss_percentile, 0.9);
  assert.deepEqual(asked.sort(), ['CVE-1', 'CVE-2']);

  asked = [];
  await enrichEpss([{ cves: ['CVE-2'] }], [], cachePath, NOW + 3600000, lookup);
  assert.deepEqual(asked, [], 'CVE-2 is known to have no score today');
  await enrichEpss([{ cves: ['CVE-2'] }], [], cachePath, NOW + 86400000, lookup);
  assert.deepEqual(asked, ['CVE-2'], 'a new day asks again');
});

const advisory = (over = {}) => ({
  ghsa_id: 'GHSA-1', summary: 'Bad thing', severity: 'high', cve_id: 'CVE-2026-1',
  html_url: 'https://github.com/advisories/GHSA-1', published_at: '2026-12-16T10:00:00Z',
  vulnerabilities: [{ package: { ecosystem: 'npm', name: 'next' }, first_patched_version: '16.5.4' }],
  ...over,
});

test('advisories match tools by package and languages by ecosystem when critical', () => {
  assert.deepEqual(stackForAdvisory(advisory(), CATALOG), ['nextjs']);
  assert.deepEqual(stackForAdvisory(advisory({ severity: 'critical' }), CATALOG).sort(), ['javascript', 'nextjs']);
  assert.deepEqual(stackForAdvisory(advisory({ vulnerabilities: [{ package: { ecosystem: 'npm', name: 'left-pad' } }] }), CATALOG), []);
  assert.deepEqual(stackForAdvisory(advisory({ vulnerabilities: [{ package: { ecosystem: 'npm', name: '@angular/core' } }] }), CATALOG), ['angular']);
  assert.deepEqual(stackForAdvisory(advisory({ vulnerabilities: [{ package: { ecosystem: 'maven', name: 'org.springframework:spring-web' } }] }), CATALOG), ['spring']);
});

test('shapeAdvisories keeps two weeks of advisories about the catalog, newest first', () => {
  const shaped = shapeAdvisories([
    advisory(),
    advisory({ ghsa_id: 'GHSA-2', html_url: 'https://github.com/advisories/GHSA-2', published_at: '2026-12-17T10:00:00Z', severity: 'critical' }),
    advisory({ ghsa_id: 'GHSA-3', published_at: '2026-11-01T10:00:00Z' }),
    advisory({ ghsa_id: 'GHSA-4', vulnerabilities: [{ package: { ecosystem: 'npm', name: 'left-pad' } }] }),
    advisory(),
  ], CATALOG, NOW);
  assert.deepEqual(shaped.map(item => item.id), ['GHSA-2', 'GHSA-1']);
  assert.deepEqual(shaped[1].fixed_in, ['16.5.4']);
  assert.deepEqual(shaped[1].packages, ['next']);
});

test('malwareSummary counts the week per ecosystem with a few names', () => {
  const report = (name, ecosystem = 'npm', days = 1) => ({
    published_at: new Date(NOW - days * 86400000).toISOString(),
    vulnerabilities: [{ package: { ecosystem, name } }],
  });
  const summary = malwareSummary([report('a'), report('b'), report('c', 'pip'), report('old', 'npm', 10)], NOW);
  assert.deepEqual(summary, [
    { ecosystem: 'npm', count: 2, examples: ['a', 'b'] },
    { ecosystem: 'pip', count: 1, examples: ['c'] },
  ]);
});

test('breaking changes are spotted, but not "no breaking changes" or ordinary words', () => {
  assert.ok(hasBreakingChanges('## Breaking changes\n- Dropped Node 18'));
  assert.ok(hasBreakingChanges('feat!: BREAKING CHANGE: config renamed'));
  assert.ok(hasBreakingChanges('This release is backwards-incompatible'));
  assert.ok(!hasBreakingChanges('This release has no breaking changes.'));
  assert.ok(!hasBreakingChanges('Fixes a bug breaking the build on Windows'));
  const [release] = pickReleases([{
    title: 'v2.0.0', url: 'https://github.com/x/r', publishedAt: '2026-12-17T00:00:00Z', excerpt: 'Big release', text: 'Big release. Breaking changes: removed X',
  }], { id: 'x', label: 'X' }, NOW);
  assert.equal(release.breaking, true);
});

test('regional stories get their own feed but stay out of Top', () => {
  const story = (id, category, source, title) => ({
    id, url: `https://${id}.test`, title, summary: 'x',
    source, published_date: new Date(NOW - 3600000).toISOString(), category, weight: 1.5,
  });
  const feeds = assembleFeeds([
    story('in1', 'india', 'Inc42', 'Zepto raises fresh funding round ahead of listing'),
    story('ai1', 'ai', 'OpenAI', 'OpenAI ships a faster reasoning model for developers'),
  ], [], NOW);
  assert.deepEqual(feeds.india.map(item => item.id), ['in1']);
  assert.deepEqual(feeds.top.map(item => item.id), ['ai1']);
});

test('outlets with mustMention keep only stories about their region', async () => {
  const { normalize } = await import('../src/curate.js');
  const item = title => ({ url: `https://et.test/${encodeURIComponent(title)}`, title, excerpt: '', publishedAt: new Date(NOW - 3600000).toISOString() });
  const kept = normalize([
    item('TSMC confirms new $22.6 billion factory in Texas'),
    item('Zepto files for IPO in Mumbai'),
    item('Startup raises ₹200 crore'),
  ], { name: 'ET Tech', category: 'india', mustMention: 'india' }, NOW);
  assert.deepEqual(kept.map(story => story.title), ['Zepto files for IPO in Mumbai', 'Startup raises ₹200 crore']);
});

test('a global story an Indian outlet also covered stays out of the India feed', () => {
  const report = (id, source, category, title) => ({
    id, url: `https://${id}.test`, title, summary: 'x', source, category, weight: source === 'Reuters' ? 1.5 : 1,
    published_date: new Date(NOW - 3600000).toISOString(),
  });
  const feeds = assembleFeeds([
    report('r1', 'Reuters', 'industry', 'Nvidia agrees record $5 billion deal with Intel'),
    report('i1', 'Inc42', 'india', 'Nvidia agrees record $5 billion deal with Intel'),
    report('i2', 'Inc42', 'india', 'Zepto raises fresh funding round ahead of listing'),
  ], [], NOW);
  assert.deepEqual(feeds.india.map(story => story.id), ['i2']);
});
