// gateway/hosting_cloudflare/index.js
/**
 * Cloudflare Worker Gateway
 * Equivalent to your Flask gateway/app.py
 *
 * - Proxies /api/<service>/* to configured SERVICE_URLS (env)
 * - Health endpoints (calls services /health)
 * - Admin login / controls
 * - JWT verification (HMAC-SHA256) with PUBLIC_PATHS skip
 *
 * NOTE: Set environment variables in Cloudflare (see README_DEPLOY.md)
 */

const DEFAULT_PUBLIC_PATHS = [
  '/api/auth/login',
  '/api/auth/register',
  '/api/auth/forgot-password',
  '/api/market/all',
  '/api/market/listings',
  '/api/price/check',
  '/api/market/price-range',
  '/api/market',
  '/api/admin/login'
];

function envOrDefault(env, key, fallback) {
  return env[key] ?? fallback;
}

// Build SERVICE_URLS from environment variables (fall back to localhost-like)
function buildServiceUrls(env) {
  return {
    auth: envOrDefault(env, 'AUTH_SERVICE_URL', 'http://127.0.0.1:5001'),
    market: envOrDefault(env, 'MARKET_SERVICE_URL', 'http://127.0.0.1:5002'),
    wallet: envOrDefault(env, 'WALLET_SERVICE_URL', 'http://127.0.0.1:5003'),
    verify: envOrDefault(env, 'VERIFY_SERVICE_URL', 'http://127.0.0.1:5004'),
    chat: envOrDefault(env, 'CHAT_SERVICE_URL', 'http://127.0.0.1:5005'),
    admin: envOrDefault(env, 'ADMIN_SERVICE_URL', 'http://127.0.0.1:5006'),
    notification: envOrDefault(env, 'NOTIFY_SERVICE_URL', 'http://127.0.0.1:5007'),
  };
}

/* -------------------------
   Helpers: Base64url + HMAC
   ------------------------- */
function base64UrlToUint8Array(base64UrlString) {
  // convert base64url -> base64
  let s = base64UrlString.replace(/-/g, '+').replace(/_/g, '/');
  // pad
  while (s.length % 4) s += '=';
  const binary = atob(s);
  const len = binary.length;
  const arr = new Uint8Array(len);
  for (let i = 0; i < len; i++) arr[i] = binary.charCodeAt(i);
  return arr;
}

