const ACTIVE_MODE_CLS =
  'px-2 sm:px-4 py-1.5 rounded-lg text-xs sm:text-sm font-semibold transition-all bg-white text-indigo-700 shadow-sm whitespace-nowrap text-center';
const INACTIVE_MODE_CLS =
  'px-2 sm:px-4 py-1.5 rounded-lg text-xs sm:text-sm font-medium transition-all text-slate-600 hover:text-slate-900 whitespace-nowrap text-center';
const ACTIVE_GUIDE_TAB_CLS =
  'px-2.5 sm:px-3.5 py-1.5 rounded-lg text-xs sm:text-sm font-semibold transition-all bg-white text-indigo-700 shadow-sm text-center whitespace-nowrap';
const INACTIVE_GUIDE_TAB_CLS =
  'px-2.5 sm:px-3.5 py-1.5 rounded-lg text-xs sm:text-sm font-medium transition-all text-slate-600 hover:text-slate-900 text-center whitespace-nowrap';

function buildRouteJsonLd(name, url, description, faqItems) {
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
      {
        '@type': 'FAQPage',
        mainEntity: faqItems.map(([q, a]) => ({
          '@type': 'Question',
          name: q,
          acceptedAnswer: { '@type': 'Answer', text: a },
        })),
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
    h1: 'Killer Sudoku Solver — Solve from Screenshot',
    intro:
      'Upload or paste a Killer Sudoku screenshot to automatically detect dashed cages, corner sums, and digits, then solve the 9×9 board in seconds.',
    uploadTitle: 'Upload a Killer Sudoku Screenshot',
    jsonLd: buildRouteJsonLd(
      'PuzzleSolver Killer Sudoku Solver',
      'https://puzzlesolver.xyz/killer-sudoku-solver',
      'Free Killer Sudoku solver. Enter dashed cages manually or upload a Killer Sudoku screenshot for instant C++ solving and Rule of 45 hints.',
      [
        [
          'How does the Killer Sudoku screenshot solver work?',
          'Upload or paste a Killer Sudoku screenshot in PNG, JPG, or WEBP (up to 10 MB). Our OCR detects dashed cages, corner sum clues, and given digits automatically.',
        ],
        [
          'Can I draw Killer Sudoku cages manually?',
          'Yes. Use Draw Cage (or swipe on mobile) to trace adjacent cells and assign each cage sum from 1 to 45, or switch into Play Mode with Rule of 45 hints.',
        ],
        [
          'Are my uploaded puzzle screenshots saved?',
          'No. Uploaded images are processed transiently to extract clues and automatically deleted afterward.',
        ],
      ]
    ),
  },
  '/sudoku-solver': {
    mode: 'classic',
    canonical: 'https://puzzlesolver.xyz/sudoku-solver',
    title: 'Sudoku Solver — Free Online & Screenshot | PuzzleSolver',
    description:
      'Free 9x9 Sudoku solver. Enter numbers manually or upload a Sudoku screenshot to solve the puzzle instantly.',
    h1: 'Classic Sudoku Solver — Solve from Screenshot',
    intro:
      'Upload or paste a Classic Sudoku screenshot or photo—including newspaper scans and dark mode—to read the grid and solve it instantly.',
    uploadTitle: 'Upload a Classic Sudoku Screenshot',
    jsonLd: buildRouteJsonLd(
      'PuzzleSolver Classic Sudoku Solver',
      'https://puzzlesolver.xyz/sudoku-solver',
      'Free online 9x9 Sudoku solver. Enter given digits manually or upload a Sudoku screenshot for instant solving, pencil notes, and logical hints.',
      [
        [
          'What Classic Sudoku images can the OCR read?',
          'It reads clean phone screenshots, dark-mode themes, skewed camera photos, and newspaper Sudoku scans while filtering out small pencil notes.',
        ],
        [
          'Does it offer step-by-step Sudoku hints instead of spoiling the board?',
          'Yes. Switch to Play Mode to use pencil marks and request single-step hints like Cross-Hatching (Hidden Single) and Naked Pairs.',
        ],
        [
          'Are my uploaded puzzle screenshots saved?',
          'No. Uploaded images are processed transiently to extract clues and automatically deleted afterward.',
        ],
      ]
    ),
  },
  '/nonogram-solver': {
    mode: 'nonogram',
    canonical: 'https://puzzlesolver.xyz/nonogram-solver',
    title: 'Nonogram Solver — Online & Screenshot (Picross) | PuzzleSolver',
    description:
      'Free Nonogram & Picross solver. Enter row and column clues or upload a Nonogram screenshot to solve grids from 4x4 up to 35x35+.',
    h1: 'Nonogram & Picross Solver — Solve from Screenshot',
    intro:
      'Upload or paste a Nonogram or Picross screenshot (4×4 up to 35×35+) to read row and column clues automatically and get the full solution instantly.',
    uploadTitle: 'Upload a Nonogram Screenshot',
    jsonLd: buildRouteJsonLd(
      'PuzzleSolver Nonogram & Picross Solver',
      'https://puzzlesolver.xyz/nonogram-solver',
      'Free Nonogram and Picross solver supporting screenshot OCR and manual entry for grids from 4x4 up to 35x35+, progressive hints, and PNG export.',
      [
        [
          'What Nonogram grid sizes are supported?',
          'Both the screenshot solver and manual Nonogram solver handle rectangular and square grids from 4x4 up to 35x35+, including multi-digit clues and zero-clue lines.',
        ],
        [
          'What happens if a Nonogram screenshot clue is blurry?',
          'Uncertain OCR clues are highlighted in yellow so you can review or fix them in the editor before solving, and row/column sum totals are checked automatically.',
        ],
        [
          'Are my uploaded puzzle screenshots saved?',
          'No. Uploaded images are processed transiently to extract clues and automatically deleted afterward.',
        ],
      ]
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

  const setGuideTabAttr = (targetMode) => ({
    element(el) {
      const isOn = meta.mode === targetMode;
      el.setAttribute('class', isOn ? ACTIVE_GUIDE_TAB_CLS : INACTIVE_GUIDE_TAB_CLS);
      el.setAttribute('aria-selected', String(isOn));
    },
  });

  const setGuidePanelAttr = (targetMode) => ({
    element(el) {
      const isOn = meta.mode === targetMode;
      el.setAttribute('class', isOn ? 'space-y-4' : 'hidden space-y-4');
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
    .on('#guide-tab-killer', setGuideTabAttr('killer'))
    .on('#guide-tab-classic', setGuideTabAttr('classic'))
    .on('#guide-tab-nonogram', setGuideTabAttr('nonogram'))
    .on('#guide-panel-killer', setGuidePanelAttr('killer'))
    .on('#guide-panel-classic', setGuidePanelAttr('classic'))
    .on('#guide-panel-nonogram', setGuidePanelAttr('nonogram'))
    .transform(response);
}
