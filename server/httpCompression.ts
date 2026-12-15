/**
 * Lightweight HTTP GZIP Compression & ETag Helper for Slow Networks
 * My Money Manager by HackifyPro
 *
 * Transparently compresses JSON/text API responses >= 1024 bytes when client supports gzip,
 * cutting mobile/2G/3G payload bandwidth by 70-85% without altering route handlers.
 */

import type { IncomingMessage, ServerResponse } from 'http';
import zlib from 'zlib';
import crypto from 'crypto';

const COMPRESS_MIN_BYTES = 1024;

export function acceptsGzip(req: IncomingMessage): boolean {
  const header = req.headers['accept-encoding'];
  const val = Array.isArray(header) ? header.join(',') : String(header || '');
  return /\bgzip\b/i.test(val);
}

export function isCompressibleContentType(contentType: string): boolean {
  const ct = contentType.toLowerCase();
  if (!ct) return false;
  if (ct.includes('text/event-stream')) return false;
  return (
    ct.includes('application/json') ||
    ct.includes('text/') ||
    ct.includes('application/javascript') ||
    ct.includes('application/xml') ||
    ct.includes('image/svg+xml')
  );
}

export function shouldCompressPayload(params: {
  acceptEncodingHeader?: string | string[];
  contentType?: string;
  existingContentEncoding?: string;
  byteLength: number;
  statusCode: number;
}): boolean {
  if (params.statusCode < 200 || params.statusCode === 204 || params.statusCode === 304) {
    return false;
  }
  if (params.existingContentEncoding && params.existingContentEncoding.trim() !== '' && params.existingContentEncoding !== 'identity') {
    return false;
  }
  if (params.byteLength < COMPRESS_MIN_BYTES) {
    return false;
  }
  const acceptStr = Array.isArray(params.acceptEncodingHeader)
    ? params.acceptEncodingHeader.join(',')
    : String(params.acceptEncodingHeader || '');
  if (!/\bgzip\b/i.test(acceptStr)) {
    return false;
  }
  return isCompressibleContentType(params.contentType || '');
}

export function compressBufferGzip(buf: Buffer): Buffer {
  return zlib.gzipSync(buf, { level: zlib.constants.Z_DEFAULT_COMPRESSION });
}

export function computeWeakEtag(payload: string | Buffer): string {
  const hash = crypto.createHash('sha1').update(payload).digest('base64url').slice(0, 20);
  return `W/"${hash}"`;
}

