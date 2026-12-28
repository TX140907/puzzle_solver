/**
 * Cloudflare Pages edge middleware for PuzzleSolver:
 * - Canonical redirects (www -> apex, legacy ?mode=..., trailing slashes / .html)
 * - Route-specific SEO metadata & guide panel pruning for solver routes
 * - Optional Google AdSense injection (OFF by default)
 *
 * Environment variables (Cloudflare Pages -> Settings -> Environment variables):
 *   - ADSENSE_CLIENT : Optional. Valid only when matching /^ca-pub-\d{16}$/.
 *                      When unset or invalid, AdSense stays OFF and output is unchanged.
 *   - ADSENSE_SLOT   : Optional. Valid only when matching /^\d{6,12}$/.
 *                      When valid together with ADSENSE_CLIENT, fills <div data-ad-slot>
 *                      placeholders on AD_ROUTES with responsive ad units.
 *
 * Important:
 *   - Cloudflare Pages requires a redeploy after adding or changing these variables.
 *   - A Google-certified consent message must be turned on in AdSense
 *     (Privacy & messaging) for visitors in the EEA, UK, and Switzerland.
 */

const ACTIVE_MODE_CLS =
  'px-2 sm:px-4 py-1.5 rounded-lg text-xs sm:text-sm font-semibold transition-all bg-white text-indigo-700 shadow-sm whitespace-nowrap text-center';
const INACTIVE_MODE_CLS =
  'px-2 sm:px-4 py-1.5 rounded-lg text-xs sm:text-sm font-medium transition-all text-slate-600 hover:text-slate-900 whitespace-nowrap text-center';

const ADSENSE_CLIENT_RE = /^ca-pub-\d{16}$/;
const ADSENSE_SLOT_RE = /^\d{6,12}$/;
const NON_HTML_EXT_RE = /\.(?:js|css|json|png|jpe?g|webp|gif|ico|svg|webmanifest|txt|xml|woff2?)$/i;

const AD_ROUTES = new Set([
  '/',
  '/killer-sudoku-solver',
  '/sudoku-solver',
  '/nonogram-solver',
  '/daily',
  '/killer-sudoku-combinations',
  '/guides',
  '/sudoku-techniques',
  '/killer-sudoku-rule-of-45',
  '/how-to-solve-nonograms',
  '/printable-puzzles',
  '/printable-killer-sudoku',
  '/play-sudoku',
  '/play-killer-sudoku',
  '/play-nonograms',
  '/easy-sudoku',
  '/medium-sudoku',
  '/hard-sudoku',
  '/expert-sudoku',
  '/master-sudoku',
  '/extreme-sudoku',
  '/easy-killer-sudoku',
  '/medium-killer-sudoku',
  '/hard-killer-sudoku',
  '/expert-killer-sudoku',
  '/easy-nonograms',
  '/medium-nonograms',
  '/hard-nonograms',
  '/expert-nonograms',
  '/insane-nonograms',
  '/nonogram-maker',
]);

const PRIVACY_ADS_STATUS =
  'We show ads served by Google AdSense. Visitors in regions that require it are asked for consent before advertising cookies are used.';

function getAdsConfig(env) {
  if (!env) return null;
  const rawClient = typeof env.ADSENSE_CLIENT === 'string' ? env.ADSENSE_CLIENT.trim() : '';
  if (!ADSENSE_CLIENT_RE.test(rawClient)) return null;
  const rawSlot = typeof env.ADSENSE_SLOT === 'string' ? env.ADSENSE_SLOT.trim() : '';
  const slot = ADSENSE_SLOT_RE.test(rawSlot) ? rawSlot : null;
  return {
    client: rawClient,
    pubId: rawClient.slice(3),
    slot,
  };
}

function buildAdsTxtResponse(ads, method) {
  const body = method === 'HEAD' ? null : `google.com, ${ads.pubId}, DIRECT, f08c47fec0942fa0\n`;
  return new Response(body, {
    status: 200,
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': 'public, max-age=3600',
    },
  });
}

