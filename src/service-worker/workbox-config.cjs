module.exports = {
  globDirectory: "dist/public/",
  globPatterns: [
    "index.html",
    "404.html",
    "index.css",
    "index.js",
    "theme-init.js",
    "manifest.json",
    "favicon.ico",
    "apple-touch-icon.png",
    "assets/icons/*.png",
    "assets/audio/*.wav",
  ],
  globIgnores: [
    "**/bin/**",
    "**/coverage/**",
    "**/node_modules/**",
    "assets/v86**/**",
    "assets/monaco/**",
    "index.ts",
    "**service-worker**/**",
    "workbox-*.cjs",
    "workbox-*.js",
    // Exclude non-runtime files from precache
    "**/*.test.js",
    "e2e/**",
    "electron/**",
    "**/__mocks__/**",
    "**/*TestHarness.js",
    "**/*testHarness.js",
    "jest.config.js",
    "playwright.config.js",
    "tsconfig.json",
    "package-lock.json",
    "**/routes.json",
    "files/**",
    "assets/screenshots/**",
    "assets/cache/**",
    "webllm-*.js",
    "transformers-*.js",
    "pdf.worker.js",
  ],
  swDest: "dist/public/service-worker.js",
  sourcemap: false,
  importScripts: [
    "service-worker/fetch-proxy.js",
    "service-worker/push-handler.js",
    "service-worker/share-target.js",
  ],
  // // Force new service worker to activate and control pages immediately (bypassing dialog asking for reload).
  // skipWaiting: true,
  clientsClaim: true,
  navigateFallback: "index.html",
  navigateFallbackAllowlist: [
    /^\/$/,
    /^(?:\/[^/]+)*\/$/,
    /^(?:\/[^/]+)*\/(chat|files|pages|tasks|settings)(?:\/.*)?$/,
  ],
  navigateFallbackDenylist: [
    /\/assets\//,
    /\.(png|jpe?g|gif|webp|svg|ico|bmp|avif|mp4|webm|mp3|wav|ogg|pdf|zip|gz|tar|css|js|json|wasm)$/i,
  ],
  cleanupOutdatedCaches: true,
  // https://developer.chrome.com/docs/workbox/modules/workbox-build#property-BasePartial-maximumFileSizeToCacheInBytes
  // maximumFileSizeToCacheInBytes: 1024 * 1024 * 6, // 6MB
  maximumFileSizeToCacheInBytes: 1024 * 1024 * 1024 * 10, // 10GB
  // define runtime caching rules
  runtimeCaching: [
    {
      // Serve immutable content-hashed Rolldown JS chunks Cache-First so
      // active sessions never 404 when a deployment swaps chunk hashes.
      urlPattern: ({ url, sameOrigin }) => {
        if (
          url.pathname.startsWith("/assets/v86.9pfs/") ||
          url.pathname.startsWith("/assets/unkernel/") ||
          /^\/assets\/v\d+\.\d+\.\d+[^/]*\//.test(url.pathname) ||
          url.pathname.startsWith("/unkernel/assets/")
        ) {
          return false;
        }

        const hostname = url.hostname.toLowerCase();

        const isBypassDomain =
          hostname === "huggingface.co" ||
          hostname.endsWith(".huggingface.co") ||
          hostname.endsWith(".hf.co") ||
          hostname === "hf.co" ||
          hostname === "hf-mirror.com" ||
          hostname.endsWith(".hf-mirror.com") ||
          hostname === "cdnjs.cloudflare.com" ||
          hostname === "esm.sh" ||
          hostname.endsWith(".esm.sh") ||
          hostname === "unpkg.com" ||
          hostname === "cdn.jsdelivr.net" ||
          hostname.endsWith(".jsdelivr.net") ||
          hostname === "esm.run" ||
          hostname === "openrouter.ai" ||
          hostname.endsWith(".openrouter.ai") ||
          hostname === "api.telegram.org";

        if (isBypassDomain) {
          return false;
        }

        if (url.pathname.startsWith("/api/control/")) {
          return false;
        }

        const isShareTargetPath = url.pathname.endsWith(
          "/share/share-target.html",
        );

        const isProxyPath =
          url.pathname === "/proxy" ||
          url.pathname.startsWith("/git-proxy/") ||
          isShareTargetPath ||
          url.pathname.startsWith("/push/") ||
          url.pathname.startsWith("/schedule/") ||
          url.pathname.startsWith("/telegram/");

        const isLoopback =
          hostname === "localhost" ||
          hostname === "127.0.0.1" ||
          hostname === "::1" ||
          hostname === "[::1]";

        if (isLoopback && isProxyPath) {
          return false;
        }

        if (typeof sameOrigin === "boolean" && !sameOrigin) {
          return false;
        }

        if (
          url.pathname.includes("/.agents/") ||
          url.pathname.includes("/files/") ||
          url.pathname.includes("/pages/") ||
          url.pathname.includes("/assets/") ||
          url.pathname.includes("/service-worker/")
        ) {
          return false;
        }

        if (
          url.pathname.endsWith(".worker.js") ||
          /\/workbox-[^/]+\.js$/i.test(url.pathname)
        ) {
          return false;
        }

        return /\/[^/]+-[A-Za-z0-9_-]{8}\.js$/.test(url.pathname);
      },

      handler: "CacheFirst",

      options: {
        cacheName: "shadow-claw-chunks-cache",

        expiration: {
          maxEntries: 150,
          maxAgeSeconds: 30 * 24 * 60 * 60,
        },
      },
    },
    {
      // Lazily cache Monaco editor host and language worker assets on demand.
      urlPattern: ({ url, sameOrigin }) => {
        if (typeof sameOrigin === "boolean" && !sameOrigin) {
          return false;
        }

        return /(?:^|\/)assets\/monaco\//.test(url.pathname);
      },

      handler: "CacheFirst",

      options: {
        cacheName: "shadow-claw-monaco-cache",

        expiration: {
          maxEntries: 120,
          maxAgeSeconds: 30 * 24 * 60 * 60,
        },
      },
    },
    {
      // exclude loopback proxy paths, Hugging Face / model downloads, CDN hosts, and channel endpoints
      urlPattern: ({ url, sameOrigin }) => {
        // Skip VM asset paths to avoid flooding CacheStorage with high-volume chunk requests.
        if (
          url.pathname.startsWith("/assets/v86.9pfs/") ||
          url.pathname.startsWith("/assets/unkernel/") ||
          /^\/assets\/v\d+\.\d+\.\d+[^/]*\//.test(url.pathname) ||
          url.pathname.startsWith("/unkernel/assets/")
          //   || url.pathname.startsWith("/assets/v86.ext2/")
        ) {
          return false;
        }

        const hostname = url.hostname.toLowerCase();

        const isBypassDomain =
          hostname === "huggingface.co" ||
          hostname.endsWith(".huggingface.co") ||
          hostname.endsWith(".hf.co") ||
          hostname === "hf.co" ||
          hostname === "hf-mirror.com" ||
          hostname.endsWith(".hf-mirror.com") ||
          hostname === "cdnjs.cloudflare.com" ||
          hostname === "esm.sh" ||
          hostname.endsWith(".esm.sh") ||
          hostname === "unpkg.com" ||
          hostname === "cdn.jsdelivr.net" ||
          hostname.endsWith(".jsdelivr.net") ||
          hostname === "esm.run" ||
          hostname === "openrouter.ai" ||
          hostname.endsWith(".openrouter.ai") ||
          hostname === "api.telegram.org";

        if (isBypassDomain) {
          return false;
        }

        // Never cache streaming control plane, proxy, or server-side API endpoints
        const isControlPlanePath = url.pathname.startsWith("/api/control/");
        if (isControlPlanePath) {
          return false;
        }

        const isShareTargetPath = url.pathname.endsWith(
          "/share/share-target.html",
        );

        const isProxyPath =
          url.pathname === "/proxy" ||
          url.pathname.startsWith("/git-proxy/") ||
          isShareTargetPath ||
          url.pathname.startsWith("/push/") ||
          url.pathname.startsWith("/schedule/") ||
          url.pathname.startsWith("/telegram/");

        const isLoopback =
          hostname === "localhost" ||
          hostname === "127.0.0.1" ||
          hostname === "::1" ||
          hostname === "[::1]";

        if (isLoopback && isProxyPath) {
          return false;
        }

        // When sameOrigin is provided by Workbox, only cache same-origin assets.
        // Cross-origin requests (e.g. static site calling local control plane/LAN endpoints)
        // should never be intercepted by Workbox runtime cache.
        if (typeof sameOrigin === "boolean") {
          return sameOrigin;
        }

        return true;
      },

      // apply a network-first strategy
      handler: "NetworkFirst",

      options: {
        // use a custom cache name
        cacheName: "shadow-claw-cache",

        expiration: {
          // 365 days
          maxAgeSeconds: 365 * 24 * 60 * 60,
        },

        plugins: [
          {
            fetchDidSucceed: async ({ request, response }) => {
              if (
                response &&
                (response.status === 404 || response.status >= 500) &&
                typeof caches !== "undefined"
              ) {
                try {
                  const cache = await caches.open("shadow-claw-cache");
                  const cached = await cache.match(request);
                  if (cached) {
                    return cached;
                  }
                } catch {}
              }

              return response;
            },
          },
        ],
      },
    },
  ],
};
