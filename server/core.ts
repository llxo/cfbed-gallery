/**
 * cfbed-gallery 统一边缘服务端核心 (Edge Core BFF)
 * 职责聚焦：
 * 1. 服务端托管上游 API Token，免除客户端密钥暴露
 * 2. 密码鉴权与登录防爆破限流（HMAC 签名 HttpOnly 会话）
 * 3. 代理只读相册与管理 API 查询（图片纯直连上游图床，不作中转）
 */

export type TrustPlatform = 'cloudflare' | 'vercel' | 'netlify' | 'node' | 'unknown';

export interface HandleRequestOptions {
  /** 由平台入口显式注入的可信客户端 IP */
  clientIp?: string;
  /** 当前运行平台标识，用于确定可信代理头 */
  trustPlatform?: TrustPlatform;
}

export interface ServerEnv {
  API_BASE?: string;
  CF_API_BASE?: string;
  API_TOKEN?: string;
  CF_API_TOKEN?: string;
  ADMIN_PASSWORD?: string;
  CF_ADMIN_PASSWORD?: string;
  SESSION_SECRET?: string;
  [key: string]: string | undefined;
}

const COOKIE_NAME_PLAIN = 'cfbed_session';
const COOKIE_NAME_HOST = '__Host-cfbed_session';
const SESSION_MAX_AGE = 7 * 24 * 60 * 60; // 7 天 (秒)

const MAX_LOGIN_BODY_BYTES = 4 * 1024; // 4KB
const UPSTREAM_TIMEOUT_MS = 15 * 1000; // 15 秒
const MAX_PAGE_COUNT = 200;

const TEXT_ENCODER = new TextEncoder();

// 模块级只读白名单常量（避免每请求重复分配）
const ALLOWED_ADMIN_READONLY_ENDPOINTS = new Set([
  '/api/manage/list',
  '/api/directoryTree',
  '/api/manage/tags/autocomplete',
]);

const ALLOWED_PUBLIC_READONLY_ENDPOINTS = new Set([
  '/api/public/list',
]);

const ALLOWED_FORWARD_REQUEST_HEADERS = new Set([
  'accept',
  'accept-language',
  'if-none-match',
  'if-modified-since',
]);

const SAFE_UPSTREAM_RESPONSE_HEADERS = new Set([
  'content-type',
  'etag',
  'last-modified',
]);

const ALLOWED_FILE_TYPES = new Set(['', 'image', 'video', 'audio', 'other']);

const BASE_SECURITY_HEADERS: Record<string, string> = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'same-origin',
};

// HMAC CryptoKey 单槽缓存（同一 Isolate 内 secret 不变时免重复 importKey）
let cachedHmacKey: { secret: string; key: CryptoKey } | null = null;

/**
 * 恒定时间比对（防时序推断）
 */
async function timingSafeEqual(a: string, b: string): Promise<boolean> {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const hashA = new Uint8Array(await crypto.subtle.digest('SHA-256', TEXT_ENCODER.encode(a)));
  const hashB = new Uint8Array(await crypto.subtle.digest('SHA-256', TEXT_ENCODER.encode(b)));

  let mismatch = 0;
  for (let i = 0; i < 32; i++) {
    mismatch |= hashA[i] ^ hashB[i];
  }

  return mismatch === 0;
}

/**
 * 解析 Cookie 标头
 */
function parseCookies(cookieHeader: string | null): Record<string, string> {
  if (!cookieHeader) return {};
  const cookies: Record<string, string> = {};
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx > -1) {
      const key = part.slice(0, idx).trim();
      const val = part.slice(idx + 1).trim();
      if (!key) continue;
      try {
        cookies[key] = decodeURIComponent(val);
      } catch {
        cookies[key] = val;
      }
    }
  }
  return cookies;
}

/**
 * 按部署平台提取可信客户端 IP，防止跨平台伪造代理头绕过限流
 */
function getClientIp(request: Request, options?: HandleRequestOptions): string {
  const explicitIp = options?.clientIp?.trim();
  if (explicitIp) {
    return explicitIp;
  }

  const platform = options?.trustPlatform ?? 'unknown';
  switch (platform) {
    case 'cloudflare':
      return request.headers.get('cf-connecting-ip')?.trim() || 'unknown';
    case 'vercel':
      return (
        request.headers.get('x-vercel-forwarded-for')?.split(',')[0]?.trim() ||
        request.headers.get('x-real-ip')?.trim() ||
        'unknown'
      );
    case 'netlify':
      return request.headers.get('x-nf-client-connection-ip')?.trim() || 'unknown';
    case 'node':
      return '127.0.0.1';
    default:
      // 未知平台默认不信任任意客户端自定义代理头，统一归入单桶防止伪造绕过
      return 'unknown';
  }
}