function stripConditionalHeaders(headers) {
  const next = new Headers(headers);
  next.delete('if-none-match');
  next.delete('if-modified-since');
  return next;
}

function stripValidators(response) {
  const headers = new Headers(response.headers);
  headers.delete('etag');
  headers.delete('last-modified');
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function fetchUpstream(context, ads, targetUrl) {
  const method = context.request.method;
  const canStrip = ads && (method === 'GET' || method === 'HEAD');
  const reqUrl = targetUrl || context.request.url;
  const pathname = new URL(reqUrl).pathname;
  const shouldStrip = canStrip && !NON_HTML_EXT_RE.test(pathname);
  const headers = shouldStrip ? stripConditionalHeaders(context.request.headers) : context.request.headers;

  if (targetUrl) {
    const req = new Request(reqUrl, { method, headers });
    return context.env && context.env.ASSETS
      ? context.env.ASSETS.fetch(req)
      : context.next();
  }

  if (shouldStrip) {
    const req = new Request(reqUrl, { method, headers });
    return context.next(req);
  }

  return context.next();
}

function applyAds(response, cleanPath, ads) {
  if (!ads || response.status !== 200) {
    return response;
  }
  const contentType = (response.headers.get('content-type') || '').toLowerCase();
  if (!contentType.includes('text/html')) {
    return response;
  }

  const showAds = AD_ROUTES.has(cleanPath);
  let headAdditions = `<meta name="google-adsense-account" content="${ads.client}">`;
  if (showAds) {
    headAdditions += `<script async src="https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=${ads.client}" crossorigin="anonymous"></script>`;
  }

  let rewriter = new HTMLRewriter().on('head', {
    element(el) {
      el.append(headAdditions, { html: true });
    },
  });

  if (showAds && ads.slot) {
    const adMarkup =
      `<p class="ad-label">Advertisement</p>` +
      `<ins class="adsbygoogle" style="display:block" data-ad-client="${ads.client}" data-ad-slot="${ads.slot}" data-ad-format="auto" data-full-width-responsive="true"></ins>` +
      `<script>(adsbygoogle = window.adsbygoogle || []).push({});</script>`;
    rewriter = rewriter.on('div[data-ad-slot]', {
      element(el) {
        el.removeAttribute('hidden');
        el.setInnerContent(adMarkup, { html: true });
      },
    });
  }

  if (cleanPath === '/privacy') {
    rewriter = rewriter.on('p#ads-status', {
      element(el) {
        el.setInnerContent(PRIVACY_ADS_STATUS);
      },
    });
  }

  return rewriter.transform(stripValidators(response));
}

function buildRouteJsonLd(name, url, description) {
  return JSON.stringify({
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'WebApplication',
        name,
        url,
        applicationCategory: 'GameApplication',
        operatingSystem: 'Web',
        offers: { '@type': 'Offer', price: '0', priceCurrency: 'USD' },
        description,
      },
    ],
  });
}

