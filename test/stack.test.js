import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { compileStack, publicCatalog, stackForProduct, stackForTitle, tagRadar } from '../src/stack.js';
import { isPrerelease, pickReleases, releaseKind, versionOf } from '../src/releases.js';
import { parseFeed } from '../src/parse.js';
import { attachDiscussions, buildDiscussionIndex } from '../src/curate.js';
import { bestThread, enrichDiscussions } from '../src/discussions.js';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const CATALOG = JSON.parse(readFileSync(new URL('../stack.json', import.meta.url), 'utf8'));
const STACK = compileStack(CATALOG);
const NOW = Date.parse('2026-12-18T08:00:00Z');

test('the catalog has unique IDs, a label and a group for every item, and valid patterns', () => {
  const ids = CATALOG.map(item => item.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const item of CATALOG) {
    assert.ok(item.label && item.group, item.id);
    assert.ok(item.match?.length, `${item.id} needs headline names`);
    if (item.releasePattern) new RegExp(item.releasePattern);
  }
});

test('headlines match whole names, with capitalised names matched exactly', () => {
  assert.deepEqual(stackForTitle('React 20 ships a new compiler', STACK), ['react']);
  assert.deepEqual(stackForTitle('Markets react to the Fed', STACK), []);
  assert.deepEqual(stackForTitle('React Native 0.90 drops the old architecture', STACK), ['react-native']);
  assert.deepEqual(stackForTitle('Rust 1.100 is out', STACK), ['rust']);
  assert.deepEqual(stackForTitle('Trust and safety teams cut', STACK), []);
  assert.deepEqual(stackForTitle('Kubernetes 1.38 brings in-place resizing', STACK), ['kubernetes']);
  assert.deepEqual(stackForTitle('Go 1.28 adds generic methods', STACK), ['go']);
  assert.deepEqual(stackForTitle('Where to go for the holidays', STACK), []);
  assert.deepEqual(stackForTitle('Metadata leak at a payments firm', STACK), []);
});

test('CISA products map to the stack items they affect', () => {
  assert.deepEqual(stackForProduct('Microsoft', 'Windows', STACK), ['windows']);
  assert.deepEqual(stackForProduct('Microsoft', 'Exchange Server', STACK), ['office']);
  assert.deepEqual(stackForProduct('Google', 'Chromium V8', STACK), ['chrome']);
  assert.deepEqual(stackForProduct('Apple', 'Multiple Products', STACK).sort(), ['iphone', 'macos']);
  assert.deepEqual(stackForProduct('Fortinet', 'FortiOS', STACK), ['fortinet']);
  assert.deepEqual(stackForProduct('Zyxel', 'Multiple Firewalls', STACK), []);
  const [entry] = tagRadar([{ cve: 'CVE-2026-1', vendor: 'Linux', product: 'Kernel' }], STACK);
  assert.deepEqual(entry.stack, ['linux']);
});

test('the published catalog leaves out the patterns', () => {
  const [item] = publicCatalog([{ id: 'x', label: 'X', group: 'G', match: ['x'], kev: [], repo: 'a/b' }]);
  assert.deepEqual(item, { id: 'x', label: 'X', group: 'G', repo: 'a/b' });
  const [tool, language, mixed] = publicCatalog([
    { id: 'react', label: 'React', group: 'G', packages: ['npm:react', 'npm:react-dom'] },
    { id: 'python', label: 'Python', group: 'G', ecosystem: 'pip' },
    { id: 'aws', label: 'AWS', group: 'G', packages: ['npm:@aws-sdk/*', 'pip:boto3'] },
  ]);
  assert.equal(tool.registry, 'npm');
  assert.equal(language.registry, 'pip');
  assert.equal(mixed.registry, undefined);
});

test('release titles give their version, and pre-releases are spotted', () => {
  assert.equal(versionOf("2026-12-17, Version 26.15.1 'Lithium' (LTS), @RafaelGSS"), '26.15.1');
  assert.equal(versionOf('[release-branch.go1.27] go1.27.5'), '1.27.5');
  assert.equal(versionOf('langchain==1.7.0'), '1.7.0');
  assert.equal(versionOf('Update CHANGELOG.md for Flutter 3.50.3 (#198317)'), '3.50.3');
  for (const title of ['v3.16.0a3', '[release-branch.go1.28] go1.28rc1', 'v16.6.0-canary.25', 'v1.38.0-rc.1', '3.52.0-0.1.pre',
    'swift-DEVELOPMENT-SNAPSHOT-2026-12-11-a', '2026-12-17, Version 27.0.0-alpha.0.4.0 (Alpha), @aduh95']) {
    assert.ok(isPrerelease(title), title);
  }
  for (const title of ['v3.15.3', 'Rust 1.100.1', 'PHP 8.6.1', 'v1.38.0']) assert.ok(!isPrerelease(title), title);
  assert.equal(releaseKind('27.0.0'), 'major');
  assert.equal(releaseKind('0.9.0'), 'major');
  assert.equal(releaseKind('1.38.0'), 'minor');
  assert.equal(releaseKind('1.38.4'), 'patch');
});

