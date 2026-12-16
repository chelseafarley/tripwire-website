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
  if (data.type !== 'state') {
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
    const polyfillSrc = new URL('cast-polyfills.js?v=20261216f', base).href;
    const pdfSrc = new URL('vendor/pdfjs/pdf.js?v=20261216f', base).href;
    const workerSrc = new URL('vendor/pdfjs/pdf.worker.js?v=20261216f', base).href;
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
        setStatus,
        ensurePdfJs,
        setSession(id, seq) {
          sessionId = id;
          lastSeq = seq;
        },
        setBook(id, doc) {
          currentBookId = id;
          pdfDoc = doc;
          currentDisplayKey = null;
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

async function renderPageIntoSlot(pdfDoc, pageIndex, slot, maxW, maxH) {
  const page = await pdfDoc.getPage(pageIndex + 1);
  const base = page.getViewport({ scale: 1 });
  const scale = Math.min(maxW / base.width, maxH / base.height);
  const viewport = page.getViewport({ scale });
  const canvas = slot.canvas;
  canvas.width = viewport.width;
  canvas.height = viewport.height;
  canvas.style.width = `${viewport.width}px`;
  canvas.style.height = `${viewport.height}px`;
  if (slot.overlay) {
    slot.overlay.style.width = `${viewport.width}px`;
    slot.overlay.style.height = `${viewport.height}px`;
  }
  const task = page.render({ canvasContext: canvas.getContext('2d'), viewport });
  await task.promise;
  return task;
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

  const displayPages = normalizeDisplayPages(data);
  const displayKey = displayPages.join(',');

  const pageChanged =
    s.getCurrentBookId() !== data.bookId ||
    s.getCurrentDisplayKey() !== displayKey;

  if (s.getCurrentBookId() !== data.bookId) {
    const pdfjs = await s.ensurePdfJs();
    const doc = await pdfjs.getDocument({
      url: `./${book.pdfPath}`,
      disableRange: true,
      disableStream: true,
      disableAutoFetch: true,
      isEvalSupported: false,
    }).promise;
    s.setBook(data.bookId, doc);
  }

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
    const slotMaxW = (stageW - gap) / displayPages.length;
    const slotMaxH = stageH;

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
        renderPageIntoSlot(s.getPdfDoc(), displayPages[i], slot, slotMaxW, slotMaxH),
      );
    }
    s.setRenderTasks(await Promise.all(tasks));
    s.setDisplayKey(displayKey);
  }

  if (typeof document !== 'undefined') {
    const prompt = document.getElementById('library-prompt');
    if (prompt) prompt.hidden = true;
    const spread = document.getElementById('spread');
    if (spread) spread.hidden = false;
  }

  let metadata = s.getMetadataCache().get(data.bookId);
  if (!metadata) {
    metadata = await fetch(`./${book.metadataPath}`).then((r) => r.json());
    s.getMetadataCache().set(data.bookId, metadata);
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
        for (let i = start; i < end; i++) {
          const g = word.graphemes[i];
          if (!g) continue;
          for (const r of g.rects) {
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
    if (spread) spread.hidden = true;
  }
  if (s.setStatus) s.setStatus('Waiting for a book selection');
}
