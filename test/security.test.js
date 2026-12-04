import test from 'node:test';
import assert from 'node:assert/strict';
import { buildRadar, findCves, findCvss, tagSecurity } from '../src/security.js';

test('finds CVE IDs once each, whatever their case', () => {
  assert.deepEqual(findCves('Patch cve-2026-1234 and CVE-2026-1234, plus CVE-2025-123456'), ['CVE-2026-1234', 'CVE-2025-123456']);
  assert.deepEqual(findCves('No IDs here, not even CVE-26-1'), []);
});

test('reads the highest CVSS score in the ways outlets write it', () => {
  assert.equal(findCvss('rated CVSS 9.8, critical'), 9.8);
  assert.equal(findCvss('a CVSS score of 7.5 and a CVSS v3.1 base score: 8.1'), 8.1);
  assert.equal(findCvss('CVSS 10'), 10);
  assert.equal(findCvss('CVSS 42'), null);
  assert.equal(findCvss('nothing to see'), null);
});

test('tags stories from the catalog, their own wording and related reports', () => {
  const stories = [
    { title: 'Acronis flaw CVE-2026-87887 patched', summary: '' },
    { title: 'Chrome bug exploited in the wild', summary: 'CVSS 8.8' },
    { title: 'Quiet update', summary: '', related: [{ title: 'Fix for CVE-2026-1111' }] },
    { title: 'Nothing security related', summary: '' },
  ];
  assert.equal(tagSecurity(stories, new Set(['CVE-2026-87887'])), 3);
  assert.equal(stories[0].exploited, true);
  assert.deepEqual(stories[0].cves, ['CVE-2026-87887']);
  assert.equal(stories[1].exploited, true);
  assert.equal(stories[1].cvss, 8.8);
  assert.deepEqual(stories[2].cves, ['CVE-2026-1111']);
  assert.equal(stories[2].exploited, undefined);
  assert.equal('cves' in stories[3], false);
});

test('the radar keeps the last 30 days, newest first', () => {
  const now = Date.parse('2026-12-04T00:00:00Z');
  const item = (cveID, dateAdded, ransomware = 'Unknown') => ({
    cveID, dateAdded, vendorProject: 'V', product: 'P', vulnerabilityName: 'N', shortDescription: 'x'.repeat(400),
    dueDate: '2026-12-24', knownRansomwareCampaignUse: ransomware,
  });
  const radar = buildRadar({ vulnerabilities: [item('CVE-1', '2026-10-01'), item('CVE-2', '2026-11-20'), item('CVE-3', '2026-12-03', 'Known')] }, now);
  assert.deepEqual(radar.map(entry => entry.cve), ['CVE-3', 'CVE-2']);
  assert.equal(radar[0].ransomware, true);
  assert.equal(radar[0].description.length, 260);
});

test('recognises the ways outlets say a flaw is being exploited', () => {
  for (const title of ['Hackers Target Acronis Plugin in Active Exploitation', 'Chrome zero-day attacks spread', 'Apple patches exploited zero-days']) {
    const stories = [{ title, summary: '' }];
    tagSecurity(stories);
    assert.equal(stories[0].exploited, true, title);
  }
  const calm = [{ title: 'How zero-day markets work', summary: '' }];
  tagSecurity(calm);
  assert.equal(calm[0].exploited, undefined);
});