function uint8ArrayToBase64Url(u8arr) {
  const binary = Array.prototype.map.call(u8arr, (b) => String.fromCharCode(b)).join('');
  const b64 = btoa(binary);
  return b64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function hmacSha256(secret, msgUint8) {
  const enc = new TextEncoder();
  const keyData = enc.encode(secret);
  const cryptoKey = await crypto.subtle.importKey(
    'raw',
    keyData,
    { name: 'HMAC', hash: { name: 'SHA-256' } },
    false,
    ['sign', 'verify']
  );
  const sig = await crypto.subtle.sign('HMAC', cryptoKey, msgUint8);
  return new Uint8Array(sig);
}

/* -------------------------
   JWT Verify (HS256)
   ------------------------- */
async function verifyJwt(token, secret) {
  // token = header.payload.signature (base64url)
  try {
    const parts = token.split('.');
    if (parts.length !== 3) return { ok: false, error: 'Invalid token format' };
    const [headerB64, payloadB64, signatureB64] = parts;
    const signingInput = `${headerB64}.${payloadB64}`;
    const signingUint8 = new TextEncoder().encode(signingInput);

    const computed = await hmacSha256(secret, signingUint8);
    const computedB64Url = uint8ArrayToBase64Url(computed);

    if (computedB64Url !== signatureB64) {
      return { ok: false, error: 'Invalid token signature' };
    }

    // decode payload
    const payloadJson = atob(payloadB64.replace(/-/g, '+').replace(/_/g, '/'));
    try {
      const payload = JSON.parse(payloadJson);
      // Basic expiry check if present (exp in seconds)
      if (payload.exp && Date.now() / 1000 > payload.exp) {
        return { ok: false, error: 'Token expired' };
      }
      return { ok: true, payload };
    } catch (e) {
      return { ok: false, error: 'Invalid token payload' };
    }
  } catch (e) {
    return { ok: false, error: e.message ?? String(e) };
  }
}

/* -------------------------
   Request building helpers
   ------------------------- */
function cloneHeadersExcluding(headers, exclude = ['host', 'content-length', 'accept-encoding', 'connection']) {
  const out = new Headers();
  for (const [k, v] of headers.entries()) {
    if (exclude.includes(k.toLowerCase())) continue;
    out.set(k, v);
  }
  return out;
}

async function fetchWithForward(request, targetUrl) {
  // builds new Request to targetUrl but keeps method, headers, query and body
  const method = request.method;
  const headers = cloneHeadersExcluding(request.headers);
  // ensure Content-Type present if known
  if (!headers.has('content-type') && request.headers.has('content-type')) {
    headers.set('content-type', request.headers.get('content-type'));
  }

  let body = null;
  if (method !== 'GET' && method !== 'HEAD') {
    // try to get raw body
    try {
      body = await request.arrayBuffer();
      // arrayBuffer might be empty for some GETs etc.
      // We'll pass body as-is (Uint8Array/ArrayBuffer)
    } catch (e) {
      body = null;
    }
  }

  const init = {
    method,
    headers,
    body: body && body.byteLength > 0 ? body : undefined,
    redirect: 'manual'
  };

  return fetch(targetUrl, init);
}

/* -------------------------
   Health checks
   ------------------------- */
async function serviceHealthCheck(name, baseUrl) {
  const urlsToTry = [`${baseUrl.replace(/\/+$/, '')}/health`, baseUrl.replace(/\/+$/, '')];
  for (const u of urlsToTry) {
    try {
      const r = await fetch(u, { method: 'GET', redirect: 'manual' });
      if (r && r.status === 200) {
        return { service: name, status: 'running' };
      }
    } catch (e) {
      // continue
    }
  }
  return { service: name, status: 'down' };
}

async function allServicesHealth(env) {
  const services = buildServiceUrls(env);
  const entries = Object.entries(services);
  const checks = entries.map(([name, url]) => serviceHealthCheck(name, url));
  const results = await Promise.all(checks);
  const out = {};
  results.forEach((r) => (out[r.service] = r));
  return out;
}

async function getAdminModuleStatuses(env) {
  const services = buildServiceUrls(env);
  const adminUrl = services.admin ? `${services.admin.replace(/\/+$/, '')}/api/admin/modules` : null;
  if (!adminUrl) {
    // fallback: assume running
    const fallback = {};
    Object.keys(services).forEach((k) => (fallback[k] = 'running'));
    return fallback;
  }

  try {
    const r = await fetch(adminUrl, { method: 'GET' });
    if (r.status === 200) {
      const data = await r.json();
      if (Array.isArray(data)) {
        const map = {};
        data.forEach((m) => {
          map[m.name || 'unknown'] = m.status || 'unknown';
        });
        return map;
      } else if (typeof data === 'object' && data !== null) {
        return data;
      }
    }
  } catch (e) {
    // ignore and fallback
  }

  const fallback = {};
  Object.keys(services).forEach((k) => (fallback[k] = 'running'));
  return fallback;
}

/* -------------------------
   PUBLIC PATHS & ADMIN
   ------------------------- */
const PUBLIC_PATHS = DEFAULT_PUBLIC_PATHS; // will be used as-is; can be overridden by env if desired

/* -------------------------
   Main fetch handler
   ------------------------- */
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname || '/';

    // Basic root health landing
    if (path === '/' || path === '/index.html') {
      return new Response(JSON.stringify({ gateway: 'online' }), {
        headers: { 'content-type': 'application/json' }
      });
    }

    // Health endpoints
    if (path === '/health') {
      return new Response(JSON.stringify({ gateway: 'ok' }), {
        headers: { 'content-type': 'application/json' }
      });
    }
    if (path === '/health/services') {
      const h = await allServicesHealth(env);
      return new Response(JSON.stringify(h), { headers: { 'content-type': 'application/json' } });
    }
    if (path === '/health/modules') {
      const m = await getAdminModuleStatuses(env);
      return new Response(JSON.stringify(m), { headers: { 'content-type': 'application/json' } });
    }

    // Admin login (POST) - mirrors your Flask admin direct login
    if (path === '/api/admin/login' && request.method === 'POST') {
      try {
        const body = await request.json();
        const ADMIN_EMAIL = env.ADMIN_EMAIL ?? 'L4kushwaha@gmail.com';
        const ADMIN_PASSWORD = env.ADMIN_PASSWORD ?? 'ELEGENT1832';
        const ADMIN_PHONE = env.ADMIN_PHONE ?? '7905584212';
        const ADMIN_NAME = env.ADMIN_NAME ?? 'Admin';

        const email = body.email;
        const password = body.password;

        if (email === ADMIN_EMAIL && password === ADMIN_PASSWORD) {
          return new Response(
            JSON.stringify({
              message: 'Admin login successful',
              role: 'admin',
              user: { name: ADMIN_NAME, email: ADMIN_EMAIL, phone: ADMIN_PHONE }
            }),
            { headers: { 'content-type': 'application/json' }, status: 200 }
          );
        } else {
          return new Response(JSON.stringify({ error: 'Invalid admin credentials' }), {
            headers: { 'content-type': 'application/json' },
            status: 401
          });
        }
      } catch (e) {
        return new Response(JSON.stringify({ error: 'Invalid request body' }), { status: 400 });
      }
    }

    // Admin controls
    if (path === '/api/admin/controls' && request.method === 'GET') {
      const servicesHealth = await allServicesHealth(env);
      const modules = await getAdminModuleStatuses(env);
      return new Response(
        JSON.stringify({
          admin: env.ADMIN_NAME ?? 'Admin',
          modules,
          services: servicesHealth
        }),
        { headers: { 'content-type': 'application/json' }, status: 200 }
      );
    }

    // Proxy pattern: /api/<service>/...
    // Extract if path starts with /api/<service>/
    const apiMatch = path.match(/^\/api\/([^\/]+)(\/.*)?/);
    if (apiMatch) {
      const service = apiMatch[1];
      let rest = apiMatch[2] || '/';
      // Normalize
      rest = rest === '/' ? '' : rest;

      // Build service map from env
      const SERVICE_URLS = buildServiceUrls(env);
      const base = SERVICE_URLS[service];
      if (!base) {
        return new Response(JSON.stringify({ error: `Unknown service '${service}'` }), {
          headers: { 'content-type': 'application/json' },
          status: 404
        });
      }

      const targetBase = base.replace(/\/+$/, '');
      const targetPath = rest.startsWith('/') ? rest.slice(1) : rest;
      const targetUrl = targetPath ? `${targetBase}/${targetPath}` : targetBase;

      // PUBLIC_PATHS skip logic
      for (const pub of PUBLIC_PATHS) {
        if (path.startsWith(pub)) {
          // Skip JWT check and simply proxy
          try {
            const proxied = await fetchWithForward(request, targetUrl);
            const respBody = await proxied.arrayBuffer();
            const responseHeaders = new Headers(proxied.headers);
            // Remove problematic headers
            responseHeaders.delete('content-encoding');
            responseHeaders.delete('transfer-encoding');
            return new Response(respBody, { status: proxied.status, headers: responseHeaders });
          } catch (e) {
            return new Response(
              JSON.stringify({ error: `${service.charAt(0).toUpperCase() + service.slice(1)} Service Unreachable`, details: String(e) }),
              { headers: { 'content-type': 'application/json' }, status: 502 }
            );
          }
        }
      }

      // JWT verification (check Authorization header)
      const authHeader = request.headers.get('Authorization') || '';
      if (!authHeader.startsWith('Bearer ')) {
        return new Response(JSON.stringify({ error: 'Authorization header missing or invalid' }), {
          headers: { 'content-type': 'application/json' },
          status: 401
        });
      }
      const token = authHeader.split(' ')[1];
      const JWT_SECRET = env.JWT_SECRET ?? 'dev_gateway_secret';
      const verification = await verifyJwt(token, JWT_SECRET);
      if (!verification.ok) {
        return new Response(JSON.stringify(verification), { headers: { 'content-type': 'application/json' }, status: 401 });
      }

      // If verified, forward request to target service
      try {
        // Forward the request, preserving headers/body
        const proxied = await fetchWithForward(request, targetUrl);
        const respBody = await proxied.arrayBuffer();
        const responseHeaders = new Headers(proxied.headers);
        responseHeaders.delete('content-encoding');
        responseHeaders.delete('transfer-encoding');
        return new Response(respBody, { status: proxied.status, headers: responseHeaders });
      } catch (e) {
        return new Response(
          JSON.stringify({ error: `${service.charAt(0).toUpperCase() + service.slice(1)} Service Unreachable`, details: String(e) }),
          { headers: { 'content-type': 'application/json' }, status: 502 }
        );
      }
    }

    // Default 404
    return new Response(JSON.stringify({ error: 'Not Found' }), { status: 404, headers: { 'content-type': 'application/json' } });
  }
};