export function matchesIfNoneMatch(req: IncomingMessage, etag: string): boolean {
  const raw = req.headers['if-none-match'];
  if (!raw) return false;
  const str = Array.isArray(raw) ? raw.join(',') : String(raw);
  return str
    .split(',')
    .map((part) => part.trim())
    .some((candidate) => candidate === '*' || candidate === etag || candidate === etag.replace(/^W\//, ''));
}

/**
 * Attach transparent gzip compression to a single-shot Node ServerResponse (`writeHead` + `end`).
 * Skips streaming responses (SSE / chunked `write()` calls) and non-Node serverless shims cleanly.
 */
export function attachGzipResponseCompression(req: IncomingMessage, res: ServerResponse): void {
  if (!acceptsGzip(req)) return;
  if ((res as any).__mmGzipAttached) return;
  if (typeof res.writeHead !== 'function' || typeof res.end !== 'function') return;

  (res as any).__mmGzipAttached = true;

  const originalWriteHead = res.writeHead.bind(res);
  const originalWrite = res.write.bind(res);
  const originalEnd = res.end.bind(res);

  let pendingStatusCode: number | null = null;
  let pendingStatusMessage: string | undefined;
  let pendingHeaders: Record<string, any> | null = null;
  let streamedDirectly = false;

  const restoreOriginals = () => {
    (res as any).writeHead = originalWriteHead;
    (res as any).write = originalWrite;
    (res as any).end = originalEnd;
  };

  const flushPendingWriteHead = () => {
    restoreOriginals();
    if (pendingStatusCode === null) return;
    const code = pendingStatusCode;
    const msg = pendingStatusMessage;
    const hdrs = pendingHeaders;
    pendingStatusCode = null;
    pendingStatusMessage = undefined;
    pendingHeaders = null;
    if (msg !== undefined && hdrs !== null) {
      originalWriteHead(code, msg, hdrs);
    } else if (hdrs !== null) {
      originalWriteHead(code, hdrs);
    } else if (msg !== undefined) {
      originalWriteHead(code, msg);
    } else {
      originalWriteHead(code);
    }
  };

  (res as any).writeHead = function patchedWriteHead(statusCode: number, arg2?: any, arg3?: any) {
    // Capture headers so `end(payload)` can decide whether to gzip before headers go on the wire.
    let statusMessage: string | undefined;
    let headersObj: Record<string, any> | null = null;

    if (typeof arg2 === 'string') {
      statusMessage = arg2;
      if (arg3 && typeof arg3 === 'object') headersObj = { ...arg3 };
    } else if (arg2 && typeof arg2 === 'object') {
      headersObj = { ...arg2 };
    }

    // Immediately flush for SSE streams so headers go out right away
    const ctHeader =
      (headersObj && (headersObj['Content-Type'] || headersObj['content-type'])) ||
      res.getHeader('content-type') ||
      '';
    if (String(ctHeader).toLowerCase().includes('text/event-stream')) {
      streamedDirectly = true;
      restoreOriginals();
      return originalWriteHead(statusCode, arg2, arg3);
    }

    pendingStatusCode = statusCode;
    pendingStatusMessage = statusMessage;
    pendingHeaders = headersObj;
    res.statusCode = statusCode;
    return res;
  };

  (res as any).write = function patchedWrite(chunk: any, encoding?: any, cb?: any) {
    streamedDirectly = true;
    flushPendingWriteHead();
    return originalWrite(chunk, encoding, cb);
  };

  (res as any).end = function patchedEnd(chunk?: any, encoding?: any, cb?: any) {
    // Normalize optional callback arguments
    let bodyChunk = chunk;
    let bodyEncoding = encoding;
    let callback = cb;
    if (typeof bodyChunk === 'function') {
      callback = bodyChunk;
      bodyChunk = undefined;
      bodyEncoding = undefined;
    } else if (typeof bodyEncoding === 'function') {
      callback = bodyEncoding;
      bodyEncoding = undefined;
    }

    if (streamedDirectly || res.headersSent || bodyChunk === undefined || bodyChunk === null) {
      flushPendingWriteHead();
      return originalEnd(chunk, encoding, cb);
    }

    const buf = Buffer.isBuffer(bodyChunk)
      ? bodyChunk
      : Buffer.from(String(bodyChunk), (bodyEncoding as BufferEncoding) || 'utf8');

    const statusCode = pendingStatusCode ?? res.statusCode ?? 200;

    // Resolve headers case-insensitively from both pendingHeaders and res.getHeader
    const getHeaderValue = (name: string): string => {
      const lower = name.toLowerCase();
      if (pendingHeaders) {
        for (const [k, v] of Object.entries(pendingHeaders)) {
          if (k.toLowerCase() === lower) return String(v ?? '');
        }
      }
      const existing = res.getHeader(name);
      return existing ? String(existing) : '';
    };

    const contentType = getHeaderValue('content-type');
    const contentEncoding = getHeaderValue('content-encoding');

    if (
      shouldCompressPayload({
        acceptEncodingHeader: req.headers['accept-encoding'],
        contentType,
        existingContentEncoding: contentEncoding,
        byteLength: buf.byteLength,
        statusCode,
      })
    ) {
      try {
        const compressed = compressBufferGzip(buf);
        // Only send compressed if it actually saves bytes
        if (compressed.byteLength < buf.byteLength) {
          if (pendingHeaders) {
            for (const k of Object.keys(pendingHeaders)) {
              if (k.toLowerCase() === 'content-length') {
                delete pendingHeaders[k];
              }
            }
            const existingVary = getHeaderValue('vary');
            pendingHeaders['Content-Encoding'] = 'gzip';
            pendingHeaders['Content-Length'] = compressed.byteLength;
            pendingHeaders['Vary'] = existingVary
              ? existingVary.toLowerCase().includes('accept-encoding')
                ? existingVary
                : `${existingVary}, Accept-Encoding`
              : 'Accept-Encoding';
          } else {
            res.removeHeader('Content-Length');
            res.setHeader('Content-Encoding', 'gzip');
            res.setHeader('Content-Length', compressed.byteLength);
            const existingVary = getHeaderValue('vary');
            res.setHeader(
              'Vary',
              existingVary
                ? existingVary.toLowerCase().includes('accept-encoding')
                  ? existingVary
                  : `${existingVary}, Accept-Encoding`
                : 'Accept-Encoding'
            );
          }

          flushPendingWriteHead();
          return callback ? originalEnd(compressed, callback) : originalEnd(compressed);
        }
      } catch {
        // Fall through cleanly to uncompressed response
      }
    }

    flushPendingWriteHead();
    return originalEnd(chunk, encoding, cb);
  };
}
