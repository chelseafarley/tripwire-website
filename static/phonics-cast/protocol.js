/**
 * Pure protocol + render orchestration for the Cast receiver.
 * Separated for Node unit tests without CAF/PDF.js.
 */

export function validateStateMessage(data, approvedBookIds) {
  if (!data || typeof data !== 'object') {
    return { ok: false, code: 'MALFORMED', message: 'not an object' };
  }
  if (data.v !== 1) {
    return { ok: false, code: 'BAD_VERSION', message: 'unsupported v' };
  }
  if (data.type === 'idle') {
    if (typeof data.sessionId !== 'string' || !data.sessionId) {
      return { ok: false, code: 'BAD_SESSION', message: 'sessionId required' };
    }
    if (typeof data.seq !== 'number' || !Number.isFinite(data.seq)) {
      return { ok: false, code: 'BAD_SEQ', message: 'seq required' };
    }
    return { ok: true };
  }
  if (data.type !== 'state' && data.type !== 'prefetch') {
    return { ok: false, code: 'BAD_TYPE', message: 'expected state' };
  }
  if (typeof data.sessionId !== 'string' || !data.sessionId) {
    return { ok: false, code: 'BAD_SESSION', message: 'sessionId required' };
  }
  if (typeof data.seq !== 'number' || !Number.isFinite(data.seq)) {
    return { ok: false, code: 'BAD_SEQ', message: 'seq required' };
  }
  if (typeof data.bookId !== 'string' || !approvedBookIds.has(data.bookId)) {
    return { ok: false, code: 'UNKNOWN_BOOK', message: 'book not approved' };
  }
  if (typeof data.pageIndex !== 'number' || data.pageIndex < 0) {
    return { ok: false, code: 'BAD_PAGE', message: 'pageIndex invalid' };
  }
  if (data.displayPageIndexes != null) {
    const pages = data.displayPageIndexes;
    if (!Array.isArray(pages) || pages.length < 1 || pages.length > 2) {
      return { ok: false, code: 'BAD_DISPLAY_PAGES', message: 'displayPageIndexes invalid' };
    }
    for (const p of pages) {
      if (typeof p !== 'number' || p < 0 || !Number.isFinite(p)) {
        return { ok: false, code: 'BAD_DISPLAY_PAGES', message: 'displayPageIndexes invalid' };
      }
    }
  }
  if (data.selection != null) {
    const s = data.selection;
    if (
      typeof s !== 'object' ||
      typeof s.wordIndex !== 'number' ||
      typeof s.start !== 'number' ||
      typeof s.end !== 'number' ||
      s.end < s.start
    ) {
      return { ok: false, code: 'BAD_SELECTION', message: 'selection invalid' };
    }
  }
  // Never accept fetch URLs from sender.
  if (data.pdfUrl || data.fetchUrl || data.url) {
    return { ok: false, code: 'FORBIDDEN_URL', message: 'arbitrary URLs rejected' };
  }
  return { ok: true };
}

function normalizeDisplayPages(data) {
  if (Array.isArray(data.displayPageIndexes) && data.displayPageIndexes.length) {
    return data.displayPageIndexes.map((n) => Math.trunc(n));
  }
  return [Math.trunc(data.pageIndex)];
}

function pageText(page) {
  return (page.words || []).map((word) => word.text || '').join(' ');
}

function isCopyrightPage(joined) {
  return (
    joined.includes('whānau notes') ||
    joined.includes('whanau notes') ||
    joined.includes('copyright crown') ||
    joined.includes('all rights reserved') ||
    (joined.includes('published') && joined.includes('ministry of education'))
  );
}

function isTitlePage(page, joined, wordCount) {
  if (wordCount > 40) return false;
  if (joined.includes('illustrated')) return true;
  if (!joined.includes(' by ')) return false;
  return joined.includes('ministry of education') || page.pageIndex <= 2;
}

function isTeachingPage(joined) {
  const markers = [
    'teaching notes',
    'focus points',
    'focus point',
    'before reading',
    'during reading',
    'discussion questions',
    'story retell',
    'phonological awareness',
    'regular words for sounding out',
    'high utility non-decodable',
    'use previously learned letters',
  ];
  return markers.some((marker) => joined.includes(marker));
}