/**
 * 判断当前请求是否为 HTTPS 安全连接
 */
function detectIsSecure(request: Request, url: URL, platform: TrustPlatform): boolean {
  if (url.protocol === 'https:') return true;
  if (platform === 'cloudflare') {
    return (
      request.headers.get('x-forwarded-proto') === 'https' ||
      request.headers.get('cf-visitor')?.includes('"https"') === true
    );
  }
  if (platform === 'vercel' || platform === 'netlify') {
    return request.headers.get('x-forwarded-proto') === 'https';
  }
  return false;
}

/**
 * 校验写操作请求是否来自同源，防御跨站登录/登出 CSRF
 */
function isSameOriginRequest(request: Request, url: URL): boolean {
  const origin = request.headers.get('origin');
  if (origin) {
    try {
      const originUrl = new URL(origin);
      if (originUrl.host !== url.host) {
        return false;
      }
    } catch {
      return false;
    }
  }

  const secFetchSite = request.headers.get('sec-fetch-site');
  if (
    secFetchSite &&
    secFetchSite !== 'same-origin' &&
    secFetchSite !== 'none'
  ) {
    return false;
  }

  return true;
}

// 登录防爆破限流器（基于可信客户端 IP 的滑动窗口 + 严格容量上限）
interface LoginAttemptRecord {
  count: number;
  firstAttemptTime: number;
  lockedUntil: number;
}

const loginRateLimitMap = new Map<string, LoginAttemptRecord>();
const MAX_LOGIN_FAILS = 5;        // 最多允许失败 5 次
const LOGIN_WINDOW_MS = 60 * 1000; // 统计窗口 60 秒
const LOCKOUT_MS = 60 * 1000;      // 锁定 60 秒
const MAX_MAP_ENTRIES = 500;

function cleanupRateLimit(now: number): void {
  for (const [key, record] of loginRateLimitMap.entries()) {
    if (now > record.lockedUntil && now - record.firstAttemptTime > LOGIN_WINDOW_MS) {
      loginRateLimitMap.delete(key);
    }
  }
}

function evictRateLimitIfFull(now: number): void {
  if (loginRateLimitMap.size < MAX_MAP_ENTRIES) return;
  cleanupRateLimit(now);
  // 若清理过期项后仍达到硬上限，按插入顺序驱逐最早条目，杜绝内存无界增长
  while (loginRateLimitMap.size >= MAX_MAP_ENTRIES) {
    const oldestKey = loginRateLimitMap.keys().next().value;
    if (oldestKey === undefined) break;
    loginRateLimitMap.delete(oldestKey);
  }
}

function checkLoginRateLimit(ip: string): { allowed: boolean; remainingLockSeconds?: number } {
  const now = Date.now();
  const record = loginRateLimitMap.get(ip);
  if (!record) return { allowed: true };

  if (now < record.lockedUntil) {
    const remaining = Math.ceil((record.lockedUntil - now) / 1000);
    return { allowed: false, remainingLockSeconds: remaining };
  }

  if (now - record.firstAttemptTime > LOGIN_WINDOW_MS) {
    loginRateLimitMap.delete(ip);
    return { allowed: true };
  }

  return { allowed: true };
}

function recordLoginFailure(ip: string): void {
  const now = Date.now();
  const record = loginRateLimitMap.get(ip);
  if (!record || now - record.firstAttemptTime > LOGIN_WINDOW_MS) {
    if (!record) {
      evictRateLimitIfFull(now);
    }
    loginRateLimitMap.set(ip, {
      count: 1,
      firstAttemptTime: now,
      lockedUntil: 0,
    });
  } else {
    record.count += 1;
    if (record.count >= MAX_LOGIN_FAILS) {
      record.lockedUntil = now + LOCKOUT_MS;
    }
  }
}

function clearLoginFailure(ip: string): void {
  loginRateLimitMap.delete(ip);
}

async function getCryptoKey(secret: string): Promise<CryptoKey> {
  if (cachedHmacKey && cachedHmacKey.secret === secret) {
    return cachedHmacKey.key;
  }
  const key = await crypto.subtle.importKey(
    'raw',
    TEXT_ENCODER.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign', 'verify']
  );
  cachedHmacKey = { secret, key };
  return key;
}

