// Read-only HTTPS verification for this repository's independent V40 deployment.
// Requires curl and the original V30 Git object. Run against the deployed commit.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFile, execFileSync } from 'node:child_process';
import { readFile, readdir, writeFile, mkdir } from 'node:fs/promises';
import { promisify } from 'node:util';
async function auditRelease() {
  const url = (process.env.PREVIEW_ORIGIN || '').replace(/\/$/, '');
  if (!/^https:\/\/block-evolution-v40[a-z0-9-]*\.onrender\.com$/.test(url))
    throw Error('Set PREVIEW_ORIGIN to the new V40 site');
  const legacy = 'https://block-evolution.onrender.com';
  const legacyCommit = '8bf3a4f95ab8b519f69df580fccf49c28f6d658b';
  const started = new Date();
  const digest = (data) => createHash('sha256').update(data).digest('hex');
  const expectedLegacy = digest(execFileSync('git', ['show', legacyCommit + ':index.html']));
  const fetchFile = async (site) =>
    (
      await promisify(execFile)(
        'curl',
        [
          '--proto',
          '=https',
          '--compressed',
          '-fsSL',
          '--connect-timeout',
          '20',
          '--max-time',
          '105',
          '--retry',
          '2',
          site,
        ],
        { encoding: 'buffer', maxBuffer: 3000000 },
      )
    ).stdout;
  const health = JSON.parse(await fetchFile(url + '/healthz'));
  assert.deepEqual(health, { status: 'ok', version: 40, arena: true });
  console.log(health);
  const assets = [];
  const paths = (await readdir('public', { recursive: true, withFileTypes: true }))
    .filter((e) => e.isFile())
    .map((e) => (e.parentPath + '/' + e.name).replaceAll('\\', '/').replace(/^public/, ''))
    .sort();
  async function check(path) {
    const local = await readFile('public' + (path === '/' ? '/index.html' : path));
    const remote = await fetchFile(url + path);
    const sha256 = digest(local);
    assert.equal(digest(remote), sha256, path + ' differs from preview build');
    assets.push({ path, bytes: remote.length, sha256 });
  }
  await check('/');
  for (let i = 0; i < paths.length; i += 3) await Promise.all(paths.slice(i, i + 3).map(check));
  const production = digest(await fetchFile(legacy + '/'));
  assert.equal(production, expectedLegacy, 'official V30 changed');
  const report = {
    started,
    finished: new Date(),
    origin: url,
    health,
    release: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
    assets: assets.sort((a, b) => a.path.localeCompare(b.path)),
    production: { origin: legacy, legacyCommit, sha256: production },
  };
  console.log('PASS', assets.length, 'preview responses identical to build and live V30 checksum intact');
  await mkdir('test-results', { recursive: true });
  await writeFile('test-results/deployed-assets.json', JSON.stringify(report, null, 2) + '\n');
}
await auditRelease();
