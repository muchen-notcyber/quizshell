// ==========================================================================
// 刷题壳 (QuizShell) 离线 Service Worker (iOS PWA / 离线断网支持)
// ==========================================================================

const CACHE_NAME = 'quizshell-v1.2.3';
// CacheStorage is shared by every application on an origin, including separate
// installations under different paths. Own only this registration's namespace.
const CACHE_NAMESPACE = 'quizshell-scope-' + encodeURIComponent(
  self.registration ? self.registration.scope : self.location.origin + '/'
) + ':';
// Refresh installed shells when bundled assets change within an app version.
const ACTIVE_CACHE_NAME = CACHE_NAMESPACE + 'ocr-v3-office-v2-pdf-v3-documents-v5-mobile-polish-v3-dock-v2-account-login-v4-20261229-ui-v5-spatial-20261227-rc-data3:' + CACHE_NAME;

const PRECACHE_ASSETS = [
  './',
  './index.html',
  './style.css',
  './app.js',
  './fsrs_engine.js',
  // 注：1.6MB dictionary.js 移出 install 预缓存队列，改为运行时按需缓存（Stale-While-Revalidate）
  './security_crypto.js',
  './bank_cleaner.js',
  './shell_importer.js',
  './pdf_reader.js',
  './pdf_core.js',
  './pdf_worker.js',
  './pdf_maps.js',
  './shell_bootstrap.js',
  './bank_cloud.js',
  './app_updater.js',
  './activation.js',
  './vocab_enrich.js',
  './vocab_plus.js',
  './recite_plus.js',
  './ui_refine.js',
  './ui_refine.css',
  './brand.config.json',
  './app.webmanifest',
  './icon.png',
  './ai/ai_prompts.js',
  './ai/ai_notes.js',
  './ai/ai_cache.js',
  './ai/ai_client.js',
  './ai/ai_context.js',
  './ai/ai_screen.js',
  './ai/ai_ui.js',
  './ai/ai_diagnosis.js',
  './ai/ai_bootstrap.js'
];

// 1. 安装阶段：预存核心离线资源；若网络中断导致失败则保留旧版可用 SW 与缓存
self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(ACTIVE_CACHE_NAME).then((cache) => {
      // 同 URL 换版时跳过浏览器中仍标为新鲜的旧脚本。
      const requests = PRECACHE_ASSETS.map(url => new Request(url, { cache: 'reload' }));
      return cache.addAll(requests);
    }).then(() => self.skipWaiting())
  );
});

// 2. 激活阶段：清理旧版本缓存，立刻接管所有客户端
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) => {
      return Promise.all(
        keys.map((key) => {
          if (key.startsWith(CACHE_NAMESPACE) && key !== ACTIVE_CACHE_NAME) {
            return caches.delete(key);
          }
        })
      );
    }).then(() => self.clients.claim())
  );
});

function isCacheableResponse(resp) {
  if (!resp || resp.status !== 200 || resp.type === 'opaque') return false;
  try {
    const cc = resp.headers && typeof resp.headers.get === 'function' ? resp.headers.get('Cache-Control') : '';
    if (cc && /no-store/i.test(String(cc))) return false;
  } catch (_) {}
  return true;
}

const NETWORK_TIMEOUT_MS = 4000;
const STATIC_CACHE_EXT_RE = /\.(?:png|jpg|jpeg|webp|gif|svg|ico|woff2?|ttf|webmanifest)$/i;
const LAZY_DATA_ASSET_RE = /(?:^|\/)dictionary\.js$/i;

async function matchCurrentCache(req, isNavigate = false) {
  const cache = await caches.open(ACTIVE_CACHE_NAME);
  const cached = await cache.match(req);
  return cached || (isNavigate ? cache.match('./index.html') : undefined);
}

/**
 * 带超时熔断的网络请求（弱网 Lie-Fi 下不死等，超时立即回落本地缓存）。
 * @param {Request|string} req 请求对象
 * @param {number} timeoutMs 超时毫秒数
 * @returns {Promise<Response>}
 */
function fetchWithTimeout(req, timeoutMs) {
  if (typeof setTimeout !== 'function') return Promise.resolve(fetch(req, { cache: 'no-cache' }));
  const ms = Number(timeoutMs) || NETWORK_TIMEOUT_MS;
  return new Promise((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(new Error('network_timeout'));
    }, ms);
    Promise.resolve(fetch(req, { cache: 'no-cache' })).then((res) => {
      if (settled) return;
      settled = true;
      if (typeof clearTimeout === 'function') clearTimeout(timer);
      resolve(res);
    }, (err) => {
      if (settled) return;
      settled = true;
      if (typeof clearTimeout === 'function') clearTimeout(timer);
      reject(err);
    });
  });
}