function isBackCover(page, joined, pageCount) {
  if (page.pageIndex !== pageCount - 1 || pageCount < 4) return false;
  return (
    joined.includes('focus sounds') ||
    joined.includes('focus ') ||
    joined.includes('isbn') ||
    joined.includes('this book introduces')
  );
}

function pageShowsAlone(page, pageCount) {
  const words = page.words || [];
  const joined = pageText(page).toLowerCase();
  if (isCopyrightPage(joined)) return true;
  if (page.pageIndex === 0) return true;
  if (isTitlePage(page, joined, words.length)) return true;
  if (isTeachingPage(joined)) return true;
  if (isBackCover(page, joined, pageCount)) return true;
  return false;
}

function bookUsesSpreads(pages) {
  if (!pages || pages.length < 4) return false;
  const aspects = pages
    .map((page) => page.width / page.height)
    .sort((a, b) => a - b);
  const median = aspects[Math.floor(aspects.length / 2)];
  if (median >= 1.15) return false;
  const mid = pages.slice(2, pages.length > 4 ? pages.length - 2 : pages.length);
  if (!mid.length) return false;
  const low = mid.filter((page) => (page.words || []).length <= 2).length;
  return low / mid.length >= 0.35;
}

export function neighborSpreadsForBook(metadata, displayPages) {
  const pageCount = metadata && Array.isArray(metadata.pages) ? metadata.pages.length : 0;
  if (!pageCount || !Array.isArray(displayPages) || !displayPages.length) return [];
  const first = displayPages[0];
  const last = displayPages[displayPages.length - 1];
  const spreads = [];
  if (first > 0) spreads.push(displayPagesForBook(metadata, first - 1));
  if (last < pageCount - 1) spreads.push(displayPagesForBook(metadata, last + 1));
  return spreads;
}

export function displayPagesForBook(metadata, pageIndex) {
  const pages = metadata && Array.isArray(metadata.pages) ? metadata.pages : [];
  const pageCount = pages.length;
  const index = Math.max(0, Math.min(pageCount - 1, Math.trunc(pageIndex)));
  if (!bookUsesSpreads(pages) || pageShowsAlone(pages[index], pageCount)) {
    return [index];
  }
  let start = index;
  while (start > 0 && !pageShowsAlone(pages[start - 1], pageCount)) start -= 1;
  let end = index;
  while (end + 1 < pageCount && !pageShowsAlone(pages[end + 1], pageCount)) end += 1;
  const left = start + Math.floor((index - start) / 2) * 2;
  const right = left + 1;
  if (right > end) return [left];
  return [left, right];
}

function sameHighlightLine(a, b) {
  const overlap = Math.min(a[3], b[3]) - Math.max(a[1], b[1]);
  const minHeight = Math.min(a[3] - a[1], b[3] - b[1]);
  return minHeight > 0 && overlap >= minHeight * 0.5;
}

export function mergeHighlightRects(rects) {
  const sorted = (rects || [])
    .map((rect) => [Number(rect[0]), Number(rect[1]), Number(rect[2]), Number(rect[3])])
    .filter((rect) => rect.every((value) => Number.isFinite(value)))
    .sort((a, b) => a[1] - b[1] || a[0] - b[0]);
  const merged = [];
  for (const rect of sorted) {
    const prev = merged.length ? merged[merged.length - 1] : null;
    if (prev && sameHighlightLine(prev, rect) && rect[0] <= prev[2] + 0.012) {
      prev[0] = Math.min(prev[0], rect[0]);
      prev[1] = Math.min(prev[1], rect[1]);
      prev[2] = Math.max(prev[2], rect[2]);
      prev[3] = Math.max(prev[3], rect[3]);
    } else {
      merged.push(rect.slice());
    }
  }
  return merged;
}