async function signMessage(message: string, secret: string): Promise<string> {
  const key = await getCryptoKey(secret);
  const signatureBuffer = await crypto.subtle.sign('HMAC', key, TEXT_ENCODER.encode(message));
  const signatureBytes = new Uint8Array(signatureBuffer);

  let binary = '';
  for (let i = 0; i < signatureBytes.length; i++) {
    binary += String.fromCharCode(signatureBytes[i]);
  }
  return btoa(binary)
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

function generateRandomNonce(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  let hex = '';
  for (let i = 0; i < bytes.length; i++) {
    hex += bytes[i].toString(16).padStart(2, '0');
  }
  return hex;
}

function getSessionCookieName(isSecure: boolean): string {
  return isSecure ? COOKIE_NAME_HOST : COOKIE_NAME_PLAIN;
}

function readSessionCookie(cookies: Record<string, string>, isSecure: boolean): string | undefined {
  if (isSecure) {
    return cookies[COOKIE_NAME_HOST] || cookies[COOKIE_NAME_PLAIN];
  }
  return cookies[COOKIE_NAME_PLAIN];
}

async function createSessionCookie(secret: string, isSecure: boolean): Promise<string> {
  if (!secret) {
    throw new Error('Missing session secret');
  }
  const now = Date.now();
  const nonce = generateRandomNonce();
  const payload = `session:${now}:${nonce}`;
  const signature = await signMessage(payload, secret);
  const cookieValue = `${now}.${nonce}.${signature}`;
  const cookieName = getSessionCookieName(isSecure);
  const secureFlag = isSecure ? '; Secure' : '';
  return `${cookieName}=${encodeURIComponent(cookieValue)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_MAX_AGE}${secureFlag}`;
}

async function verifySessionCookie(cookieValue: string | undefined, secret: string): Promise<boolean> {
  if (!cookieValue || !secret) return false;
  const parts = cookieValue.split('.');
  if (parts.length !== 3) return false;

  const [timestampStr, nonce, signature] = parts;
  if (!nonce || !signature || nonce.length > 64 || signature.length > 128) return false;

  const timestamp = Number(timestampStr);
  if (!Number.isFinite(timestamp)) return false;

  const now = Date.now();
  if (timestamp > now + 60 * 1000) return false;
  if (now - timestamp > SESSION_MAX_AGE * 1000) return false;

  const expectedPayload = `session:${timestampStr}:${nonce}`;
  const expectedSignature = await signMessage(expectedPayload, secret);
  return timingSafeEqual(signature, expectedSignature);
}

function resolveConfig(env: ServerEnv) {
  const apiBase = (env.API_BASE || env.CF_API_BASE || '').trim().replace(/\/+$/, '');
  const apiToken = (env.API_TOKEN || env.CF_API_TOKEN || '').trim();
  const adminPassword = (env.ADMIN_PASSWORD || env.CF_ADMIN_PASSWORD || '').trim();
  const explicitSecret = (env.SESSION_SECRET || '').trim();

  // Fail-closed：未配置 ADMIN_PASSWORD 时不生成有效签名密钥，杜绝默认硬编码盐绕过
  const sessionSecret = adminPassword
    ? explicitSecret || `${adminPassword}:${apiToken}:cfbed-salt`
    : '';

  return {
    apiBase,
    apiToken,
    adminPassword,
    sessionSecret,
    isConfigured: !!(apiBase && apiToken && adminPassword),
  };
}

function jsonResponse(data: unknown, status = 200, extraHeaders?: HeadersInit): Response {
  const headers = new Headers({
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store, no-cache, must-revalidate',
    ...BASE_SECURITY_HEADERS,
  });

  if (extraHeaders) {
    const incoming = new Headers(extraHeaders);
    incoming.forEach((value, key) => {
      if (key.toLowerCase() === 'set-cookie') {
        headers.append(key, value);
      } else {
        headers.set(key, value);
      }
    });
  }

  return new Response(JSON.stringify(data), { status, headers });
}

/**
 * 带字节上限的 JSON 请求体读取（防超大载荷 OOM）
 */
async function readJsonBodyWithLimit(
  request: Request,
  maxBytes: number
): Promise<{ ok: true; data: any } | { ok: false; status: 400 | 413; error: string }> {
  const contentLengthHeader = request.headers.get('content-length');
  if (contentLengthHeader) {
    const declaredLength = Number(contentLengthHeader);
    if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
      return { ok: false, status: 413, error: '请求体过大' };
    }
  }

  if (!request.body) {
    return { ok: true, data: {} };
  }

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        await reader.cancel().catch(() => {});
        return { ok: false, status: 413, error: '请求体过大' };
      }
      chunks.push(value);
    }
  } catch {
    return { ok: false, status: 400, error: '请求无效' };
  }

  const merged = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }

  const text = new TextDecoder().decode(merged).trim();
  if (!text) {
    return { ok: true, data: {} };
  }

  try {
    return { ok: true, data: JSON.parse(text) };
  } catch {
    return { ok: false, status: 400, error: '请求格式无效' };
  }
}

