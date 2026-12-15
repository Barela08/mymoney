import test from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'zlib';
import http from 'http';
import {
  shouldCompressPayload,
  compressBufferGzip,
  computeWeakEtag,
  matchesIfNoneMatch,
  attachGzipResponseCompression,
} from './httpCompression';

test('shouldCompressPayload enables gzip for compressible JSON/text >= 1024 bytes', () => {
  assert.equal(
    shouldCompressPayload({
      acceptEncodingHeader: 'gzip, deflate, br',
      contentType: 'application/json; charset=utf-8',
      byteLength: 4096,
      statusCode: 200,
    }),
    true
  );

  // Skip small responses
  assert.equal(
    shouldCompressPayload({
      acceptEncodingHeader: 'gzip',
      contentType: 'application/json',
      byteLength: 512,
      statusCode: 200,
    }),
    false
  );

  // Skip SSE streams
  assert.equal(
    shouldCompressPayload({
      acceptEncodingHeader: 'gzip',
      contentType: 'text/event-stream',
      byteLength: 4096,
      statusCode: 200,
    }),
    false
  );

  // Skip binary/images or clients without gzip
  assert.equal(
    shouldCompressPayload({
      acceptEncodingHeader: 'identity',
      contentType: 'application/json',
      byteLength: 4096,
      statusCode: 200,
    }),
    false
  );
  assert.equal(
    shouldCompressPayload({
      acceptEncodingHeader: 'gzip',
      contentType: 'image/png',
      byteLength: 8192,
      statusCode: 200,
    }),
    false
  );
});

test('compressBufferGzip significantly reduces JSON payload size and decompresses cleanly', () => {
  const sample = JSON.stringify({
    success: true,
    items: Array.from({ length: 50 }, (_, i) => ({
      id: `tx_${i}`,
      title: 'Grocery and vegetables',
      category: 'Food & Dining',
      amount: 250 + i,
      created_at: '2026-12-15T10:00:00.000Z',
    })),
  });
  const rawBuf = Buffer.from(sample, 'utf8');
  const gzBuf = compressBufferGzip(rawBuf);

  assert.ok(gzBuf.byteLength < rawBuf.byteLength * 0.35, 'Expected gzip payload to be under 35% of raw JSON');
  assert.equal(zlib.gunzipSync(gzBuf).toString('utf8'), sample);
});

test('computeWeakEtag and matchesIfNoneMatch detect unchanged payloads accurately', () => {
  const etag = computeWeakEtag('{"version":3,"brand":"HackifyPro"}');
  assert.ok(etag.startsWith('W/"'));
  assert.equal(
    matchesIfNoneMatch({ headers: { 'if-none-match': etag } } as any, etag),
    true
  );
  assert.equal(
    matchesIfNoneMatch({ headers: { 'if-none-match': 'W/"different"' } } as any, etag),
    false
  );
});

test('attachGzipResponseCompression sends valid HTTP/1.1 responses for implicit-header routes (small & large)', async () => {
  const server = http.createServer((req, res) => {
    attachGzipResponseCompression(req, res);
    if (req.url === '/small') {
      res.statusCode = 401;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.end(JSON.stringify({ success: false, message: 'Unauthorized' }));
      return;
    }
    res.statusCode = 200;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(JSON.stringify({ ok: true, items: Array.from({ length: 60 }, (_, i) => ({ id: i, label: 'HackifyPro entry' })) }));
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as { port: number };

  const fetchRaw = (path: string) =>
    new Promise<{ status: number; headers: http.IncomingHttpHeaders; body: Buffer }>((resolve, reject) => {
      const req = http.request(
        { hostname: '127.0.0.1', port: addr.port, path, headers: { 'Accept-Encoding': 'gzip' } },
        (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (c) => chunks.push(c));
          res.on('end', () => resolve({ status: res.statusCode || 0, headers: res.headers, body: Buffer.concat(chunks) }));
        }
      );
      req.on('error', reject);
      req.end();
    });

  try {
    const small = await fetchRaw('/small');
    assert.equal(small.status, 401);
    assert.equal(small.headers['content-encoding'], undefined);
    assert.equal(JSON.parse(small.body.toString('utf8')).message, 'Unauthorized');

    const large = await fetchRaw('/large');
    assert.equal(large.status, 200);
    assert.equal(large.headers['content-encoding'], 'gzip');
    const decoded = JSON.parse(zlib.gunzipSync(large.body).toString('utf8'));
    assert.equal(decoded.items.length, 60);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