export function createReceiverRuntime({ slots, canvas, overlay, setStatus }) {
  // Back-compat: single canvas/overlay from older harnesses.
  const pageSlots =
    slots ||
    (canvas
      ? [{ root: canvas.parentElement, canvas, overlay }]
      : []);

  let catalogue = null;
  let metadataCache = new Map();
  let sessionId = null;
  let lastSeq = -1;
  let currentBookId = null;
  let currentDisplayKey = null;
  let pdfDoc = null;
  let renderTasks = [];
  let pdfjsLib = null;
  const pageCache = new Map();
  const pageRenders = new Map();
  let prefetchGeneration = 0;

  function loadScript(src) {
    return new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = src;
      script.onload = resolve;
      script.onerror = () => reject(new Error(`Failed to load ${src}`));
      document.head.appendChild(script);
    });
  }

  function workerReady() {
    return !!(window.pdfjsWorker && window.pdfjsWorker.WorkerMessageHandler);
  }

  function recentScriptErrors() {
    const errors = window.__castScriptErrors;
    if (!Array.isArray(errors) || !errors.length) return '';
    return errors.slice(-3).join(' | ');
  }

  function workerFailureMessage() {
    const errors = recentScriptErrors();
    return errors
      ? `PDF.js worker failed to initialize: ${errors}`
      : 'PDF.js worker failed to initialize';
  }

  async function loadWorker(workerSrc) {
    try {
      await loadScript(workerSrc);
    } catch (err) {
      window.__castScriptErrors = window.__castScriptErrors || [];
      window.__castScriptErrors.push(String(err && err.message ? err.message : err));
    }
    if (workerReady()) return;
    // The first tag may have run before polyfills, or thrown during startup.
    // Inserting the script again re-executes it with the polyfills in place.
    const retrySrc = workerSrc + (workerSrc.includes('?') ? '&' : '?') + 'retry=1';
    try {
      await loadScript(retrySrc);
    } catch (err) {
      window.__castScriptErrors = window.__castScriptErrors || [];
      window.__castScriptErrors.push(String(err && err.message ? err.message : err));
    }
  }

  async function ensurePdfJs() {
    if (pdfjsLib && workerReady()) return pdfjsLib;
    if (typeof window === 'undefined') {
      throw new Error('PDF.js requires a browser');
    }
    // Cast receivers still ship an old Chromium. The worker calls
    // Array.prototype.at during startup, so polyfills must run first.
    const base = new URL('.', window.location.href);
    const polyfillSrc = new URL('cast-polyfills.js?v=20261217c', base).href;
    const pdfSrc = new URL('vendor/pdfjs/pdf.js?v=20261217c', base).href;
    const workerSrc = new URL('vendor/pdfjs/pdf.worker.js?v=20261217c', base).href;
    if (!window.__castPolyfills || typeof Array.prototype.at !== 'function') {
      window.__castPolyfills = false;
      await loadScript(polyfillSrc);
    }
    if (!window.pdfjsLib) {
      await loadScript(pdfSrc);
    }
    pdfjsLib = window.pdfjsLib;
    if (!pdfjsLib) {
      throw new Error('PDF.js failed to initialize');
    }
    if (!workerReady()) {
      await loadWorker(workerSrc);
    }
    if (!workerReady()) {
      throw new Error(workerFailureMessage());
    }
    pdfjsLib.GlobalWorkerOptions.workerSrc = workerSrc;
    return pdfjsLib;
  }

  return {
    setCatalogue(cat) {
      catalogue = cat;
    },
    approvedBookIds() {
      const set = new Set();
      if (!catalogue) return set;
      for (const book of catalogue.books || []) {
        if (
          book.assetStatus === 'ready' &&
          (book.rightsStatus === 'approved-fixture' ||
            book.rightsStatus === 'approved')
        ) {
          set.add(book.id);
        }
      }
      return set;
    },
    clearSession() {
      sessionId = null;
      lastSeq = -1;
      currentBookId = null;
      currentDisplayKey = null;
      prefetchGeneration += 1;
      pageCache.clear();
      pageRenders.clear();
      for (const slot of pageSlots) {
        if (slot.overlay) slot.overlay.innerHTML = '';
      }
      if (setStatus) setStatus('Session cleared');
    },
    async apply(data) {
      return applyState(this, data);
    },
    get _state() {
      return {
        catalogue,
        metadataCache,
        sessionId,
        lastSeq,
        currentBookId,
        currentDisplayKey,
        pdfDoc,
        renderTasks,
        pageSlots,
        pageCache,
        pageRenders,
        setStatus,
        ensurePdfJs,
        bumpPrefetch() {
          prefetchGeneration += 1;
          return prefetchGeneration;
        },
        getPrefetchGeneration() {
          return prefetchGeneration;
        },
        setSession(id, seq) {
          sessionId = id;
          lastSeq = seq;
        },
        setBook(id, doc) {
          if (pdfDoc && pdfDoc !== doc && typeof pdfDoc.destroy === 'function') {
            try {
              pdfDoc.destroy();
            } catch (_) {
              /* ignore */
            }
          }
          currentBookId = id;
          pdfDoc = doc;
          currentDisplayKey = null;
          prefetchGeneration += 1;
          pageCache.clear();
          pageRenders.clear();
        },
        setDisplayKey(key) {
          currentDisplayKey = key;
        },
        setRenderTasks(tasks) {
          renderTasks = tasks;
        },
        getRenderTasks() {
          return renderTasks;
        },
        getPdfDoc() {
          return pdfDoc;
        },
        getCurrentBookId() {
          return currentBookId;
        },
        getCurrentDisplayKey() {
          return currentDisplayKey;
        },
        getLastSeq() {
          return lastSeq;
        },
        getSessionId() {
          return sessionId;
        },
        getCatalogue() {
          return catalogue;
        },
        getMetadataCache() {
          return metadataCache;
        },
        getPageSlots() {
          return pageSlots;
        },
      };
    },
  };
}