/**
 * 按端点白名单清洗查询参数，防止超大 count 或非法上游控制参数注入
 */
function sanitizeUpstreamSearchParams(pathname: string, rawParams: URLSearchParams): URLSearchParams {
  const clean = new URLSearchParams();

  if (pathname === '/api/manage/list' || pathname === '/api/public/list') {
    const isAdmin = pathname === '/api/manage/list';

    const startRaw = rawParams.get('start');
    if (startRaw !== null) {
      const parsed = Number.parseInt(startRaw, 10);
      if (Number.isFinite(parsed) && parsed >= 0) {
        clean.set('start', String(Math.min(parsed, 1_000_000)));
      }
    }

    const countRaw = rawParams.get('count');
    if (countRaw !== null) {
      const parsed = Number.parseInt(countRaw, 10);
      if (Number.isFinite(parsed)) {
        const clamped = Math.max(1, Math.min(parsed, MAX_PAGE_COUNT));
        clean.set('count', String(clamped));
      }
    }

    const dir = rawParams.get('dir');
    if (dir !== null && dir.length <= 256) {
      clean.set('dir', dir);
    }

    const search = rawParams.get('search');
    if (search !== null && search.length <= 128) {
      clean.set('search', search);
    }

    const recursive = rawParams.get('recursive');
    if (recursive === 'true' || recursive === 'false') {
      clean.set('recursive', recursive);
    }

    const fileTypeKey = isAdmin ? 'fileType' : 'type';
    const fileTypeVal = rawParams.get(fileTypeKey);
    if (fileTypeVal !== null && ALLOWED_FILE_TYPES.has(fileTypeVal)) {
      clean.set(fileTypeKey, fileTypeVal);
    }

    if (isAdmin) {
      const includeTags = rawParams.get('includeTags');
      if (includeTags !== null && includeTags.length <= 256) {
        clean.set('includeTags', includeTags);
      }
    }
  } else if (pathname === '/api/manage/tags/autocomplete') {
    for (const key of ['q', 'search', 'prefix']) {
      const val = rawParams.get(key);
      if (val !== null && val.length <= 128) {
        clean.set(key, val);
      }
    }
  }
  // /api/directoryTree 不需要任何查询参数

  return clean;
}

/**
 * 核心请求处理器：分发认证路由与安全反向代理
 */
