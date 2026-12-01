const ROUTE_SEO_META = {
  '/killer-sudoku-solver': {
    canonical: 'https://puzzlesolver.xyz/killer-sudoku-solver',
    title: 'Killer Sudoku Solver — Online & Screenshot | PuzzleSolver',
    description:
      'Free Killer Sudoku solver. Enter cages manually or upload a Killer Sudoku screenshot to solve the puzzle instantly.',
    h1: 'Killer Sudoku Solver — Screenshot OCR & Cage Hints',
    uploadTitle: 'Upload a Killer Sudoku Screenshot',
  },
  '/sudoku-solver': {
    canonical: 'https://puzzlesolver.xyz/sudoku-solver',
    title: 'Sudoku Solver — Free Online & Screenshot | PuzzleSolver',
    description:
      'Free 9x9 Sudoku solver. Enter numbers manually or upload a Sudoku screenshot to solve the puzzle instantly.',
    h1: 'Classic Sudoku Solver — Screenshot OCR & Play Mode',
    uploadTitle: 'Upload a Classic Sudoku Screenshot',
  },
  '/nonogram-solver': {
    canonical: 'https://puzzlesolver.xyz/nonogram-solver',
    title: 'Nonogram Solver — Online & Screenshot (Picross) | PuzzleSolver',
    description:
      'Free Nonogram & Picross solver. Enter row and column clues or upload a Nonogram screenshot to solve grids from 4x4 up to 35x35+.',
    h1: 'Nonogram & Picross Solver — Screenshot OCR up to 35×35+',
    uploadTitle: 'Upload a Nonogram Screenshot',
  },
};

export async function onRequest(context) {
  const url = new URL(context.request.url);

  // 1. Consolidate www -> apex with 301 redirect
  if (url.hostname === 'www.puzzlesolver.xyz') {
    url.hostname = 'puzzlesolver.xyz';
    return Response.redirect(url.toString(), 301);
  }

  const response = await context.next();
  const contentType = response.headers.get('content-type') || '';
  if (!contentType.includes('text/html')) {
    return response;
  }

  let cleanPath = url.pathname.replace(/\/+$/, '').toLowerCase() || '/';
  if (cleanPath.endsWith('.html')) {
    cleanPath = cleanPath.slice(0, -5) || '/';
  }

  const meta = ROUTE_SEO_META[cleanPath];
  if (!meta) {
    return response;
  }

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
    .on('h1#page-seo-h1', {
      element(el) {
        el.setInnerContent(meta.h1);
      },
    })
    .on('h3#upload-title', {
      element(el) {
        el.setInnerContent(meta.uploadTitle);
      },
    })
    .transform(response);
}
