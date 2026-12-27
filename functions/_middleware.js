const ACTIVE_MODE_CLS =
  'px-2 sm:px-4 py-1.5 rounded-lg text-xs sm:text-sm font-semibold transition-all bg-white text-indigo-700 shadow-sm whitespace-nowrap text-center';
const INACTIVE_MODE_CLS =
  'px-2 sm:px-4 py-1.5 rounded-lg text-xs sm:text-sm font-medium transition-all text-slate-600 hover:text-slate-900 whitespace-nowrap text-center';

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
    title: 'Killer Sudoku Solver — Online & Screenshot | PuzzleSolver',
    description:
      'Free Killer Sudoku solver. Enter cages manually or upload a Killer Sudoku screenshot to solve the puzzle instantly.',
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
    title: 'Sudoku Solver — Free Online & Screenshot | PuzzleSolver',
    description:
      'Free 9x9 Sudoku solver. Enter numbers manually or upload a Sudoku screenshot to solve the puzzle instantly.',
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
    title: 'Nonogram Solver — Online & Screenshot (Picross) | PuzzleSolver',
    description:
      'Free Nonogram & Picross solver. Enter row and column clues or upload a Nonogram screenshot to solve grids from 4x4 up to 35x35+.',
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
    if (cleanPath === '/') {
      const response = await context.next();
      const contentType = response.headers.get('content-type') || '';
      if (!contentType.includes('text/html')) {
        return response;
      }
      const removeEl = { element(el) { el.remove(); } };
      return new HTMLRewriter()
        .on('#guide-panel-killer', removeEl)
        .on('#guide-panel-classic', removeEl)
        .on('#guide-panel-nonogram', removeEl)
        .transform(response);
    }
    return context.next();
  }

  // 4. Serve index.html via ASSETS (required once web/404.html disables SPA fallback)
  const indexReq = new Request(new URL('/', url.origin).toString(), {
    method: context.request.method,
    headers: context.request.headers,
  });
  const response = context.env && context.env.ASSETS
    ? await context.env.ASSETS.fetch(indexReq)
    : await context.next();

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

  return new HTMLRewriter()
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
}