test('pickReleases keeps the last month of stable releases, three per project', () => {
  const entry = (title, days, excerpt = '') => ({
    title, url: `https://github.com/x/${encodeURIComponent(title)}`, excerpt,
    publishedAt: new Date(NOW - days * 86400000).toISOString(),
  });
  const releases = pickReleases([
    entry('v2.0.0-rc.1', 1), entry('v1.9.3', 2, 'Fixes CVE-2026-1234'), entry('v1.9.2', 5), entry('v1.9.2', 6),
    entry('v1.9.1', 9), entry('v1.9.0', 12), entry('v1.8.0', 45),
  ], { id: 'tool', label: 'Tool' }, NOW);
  assert.deepEqual(releases.map(release => release.version), ['1.9.3', '1.9.2', '1.9.1']);
  assert.equal(releases[0].security, true);
  assert.equal(releases[1].security, false);
  assert.deepEqual(releases[0].stack, ['tool']);
  assert.equal(releases[0].id, 'tool@1.9.3');

  const filtered = pickReleases([entry('client/v0.6.4', 1), entry('v29.10.2', 2)], { id: 'docker', label: 'Docker', releasePattern: '^v\\d' }, NOW);
  assert.deepEqual(filtered.map(release => release.version), ['29.10.2']);
});

test('Hacker News items carry their discussion, which reaches the story that links there', () => {
  const [item] = parseFeed(`<rss><channel><item><title>A post</title><link>https://blog.test/post?utm_source=hn</link>
    <description><![CDATA[<p>Points: 312</p><p># Comments: 140</p>]]></description>
    <pubDate>Fri, 18 Dec 2026 06:51:13 +0000</pubDate><comments>https://news.ycombinator.com/item?id=1</comments></item></channel></rss>`);
  assert.deepEqual(item.discussion, { url: 'https://news.ycombinator.com/item?id=1', points: 312, comments: 140 });

  const index = buildDiscussionIndex([
    { ...item, site: 'Hacker News' },
    { url: 'https://other.test/a', site: 'Lobsters', discussion: { url: 'https://lobste.rs/s/x', points: null, comments: null } },
  ]);
  const [lead, plain] = attachDiscussions([
    { url: 'https://news.test/1', related: [{ url: 'https://blog.test/post' }] },
    { url: 'https://news.test/2', related: [] },
  ], index);
  assert.deepEqual(lead.discussions, [{ site: 'Hacker News', url: 'https://news.ycombinator.com/item?id=1', points: 312, comments: 140 }]);
  assert.equal(plain.discussions, undefined);
});

test('bestThread picks the busiest HN thread for exactly this link, near the story date', () => {
  const at = time => Math.floor(Date.parse(time) / 1000);
  const hits = [
    { objectID: '1', url: 'https://news.test/a?utm_source=x', points: 40, num_comments: 9, created_at_i: at('2026-12-17T10:00:00Z') },
    { objectID: '2', url: 'https://news.test/a', points: 300, num_comments: 120, created_at_i: at('2026-12-17T12:00:00Z') },
    { objectID: '3', url: 'https://news.test/a', points: 900, num_comments: 400, created_at_i: at('2024-01-01T00:00:00Z') },
    { objectID: '4', url: 'https://news.test/other', points: 999, num_comments: 1, created_at_i: at('2026-12-17T12:00:00Z') },
  ];
  assert.deepEqual(bestThread(hits, 'https://news.test/a', '2026-12-17T09:00:00Z'), {
    site: 'Hacker News', url: 'https://news.ycombinator.com/item?id=2', points: 300, comments: 120,
  });
  assert.equal(bestThread([{ ...hits[1], points: 2 }], 'https://news.test/a', '2026-12-17T09:00:00Z'), null);
});

test('enrichDiscussions caches answers so a link is not looked up again straight away', async () => {
  const cachePath = path.join(mkdtempSync(path.join(tmpdir(), 'litz-')), 'discussions.json');
  const story = () => ({ url: 'https://news.test/a', impact: 50, published_date: '2026-12-17T09:00:00Z', related: [] });
  let calls = 0;
  const lookup = async () => {
    calls += 1;
    return [{ objectID: '9', url: 'https://news.test/a', points: 50, num_comments: 5, created_at_i: Date.parse('2026-12-17T10:00:00Z') / 1000 }];
  };
  const first = story();
  assert.deepEqual(await enrichDiscussions([first], cachePath, NOW, lookup), { looked_up: 1, stories_with_threads: 1 });
  const second = story();
  await enrichDiscussions([second], cachePath, NOW + 60000, lookup);
  assert.equal(calls, 1);
  assert.equal(second.discussions[0].points, 50);
});
