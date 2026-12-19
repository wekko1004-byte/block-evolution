// Verify all publishable assets through the HTTP path, with conditional GETs.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { createService } from '../server/index.js';

const service = await createService({ ARENA_DB: ':memory:' });
try {
  service.server.listen(0, '127.0.0.1');
  await once(service.server, 'listening');
  const base = 'http://127.0.0.1:' + service.server.address().port;
  const publicDir = new URL('../public/', import.meta.url);
  const reports = [];
  for (const name of (await readdir(publicDir, { recursive: true })).sort()) {
    const source = await readFile(new URL(name, publicDir)).catch((error) => {
      if (error.code === 'EISDIR') return null;
      throw error;
    });
    if (!source) continue;
    const path = '/' + name;
    const res = await fetch(base + path, { headers: { 'Accept-Encoding': 'gzip' } });
    assert.equal(res.status, 200, path);
    const decoded = Buffer.from(await res.arrayBuffer());
    assert.deepEqual(decoded, source, path);
    const etag = res.headers.get('etag');
    assert.ok(etag);
    const recheck = await fetch(base + path, {
      headers: { 'Accept-Encoding': 'gzip', 'If-None-Match': etag },
    });
    assert.equal(recheck.status, 304, path);
    const size = Number(res.headers.get('content-length'));
    assert.ok(size > 0);
    reports.push({
      path,
      mime: res.headers.get('content-type'),
      encoding: res.headers.get('content-encoding') || 'identity',
      bytes: source.length,
      sent: size,
      recheck: recheck.status,
    });
  }
  const report = {
    kind: 'Local HTTP responses, bodies only. One request per unique file. Excludes headers, TLS, and repeated downloads.',
    totalSourceBytes: reports.reduce((sum, f) => sum + f.bytes, 0),
    totalSentBytes: reports.reduce((sum, f) => sum + f.sent, 0),
    files: reports,
  };
  console.log(
    reports.length +
      ' files, ' +
      report.totalSourceBytes +
      ' bytes, ' +
      report.totalSentBytes +
      ' after encoding',
  );
  if (process.argv.includes('--record')) {
    await writeFile(
      new URL('../docs/arena-static.json', import.meta.url),
      JSON.stringify(report, null, 2) + '\n',
    );
  }
} finally {
  await service.stop();
}