const ROUTE_SEO_META = {
  '/killer-sudoku-solver': {
    mode: 'killer',
    canonical: 'https://puzzlesolver.xyz/killer-sudoku-solver',
    title: 'Killer Sudoku Solver from a Photo, Cages & Sums | PuzzleSolver',
    description:
      'Upload a photo or screenshot of a Killer Sudoku: the solver reads the dashed cages, corner sums and digits, then solves it or gives step-by-step hints. Free.',
    h1: 'Killer Sudoku Solver: from photo to solution',
    intro:
      'Upload a screenshot or photo. We read the cages, sums and digits, then solve the puzzle or guide you step by step.',
    uploadTitle: 'Upload a Killer Sudoku Screenshot',
    jsonLd: buildRouteJsonLd(
      'PuzzleSolver Killer Sudoku Solver',
      'https://puzzlesolver.xyz/killer-sudoku-solver',
      'Free Killer Sudoku solver. Enter dashed cages manually or upload a Killer Sudoku screenshot for instant C++ solving and Rule of 45 hints.'
    ),
  },
  '/sudoku-solver': {
    mode: 'classic',
    canonical: 'https://puzzlesolver.xyz/sudoku-solver',
    title: 'Sudoku Solver from Image or Photo, Step by Step | PuzzleSolver',
    description:
      'Upload a Sudoku photo, screenshot or newspaper grid, or type the digits. Get the full solution or hints that explain each step. Free, no sign-up.',
    h1: 'Sudoku Solver: from photo to solution',
    intro:
      'Upload a screenshot, a photo or a newspaper grid. We read the digits, then solve the puzzle or guide you step by step.',
    uploadTitle: 'Upload a Classic Sudoku Screenshot',
    jsonLd: buildRouteJsonLd(
      'PuzzleSolver Classic Sudoku Solver',
      'https://puzzlesolver.xyz/sudoku-solver',
      'Free online 9x9 Sudoku solver. Enter given digits manually or upload a Sudoku screenshot for instant solving, pencil notes, and logical hints.'
    ),
  },
  '/nonogram-solver': {
    mode: 'nonogram',
    canonical: 'https://puzzlesolver.xyz/nonogram-solver',
    title: 'Nonogram Solver from Image, Picross Too | PuzzleSolver',
    description:
      'Upload a Nonogram or Picross screenshot and the solver reads the row and column clues. See the picture or get hints line by line. Grids up to 35x35.',
    h1: 'Nonogram Solver: from photo to picture',
    intro:
      'Upload a Nonogram or Picross puzzle. We read the row and column clues, then reveal the picture or guide you line by line.',
    uploadTitle: 'Upload a Nonogram Screenshot',
    jsonLd: buildRouteJsonLd(
      'PuzzleSolver Nonogram & Picross Solver',
      'https://puzzlesolver.xyz/nonogram-solver',
      'Free Nonogram and Picross solver supporting screenshot OCR and manual entry for grids from 4x4 up to 35x35+, progressive hints, and PNG export.'
    ),
  },
};

const MODE_QUERY_REDIRECTS = {
  killer: '/killer-sudoku-solver',
  classic: '/sudoku-solver',
  nonogram: '/nonogram-solver',
};