function pageCacheKey(bookId, pageIndex, maxW, maxH) {
  return `${bookId}:${pageIndex}:${Math.round(maxW)}x${Math.round(maxH)}`;
}

function measureSlots(slots, displayPages) {
  const stage = slots[0]?.root?.closest('#stage') || slots[0]?.root?.parentElement;
  const stageRect = stage ? stage.getBoundingClientRect() : { width: 1280, height: 720 };
  const style = stage && typeof getComputedStyle === 'function' ? getComputedStyle(stage) : null;
  const padX = style
    ? (parseFloat(style.paddingLeft) || 0) + (parseFloat(style.paddingRight) || 0)
    : 0;
  const padY = style
    ? (parseFloat(style.paddingTop) || 0) + (parseFloat(style.paddingBottom) || 0)
    : 0;
  const stageW = Math.max(1, (stageRect.width || 1280) - padX);
  const stageH = Math.max(1, (stageRect.height || 720) - padY);
  const gap = displayPages.length > 1 ? 12 : 0;
  return {
    slotMaxW: (stageW - gap) / displayPages.length,
    slotMaxH: stageH,
  };
}

async function renderPageCanvas(pdfDoc, pageIndex, maxW, maxH) {
  const page = await pdfDoc.getPage(pageIndex + 1);
  const base = page.getViewport({ scale: 1 });
  const scale = Math.min(maxW / base.width, maxH / base.height);
  const viewport = page.getViewport({ scale });
  const canvas = document.createElement('canvas');
  canvas.width = viewport.width;
  canvas.height = viewport.height;
  const canvasContext = canvas.getContext('2d', { alpha: false });
  canvasContext.fillStyle = '#ffffff';
  canvasContext.fillRect(0, 0, canvas.width, canvas.height);
  const task = page.render({ canvasContext, viewport });
  await task.promise;
  return { canvas, viewport, task };
}

function paintCachedPage(slot, entry) {
  const canvas = slot.canvas;
  canvas.width = entry.canvas.width;
  canvas.height = entry.canvas.height;
  // Keep the rendered aspect ratio. A fixed width and height plus max-width
  // was squashing landscape pages into a square and clipping teaching notes.
  canvas.style.width = `${entry.viewport.width}px`;
  canvas.style.height = 'auto';
  canvas.style.aspectRatio = `${entry.viewport.width} / ${entry.viewport.height}`;
  canvas.style.maxWidth = '100%';
  canvas.style.maxHeight = '100%';
  if (slot.overlay) {
    slot.overlay.style.width = '';
    slot.overlay.style.height = '';
  }
  const ctx = canvas.getContext('2d', { alpha: false });
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(entry.canvas, 0, 0);
}