// 3. 拦截请求：仅处理同源静态资源；跨源、no-store、API、题库清单、大包与鉴权请求一律直连放行
self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  if (req.cache === 'no-store') return;
  if (req.headers && (
    req.headers.has('authorization')
    || req.headers.has('x-sync-code-hash')
    || req.headers.has('x-device-id')
    || req.headers.has('x-sync-key')
    || req.headers.has('x-admin-token')
  )) return;

  const url = new URL(req.url);
  // 严格限定同源：绝不拦截云端题库下载、远端清单与 AI 上游 API
  if (url.origin !== self.location.origin) return;

  // 内部 API、服务端接口（含子路径部署）、动态题库清单与大型离线包/题库文件直连放行
  const lowerPath = url.pathname.toLowerCase();
  if (
    /(?:^|\/)(?:__api|api)\//.test(lowerPath)
    || lowerPath === '/manifest.json'
    || lowerPath.endsWith('/manifest.json')
    || lowerPath.endsWith('.bank')
    || lowerPath.endsWith('.zip')
  ) return;

  const isNavigate = req.mode === 'navigate' || lowerPath === '/' || lowerPath.endsWith('/index.html');
  const isCodeOrConfig = /\.(?:js|css|json)$/.test(lowerPath);

  // 1.6MB 大体积词典资源：按需 Cache-First + 后台静默刷新，不阻塞 SW install 且不走短超时熔断
  if (LAZY_DATA_ASSET_RE.test(lowerPath)) {
    event.respondWith(
      matchCurrentCache(req).then((cachedResponse) => {
        if (cachedResponse) {
          const bgUpdate = fetch(req).then((networkResponse) => {
            if (isCacheableResponse(networkResponse)) {
              const copy = networkResponse.clone();
              return caches.open(ACTIVE_CACHE_NAME).then((cache) => cache.put(req, copy));
            }
          }).catch(() => {});
          if (typeof event.waitUntil === 'function') event.waitUntil(bgUpdate);
          return cachedResponse;
        }
        return fetch(req).then((networkResponse) => {
          if (isCacheableResponse(networkResponse)) {
            const copy = networkResponse.clone();
            const cacheTask = caches.open(ACTIVE_CACHE_NAME).then((cache) => cache.put(req, copy)).catch(() => {});
            if (typeof event.waitUntil === 'function') event.waitUntil(cacheTask);
          }
          return networkResponse;
        });
      })
    );
    return;
  }

  // A controlled page loads its document and scripts from the same successfully
  // installed set. A failed addAll must not feed half an update into the old cache.
  const core = self.registration?.scope && PRECACHE_ASSETS.some(rel =>
    new URL(rel,self.registration.scope).pathname === url.pathname);
  if (core && (req.destination === 'worker' || req.destination === 'document' || req.destination === 'script' || req.destination === 'style')) {
    event.respondWith(caches.open(ACTIVE_CACHE_NAME).then(async cache => {
      const installed = await cache.match(url.origin + url.pathname);
      return installed || fetchWithTimeout(req, NETWORK_TIMEOUT_MS);
    }));
    return;
  }

  // Other navigations, script fetches and configuration retain Network-First.
  if (isNavigate || isCodeOrConfig) {
    event.respondWith(
      fetchWithTimeout(req, NETWORK_TIMEOUT_MS).then(async (networkResponse) => {
        if (networkResponse.status >= 500 || networkResponse.status === 404) {
          const cached = await matchCurrentCache(req, isNavigate).catch(() => null);
          if (cached) return cached;
        }
        if (!core && isCacheableResponse(networkResponse)) {
          const copy = networkResponse.clone();
          const cacheTask = caches.open(ACTIVE_CACHE_NAME).then((cache) => cache.put(req, copy)).catch(() => {});
          if (typeof event.waitUntil === 'function') event.waitUntil(cacheTask);
        }
        return networkResponse;
      }).catch(() => {
        return matchCurrentCache(req, isNavigate).then((cached) => {
          if (cached) return cached;
          if (isNavigate) {
            if (typeof Response !== 'undefined') {
              return new Response('Offline', { status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
            }
          }
          return Promise.reject(new Error('network_offline'));
        });
      })
    );
    return;
  }

  // 非白名单静态后缀（避免把动态接口或无后缀路径误写入永久缓存）直接放行网络
  if (!STATIC_CACHE_EXT_RE.test(lowerPath)) return;

  // 图标/字体/WebManifest 等已知静态媒体资源采用 Cache-First + waitUntil 保活后台更新
  event.respondWith(
    matchCurrentCache(req).then((cachedResponse) => {
      if (cachedResponse) {
        const bgUpdate = fetch(req).then((networkResponse) => {
          if (isCacheableResponse(networkResponse)) {
            const copy = networkResponse.clone();
            return caches.open(ACTIVE_CACHE_NAME).then((cache) => cache.put(req, copy));
          }
        }).catch(() => {});
        if (typeof event.waitUntil === 'function') event.waitUntil(bgUpdate);
        return cachedResponse;
      }

      return fetch(req).then((networkResponse) => {
        if (!isCacheableResponse(networkResponse)) {
          return networkResponse;
        }
        const responseToCache = networkResponse.clone();
        const cacheTask = caches.open(ACTIVE_CACHE_NAME).then((cache) => cache.put(req, responseToCache)).catch(() => {});
        if (typeof event.waitUntil === 'function') event.waitUntil(cacheTask);
        return networkResponse;
      });
    })
  );
});