export async function onRequest(context) {
  const url = new URL(context.request.url);

  // 1. Consolidate www -> apex with 301 redirect
  if (url.hostname === 'www.puzzlesolver.xyz') {
    url.hostname = 'puzzlesolver.xyz';
    return Response.redirect(url.toString(), 301);
  }

  const ads = getAdsConfig(context.env);

  // 1b. Serve /ads.txt dynamically when a valid ADSENSE_CLIENT is configured
  if (
    ads &&
    url.pathname === '/ads.txt' &&
    (context.request.method === 'GET' || context.request.method === 'HEAD')
  ) {
    return buildAdsTxtResponse(ads, context.request.method);
  }

  // 2. Redirect legacy ?mode=... URLs on "/" (or "/index.html") to clean canonical solver paths
  const rawLower = url.pathname.toLowerCase();
  if ((rawLower === '/' || rawLower === '/index.html') && url.searchParams.has('mode')) {
    const modeParam = (url.searchParams.get('mode') || '').trim().toLowerCase();
    const targetPath = MODE_QUERY_REDIRECTS[modeParam];
    if (targetPath) {
      const targetUrl = new URL(targetPath, url.origin);
      for (const [k, v] of url.searchParams.entries()) {
        if (k.toLowerCase() !== 'mode') {
          targetUrl.searchParams.append(k, v);
        }
      }
      return Response.redirect(targetUrl.toString(), 301);
    }
  }

  // 3. Normalize trailing slash, uppercase, or .html variants of solver routes with 301 redirect
  let cleanPath = url.pathname.replace(/\/+$/, '').toLowerCase() || '/';
  if (cleanPath.endsWith('.html')) {
    cleanPath = cleanPath.slice(0, -5) || '/';
  }

  const meta = ROUTE_SEO_META[cleanPath];
  if (meta && url.pathname !== cleanPath) {
    const targetUrl = new URL(cleanPath + url.search, url.origin);
    return Response.redirect(targetUrl.toString(), 301);
  }

  if (!meta) {
    const response = await fetchUpstream(context, ads);
    if (cleanPath === '/') {
      const contentType = response.headers.get('content-type') || '';
      if (!contentType.includes('text/html')) {
        return response;
      }
      const removeEl = { element(el) { el.remove(); } };
      const rewritten = new HTMLRewriter()
        .on('#guide-panel-killer', removeEl)
        .on('#guide-panel-classic', removeEl)
        .on('#guide-panel-nonogram', removeEl)
        .transform(response);
      return applyAds(rewritten, cleanPath, ads);
    }
    return applyAds(response, cleanPath, ads);
  }

  // 4. Serve index.html via ASSETS (required once web/404.html disables SPA fallback)
  const response = await fetchUpstream(context, ads, new URL('/', url.origin).toString());

  const contentType = response.headers.get('content-type') || '';
  if (!contentType.includes('text/html')) {
    return response;
  }

  const setModeAttr = (targetMode) => ({
    element(el) {
      const isOn = meta.mode === targetMode;
      el.setAttribute('class', isOn ? ACTIVE_MODE_CLS : INACTIVE_MODE_CLS);
      el.setAttribute('aria-selected', String(isOn));
    },
  });

  const setGuidePanelAttr = (targetMode) => ({
    element(el) {
      if (meta.mode === targetMode) {
        el.setAttribute('class', 'space-y-4');
      } else {
        el.remove();
      }
    },
  });

  const rewritten = new HTMLRewriter()
    .on('title', {
      element(el) {
        el.setInnerContent(meta.title);
      },
    })
    .on('meta[name="description"]', {
      element(el) {
        el.setAttribute('content', meta.description);
      },
    })
    .on('link[rel="canonical"]', {
      element(el) {
        el.setAttribute('href', meta.canonical);
      },
    })
    .on('meta[property="og:title"]', {
      element(el) {
        el.setAttribute('content', meta.title);
      },
    })
    .on('meta[property="og:description"]', {
      element(el) {
        el.setAttribute('content', meta.description);
      },
    })
    .on('meta[property="og:url"]', {
      element(el) {
        el.setAttribute('content', meta.canonical);
      },
    })
    .on('meta[name="twitter:title"]', {
      element(el) {
        el.setAttribute('content', meta.title);
      },
    })
    .on('meta[name="twitter:description"]', {
      element(el) {
        el.setAttribute('content', meta.description);
      },
    })
    .on('script#page-jsonld', {
      element(el) {
        el.setInnerContent(meta.jsonLd, { html: true });
      },
    })
    .on('#hero', {
      element(el) {
        el.setAttribute('data-mode', meta.mode);
      },
    })
    .on('h1#page-seo-h1', {
      element(el) {
        el.setInnerContent(meta.h1);
      },
    })
    .on('p#page-seo-intro', {
      element(el) {
        el.setInnerContent(meta.intro);
      },
    })
    .on('h3#upload-title', {
      element(el) {
        el.setInnerContent(meta.uploadTitle);
      },
    })
    .on('#btn-mode-killer', setModeAttr('killer'))
    .on('#btn-mode-classic', setModeAttr('classic'))
    .on('#btn-mode-nonogram', setModeAttr('nonogram'))
    .on('#guide-panel-killer', setGuidePanelAttr('killer'))
    .on('#guide-panel-classic', setGuidePanelAttr('classic'))
    .on('#guide-panel-nonogram', setGuidePanelAttr('nonogram'))
    .on('#home-overview', {
      element(el) {
        el.remove();
      },
    })
    .transform(response);

  return applyAds(rewritten, cleanPath, ads);
}