export async function handleRequest(
  request: Request,
  env: ServerEnv,
  options?: HandleRequestOptions
): Promise<Response> {
  const url = new URL(request.url);
  const pathname = url.pathname;
  const config = resolveConfig(env);
  const platform = options?.trustPlatform ?? 'unknown';
  const isSecure = detectIsSecure(request, url, platform);

  // 同源架构下不开放宽泛跨站预检
  if (request.method === 'OPTIONS') {
    if (!isSameOriginRequest(request, url)) {
      return jsonResponse({ error: '禁止跨站请求' }, 403);
    }
    return new Response(null, {
      status: 204,
      headers: BASE_SECURITY_HEADERS,
    });
  }

  // 1. 认证接口路由处理
  // 1.1 状态检测 (GET /api/auth/status)
  if (pathname === '/api/auth/status') {
    if (request.method !== 'GET') {
      return jsonResponse({ error: '方法不允许' }, 405);
    }
    const cookies = parseCookies(request.headers.get('Cookie'));
    const sessionToken = readSessionCookie(cookies, isSecure);
    const isSessionValid = await verifySessionCookie(sessionToken, config.sessionSecret);

    // 未登录态不泄露上游 apiBase 与内部环境变量细节；公开模式由 /api/public/list 成功响应按需同步
    return jsonResponse({
      configured: config.isConfigured,
      hasPassword: !!config.adminPassword,
      authenticated: isSessionValid,
      apiBase: isSessionValid ? config.apiBase : '',
    });
  }

  // 1.2 会话检查 (GET /api/auth/session)
  if (pathname === '/api/auth/session') {
    if (request.method !== 'GET') {
      return jsonResponse({ error: '方法不允许' }, 405);
    }
    const cookies = parseCookies(request.headers.get('Cookie'));
    const sessionToken = readSessionCookie(cookies, isSecure);
    const isAuthenticated = await verifySessionCookie(sessionToken, config.sessionSecret);
    return jsonResponse({ authenticated: isAuthenticated });
  }

  // 1.3 密码登录解锁 (POST /api/auth/login)
  if (pathname === '/api/auth/login') {
    if (request.method !== 'POST') {
      return jsonResponse({ error: '方法不允许' }, 405);
    }

    if (!isSameOriginRequest(request, url)) {
      return jsonResponse({ error: '禁止跨站请求' }, 403);
    }

    if (!config.adminPassword || !config.sessionSecret) {
      return jsonResponse({ error: '服务未配置访问密码' }, 503);
    }

    // 防暴力破解限流检查
    const clientIp = getClientIp(request, options);
    const rateLimit = checkLoginRateLimit(clientIp);
    if (!rateLimit.allowed) {
      return jsonResponse(
        { error: `请求过于频繁，请等待 ${rateLimit.remainingLockSeconds} 秒后再试` },
        429,
        { 'Retry-After': String(rateLimit.remainingLockSeconds || 60) }
      );
    }

    const parsedBody = await readJsonBodyWithLimit(request, MAX_LOGIN_BODY_BYTES);
    if (!parsedBody.ok) {
      return jsonResponse({ error: parsedBody.error }, parsedBody.status);
    }

    const rawPassword = parsedBody.data?.password;
    if (typeof rawPassword !== 'string') {
      return jsonResponse({ error: '请输入密码' }, 400);
    }

    const inputPassword = rawPassword.trim();
    if (!inputPassword) {
      return jsonResponse({ error: '请输入密码' }, 400);
    }

    if (inputPassword.length > 128) {
      recordLoginFailure(clientIp);
      return jsonResponse({ error: '密码不正确' }, 401);
    }

    const isMatch = await timingSafeEqual(inputPassword, config.adminPassword);
    if (!isMatch) {
      recordLoginFailure(clientIp);
      return jsonResponse({ error: '密码不正确' }, 401);
    }

    // 验证通过，重置失败计数
    clearLoginFailure(clientIp);

    const cookieHeader = await createSessionCookie(config.sessionSecret, isSecure);
    return jsonResponse(
      { success: true, message: '已解锁' },
      200,
      { 'Set-Cookie': cookieHeader }
    );
  }

  // 1.4 登出与清除会话 (POST /api/auth/logout)
  if (pathname === '/api/auth/logout') {
    if (request.method !== 'POST') {
      return jsonResponse({ error: '方法不允许' }, 405);
    }
    if (!isSameOriginRequest(request, url)) {
      return jsonResponse({ error: '禁止跨站请求' }, 403);
    }

    const logoutHeaders = new Headers();
    logoutHeaders.append(
      'Set-Cookie',
      `${COOKIE_NAME_PLAIN}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${isSecure ? '; Secure' : ''}`
    );
    if (isSecure) {
      logoutHeaders.append(
        'Set-Cookie',
        `${COOKIE_NAME_HOST}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0; Secure`
      );
    }

    return jsonResponse({ success: true, message: '已锁定' }, 200, logoutHeaders);
  }

  // 2. 上游图床 API 安全代理（核心职责：代管 API Token，严防泄露）
  if (!config.apiBase) {
    return jsonResponse({ error: '未配置上游服务' }, 502);
  }

  const isAdminReadonly = ALLOWED_ADMIN_READONLY_ENDPOINTS.has(pathname);
  const isPublicReadonly = ALLOWED_PUBLIC_READONLY_ENDPOINTS.has(pathname);

  // 绝不放行任何非白名单端点（从物理层面杜绝任何删除与修改图库的可能）
  if (!isAdminReadonly && !isPublicReadonly) {
    return jsonResponse({ error: '端点不存在' }, 404);
  }

  // 向上游图床转发的所有接口均为只读，严格只允许 GET 请求
  if (request.method !== 'GET') {
    return jsonResponse({ error: '方法不允许' }, 405);
  }

  // 管理接口安全鉴权（fail-closed：必须完成完整服务端配置且通过会话校验）
  if (isAdminReadonly) {
    if (!config.isConfigured) {
      return jsonResponse({ error: '服务未就绪' }, 503);
    }

    const cookies = parseCookies(request.headers.get('Cookie'));
    const sessionToken = readSessionCookie(cookies, isSecure);
    const isAuthenticated = await verifySessionCookie(sessionToken, config.sessionSecret);

    if (!isAuthenticated) {
      return jsonResponse({ error: '未授权' }, 401);
    }
  }

  // 清洗查询参数并组装上游目标 URL
  const sanitizedParams = sanitizeUpstreamSearchParams(pathname, url.searchParams);
  const queryString = sanitizedParams.toString();
  const targetUrl = `${config.apiBase}${pathname}${queryString ? `?${queryString}` : ''}`;

  // 白名单构造上游请求头，隔离客户端不可信代理/来源头
  const forwardHeaders = new Headers();
  for (const [key, value] of request.headers.entries()) {
    if (ALLOWED_FORWARD_REQUEST_HEADERS.has(key.toLowerCase())) {
      forwardHeaders.set(key, value);
    }
  }

  // 若为管理接口，由边缘服务端代为注入 API Token（客户端完全不知情）
  if (isAdminReadonly) {
    forwardHeaders.set('Authorization', `Bearer ${config.apiToken}`);
  }

  // 上游超时与客户端取消联动控制
  const abortController = new AbortController();
  let timedOut = false;
  const timeoutId = setTimeout(() => {
    timedOut = true;
    abortController.abort();
  }, UPSTREAM_TIMEOUT_MS);

  const onClientAbort = () => abortController.abort();
  if (request.signal) {
    if (request.signal.aborted) {
      clearTimeout(timeoutId);
      return jsonResponse({ error: '请求已取消' }, 499);
    }
    request.signal.addEventListener('abort', onClientAbort, { once: true });
  }

  try {
    const upstreamResponse = await fetch(targetUrl, {
      method: 'GET',
      headers: forwardHeaders,
      redirect: 'manual',
      signal: abortController.signal,
    });

    clearTimeout(timeoutId);
    request.signal?.removeEventListener('abort', onClientAbort);

    // 禁止静默跟随未知重定向，防范 SSRF 与凭证重定向风险
    if (upstreamResponse.status >= 300 && upstreamResponse.status < 400) {
      upstreamResponse.body?.cancel?.().catch(() => {});
      return jsonResponse({ error: '上游服务返回异常重定向' }, 502);
    }

    // 白名单构造响应头：剥离 Set-Cookie、上游缓存头及指纹头
    const responseHeaders = new Headers(BASE_SECURITY_HEADERS);
    for (const [key, value] of upstreamResponse.headers.entries()) {
      if (SAFE_UPSTREAM_RESPONSE_HEADERS.has(key.toLowerCase())) {
        responseHeaders.set(key, value);
      }
    }
    if (!responseHeaders.has('content-type')) {
      responseHeaders.set('content-type', 'application/json; charset=utf-8');
    }

    if (isAdminReadonly) {
      // 管理端数据严禁被边缘 CDN 或共享缓存复用
      responseHeaders.set('Cache-Control', 'private, no-store, no-cache, must-revalidate');
      responseHeaders.set('Vary', 'Cookie');
    } else {
      // 公开只读接口允许短时边缘缓存以保护上游，同时在成功响应中同步图床直连基地址
      responseHeaders.set('Cache-Control', 'public, max-age=10, stale-while-revalidate=20');
      if (upstreamResponse.ok) {
        responseHeaders.set('X-Cfbed-Api-Base', config.apiBase);
      }
    }

    // 流式透传响应体，避免全量缓冲造成内存翻倍与 TTFB 劣化
    return new Response(upstreamResponse.body, {
      status: upstreamResponse.status,
      statusText: upstreamResponse.statusText,
      headers: responseHeaders,
    });
  } catch (err: unknown) {
    clearTimeout(timeoutId);
    request.signal?.removeEventListener('abort', onClientAbort);

    if (timedOut) {
      return jsonResponse({ error: '上游图床服务响应超时' }, 504);
    }
    if (request.signal?.aborted) {
      return jsonResponse({ error: '请求已取消' }, 499);
    }

    console.error('[cfbed-bff] upstream fetch failed:', err);
    return jsonResponse({ error: '连接上游图床服务失败' }, 502);
  }
}