async function ensureCachedPage(s, pageIndex, maxW, maxH) {
  const key = pageCacheKey(s.getCurrentBookId(), pageIndex, maxW, maxH);
  const cached = s.pageCache.get(key);
  if (cached) return cached;
  const pending = s.pageRenders.get(key);
  if (pending) return pending;

  const render = renderPageCanvas(s.getPdfDoc(), pageIndex, maxW, maxH).then(
    (entry) => {
      s.pageCache.set(key, entry);
      s.pageRenders.delete(key);
      return entry;
    },
    (err) => {
      s.pageRenders.delete(key);
      throw err;
    },
  );
  s.pageRenders.set(key, render);
  return render;
}

function rememberNearbyPages(s, metadata, displayPages) {
  const keep = new Set(displayPages);
  for (const spread of neighborSpreadsForBook(metadata, displayPages)) {
    for (const pageIndex of spread) keep.add(pageIndex);
  }
  for (const key of [...s.pageCache.keys()]) {
    const pageIndex = Number(String(key).split(':')[1]);
    if (!keep.has(pageIndex)) s.pageCache.delete(key);
  }
}

async function prefetchNeighborSpreads(s, metadata, displayPages) {
  const generation = s.getPrefetchGeneration();
  for (const spread of neighborSpreadsForBook(metadata, displayPages)) {
    if (generation !== s.getPrefetchGeneration()) return;
    const { slotMaxW, slotMaxH } = measureSlots(s.getPageSlots(), spread);
    for (const pageIndex of spread) {
      if (generation !== s.getPrefetchGeneration()) return;
      try {
        await ensureCachedPage(s, pageIndex, slotMaxW, slotMaxH);
      } catch (_) {
        /* A later page turn can render this page again. */
      }
    }
  }
  if (generation === s.getPrefetchGeneration()) {
    rememberNearbyPages(s, metadata, displayPages);
  }
}

async function ensureBookLoaded(s, data, book) {
  let metadata = s.getMetadataCache().get(data.bookId);
  if (!metadata) {
    metadata = await fetch(`./${book.metadataPath}`).then((r) => r.json());
    s.getMetadataCache().set(data.bookId, metadata);
  }
  if (s.getCurrentBookId() !== data.bookId) {
    const pdfjs = await s.ensurePdfJs();
    const doc = await pdfjs.getDocument({
      url: `./${book.pdfPath}`,
      disableRange: true,
      disableStream: true,
      disableAutoFetch: true,
      isEvalSupported: false,
      // Cast can expose OffscreenCanvas and still fail to turn PDF images into
      // bitmaps, which leaves picture pages blank. Raw image data still paints.
      isOffscreenCanvasSupported: false,
      // Teaching-notes text is set in Tipu. Cast Chromium can fail those
      // FontFace loads, so PDF.js draws the embedded glyph outlines instead.
      disableFontFace: true,
    }).promise;
    s.setBook(data.bookId, doc);
  }
  return metadata;
}

