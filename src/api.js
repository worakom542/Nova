'use strict';

const http = require('http');
const fs = require('fs');
const { URL } = require('url');

/**
 * Endpoints
 *   GET|POST /api/validate?key=...&hwid=...   -> { ok, reason?, message, expires, type, note }
 *   GET|POST /api/script?key=...&hwid=...     -> the Lua script, only for valid keys (needs SERVE_SCRIPT=true)
 *   GET      /api/ping                        -> { ok: true }
 * The answer is always HTTP 200 for a "normal" yes / no so the Lua side can show the message,
 * 429 when somebody asks too often, 404 for anything else.
 */
function createApi({ keys, cfg }) {
  const hits = new Map(); // ip -> timestamps of requests in the last minute
  const misses = new Map(); // ip -> timestamps of wrong keys in the last 10 minutes

  function recent(map, ip, windowMs, now) {
    const list = (map.get(ip) || []).filter((t) => now - t < windowMs);
    map.set(ip, list);
    return list;
  }

  // forget idle addresses so the maps do not grow forever
  const sweeper = setInterval(() => {
    const now = Date.now();
    for (const [ip, list] of hits) if (!list.some((t) => now - t < 60e3)) hits.delete(ip);
    for (const [ip, list] of misses) if (!list.some((t) => now - t < 600e3)) misses.delete(ip);
  }, 60e3);
  if (sweeper.unref) sweeper.unref();

  function clientIp(req) {
    if (cfg.trustProxy) {
      const forwarded = req.headers['x-forwarded-for'];
      if (forwarded) return String(forwarded).split(',')[0].trim();
    }
    return req.socket.remoteAddress || 'unknown';
  }

  function sendJson(res, status, body) {
    const text = JSON.stringify(body);
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': Buffer.byteLength(text),
      'Cache-Control': 'no-store',
    });
    res.end(text);
  }

  function readBody(req, limit = 4096) {
    return new Promise((resolve) => {
      let size = 0;
      const chunks = [];
      req.on('data', (chunk) => {
        size += chunk.length;
        if (size > limit) {
          req.destroy();
          resolve('');
          return;
        }
        chunks.push(chunk);
      });
      req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
      req.on('error', () => resolve(''));
    });
  }

  // returns { limited: true } or the validation result
  async function checkRequest(req, url) {
    const now = Date.now();
    const ip = clientIp(req);
    const perMinute = recent(hits, ip, 60e3, now);
    if (perMinute.length >= cfg.rateLimitPerMinute) {
      return { limited: true, message: 'Too many requests - slow down.' };
    }
    perMinute.push(now);
    if (recent(misses, ip, 600e3, now).length >= cfg.failLimit) {
      return { limited: true, message: 'Too many wrong keys from your connection. Try again in a few minutes.' };
    }

    let key = url.searchParams.get('key');
    let hwid = url.searchParams.get('hwid');
    if (req.method === 'POST' && (key === null || hwid === null)) {
      try {
        const body = JSON.parse(await readBody(req));
        key = key === null ? body.key : key;
        hwid = hwid === null ? body.hwid : hwid;
      } catch {
        /* ignore a broken body - the key will simply be missing */
      }
    }
    const result = keys.validate(key, hwid);
    if (!result.ok && (result.reason === 'invalid' || result.reason === 'missing')) {
      recent(misses, ip, 600e3, now).push(now);
    }
    return result;
  }

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://localhost');
      const route = url.pathname.replace(/\/+$/, '');

      if (route === '/api/ping') return sendJson(res, 200, { ok: true, time: Math.floor(Date.now() / 1000) });

      if (route === '/api/validate' && (req.method === 'GET' || req.method === 'POST')) {
        const result = await checkRequest(req, url);
        if (result.limited) return sendJson(res, 429, { ok: false, reason: 'rate_limited', message: result.message });
        return sendJson(res, 200, result);
      }

      if (route === '/api/script' && cfg.serveScript && (req.method === 'GET' || req.method === 'POST')) {
        const result = await checkRequest(req, url);
        if (result.limited) return sendJson(res, 429, { ok: false, reason: 'rate_limited', message: result.message });
        if (!result.ok) return sendJson(res, 403, result);
        let source;
        try {
          source = fs.readFileSync(cfg.payloadFile);
        } catch {
          return sendJson(res, 500, { ok: false, reason: 'no_script', message: 'The script file is missing on the server.' });
        }
        res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
        return res.end(source);
      }

      return sendJson(res, 404, { ok: false, reason: 'not_found', message: 'Not found' });
    } catch (err) {
      console.error('[api] error:', err.message);
      return sendJson(res, 500, { ok: false, reason: 'server_error', message: 'Server error' });
    }
  });

  return {
    server,
    listen(port) {
      return new Promise((resolve) => server.listen(port, () => resolve(server.address().port)));
    },
    close() {
      return new Promise((resolve) => server.close(() => resolve()));
    },
  };
}

module.exports = { createApi };