export async function applyState(runtime, data) {
  const s = runtime._state;
  if (s.getSessionId() && data.sessionId === s.getSessionId()) {
    if (data.seq <= s.getLastSeq()) {
      if (s.setStatus) s.setStatus(`Ignored stale seq ${data.seq}`);
      return;
    }
  } else {
    s.setSession(data.sessionId, -1);
  }
  s.setSession(data.sessionId, data.seq);

  if (data.type === 'idle' || data.mode === 'library') {
    showLibraryPrompt(s);
    return;
  }

  const book = (s.getCatalogue().books || []).find((b) => b.id === data.bookId);
  if (!book) throw new Error('book missing from catalogue');

  const metadata = await ensureBookLoaded(s, data, book);
  const displayPages = metadata
    ? displayPagesForBook(metadata, data.pageIndex)
    : normalizeDisplayPages(data);
  const displayKey = displayPages.join(',');

  if (data.type === 'prefetch') {
    const { slotMaxW, slotMaxH } = measureSlots(s.getPageSlots(), displayPages);
    for (const pageIndex of displayPages) {
      await ensureCachedPage(s, pageIndex, slotMaxW, slotMaxH);
    }
    prefetchNeighborSpreads(s, metadata, displayPages);
    if (s.setStatus) {
      s.setStatus(`prefetched book=${data.bookId} pages=${displayKey}`);
    }
    return;
  }

  const pageChanged =
    s.getCurrentBookId() !== data.bookId ||
    s.getCurrentDisplayKey() !== displayKey;

  const slots = s.getPageSlots();
  if (pageChanged) {
    const prevTasks = s.getRenderTasks();
    for (const task of prevTasks) {
      try {
        task.cancel();
      } catch (_) {
        /* ignore */
      }
    }

    const { slotMaxW, slotMaxH } = measureSlots(slots, displayPages);

    const tasks = [];
    for (let i = 0; i < slots.length; i++) {
      const slot = slots[i];
      if (i >= displayPages.length) {
        slot.root.hidden = true;
        if (slot.overlay) slot.overlay.innerHTML = '';
        continue;
      }
      slot.root.hidden = false;
      tasks.push(
        ensureCachedPage(s, displayPages[i], slotMaxW, slotMaxH).then((entry) => {
          paintCachedPage(slot, entry);
          return entry.task;
        }),
      );
    }
    s.setRenderTasks(await Promise.all(tasks));
    s.setDisplayKey(displayKey);
    prefetchNeighborSpreads(s, metadata, displayPages);
  }

  if (typeof document !== 'undefined') {
    const prompt = document.getElementById('library-prompt');
    if (prompt) prompt.hidden = true;
    const spread = document.getElementById('spread');
    if (spread) {
      spread.hidden = false;
      spread.classList.toggle('single-page', displayPages.length === 1);
    }
  }

  for (const slot of slots) {
    if (slot.overlay) slot.overlay.innerHTML = '';
  }

  if (data.selection && metadata) {
    const focusIndex = Math.trunc(data.pageIndex);
    const focusSlotPos = displayPages.indexOf(focusIndex);
    const pageMeta = metadata.pages[focusIndex];
    const slot = focusSlotPos >= 0 ? slots[focusSlotPos] : null;
    if (pageMeta && slot?.overlay) {
      const word = pageMeta.words[data.selection.wordIndex];
      if (word) {
        const { start, end } = data.selection;
        const rects = [];
        for (let i = start; i < end; i++) {
          const g = word.graphemes[i];
          if (!g) continue;
          for (const r of g.rects) rects.push(r);
        }
        for (const r of mergeHighlightRects(rects)) {
          const div = document.createElement('div');
          div.className = 'hl';
          div.style.left = `${r[0] * 100}%`;
          div.style.top = `${r[1] * 100}%`;
          div.style.width = `${(r[2] - r[0]) * 100}%`;
          div.style.height = `${(r[3] - r[1]) * 100}%`;
          slot.overlay.appendChild(div);
        }
      }
    }
  }

  if (s.setStatus) {
    s.setStatus(
      `book=${data.bookId} pages=${displayKey} focus=${data.pageIndex} seq=${data.seq}`,
    );
  }
}

function showLibraryPrompt(s) {
  const slots = s.getPageSlots();
  for (const slot of slots) {
    if (slot.overlay) slot.overlay.innerHTML = '';
    if (slot.canvas) {
      const ctx = slot.canvas.getContext('2d');
      slot.canvas.width = 2;
      slot.canvas.height = 2;
      ctx && ctx.clearRect(0, 0, 2, 2);
    }
    if (slot.root && slot.root.dataset && slot.root.dataset.slot === '1') {
      slot.root.hidden = true;
    } else if (slot.root) {
      slot.root.hidden = false;
    }
  }
  if (typeof document !== 'undefined') {
    let prompt = document.getElementById('library-prompt');
    if (!prompt) {
      prompt = document.createElement('div');
      prompt.id = 'library-prompt';
      const stage = document.getElementById('stage') || document.body;
      stage.appendChild(prompt);
    }
    prompt.hidden = false;
    prompt.innerHTML =
      '<h1>Select a book</h1><p>Choose a Ready to Read Phonics Plus book in the Read Together app on your phone.</p>';
    const spread = document.getElementById('spread');
    if (spread) {
      spread.hidden = true;
      spread.classList.remove('single-page');
    }
  }
  if (s.setStatus) s.setStatus('Waiting for a book selection');
}
