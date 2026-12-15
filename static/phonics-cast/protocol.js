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

export function createReceiverRuntime({ canvas, overlay, setStatus }) {
  let catalogue = null;
  let metadataCache = new Map();
  let sessionId = null;
  let lastSeq = -1;
  let currentBookId = null;
  let currentPageIndex = null;
  let pdfDoc = null;
  let renderTask = null;
  let pdfjsLib = null;

  async function ensurePdfJs() {
    if (pdfjsLib) return pdfjsLib;
    if (typeof window === 'undefined') {
      throw new Error('PDF.js requires a browser');
    }
    pdfjsLib = await import('./vendor/pdfjs/pdf.mjs');
    pdfjsLib.GlobalWorkerOptions.workerSrc = './vendor/pdfjs/pdf.worker.mjs';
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
      currentPageIndex = null;
      if (overlay) overlay.innerHTML = '';
      if (setStatus) setStatus('Session cleared');
    },
    async apply(data) {
      return applyState(this, data);
    },
    // Internal fields accessed by applyState
    get _state() {
      return {
        catalogue,
        metadataCache,
        sessionId,
        lastSeq,
        currentBookId,
        currentPageIndex,
        pdfDoc,
        renderTask,
        canvas,
        overlay,
        setStatus,
        ensurePdfJs,
        setSession(id, seq) {
          sessionId = id;
          lastSeq = seq;
        },
        setBook(id, doc) {
          currentBookId = id;
          pdfDoc = doc;
          currentPageIndex = null;
        },
        setPage(index) {
          currentPageIndex = index;
        },
        setRenderTask(task) {
          renderTask = task;
        },
        getRenderTask() {
          return renderTask;
        },
        getPdfDoc() {
          return pdfDoc;
        },
        getCurrentBookId() {
          return currentBookId;
        },
        getCurrentPageIndex() {
          return currentPageIndex;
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
      };
    },
  };
}

export async function applyState(runtime, data) {
  const s = runtime._state;
  if (s.getSessionId() && data.sessionId === s.getSessionId()) {
    if (data.seq <= s.getLastSeq()) {
      // Stale sequence for current session — ignore without error.
      if (s.setStatus) s.setStatus(`Ignored stale seq ${data.seq}`);
      return;
    }
  } else {
    // New session
    s.setSession(data.sessionId, -1);
  }
  s.setSession(data.sessionId, data.seq);

  const book = (s.getCatalogue().books || []).find((b) => b.id === data.bookId);
  if (!book) throw new Error('book missing from catalogue');

  const pageChanged =
    s.getCurrentBookId() !== data.bookId ||
    s.getCurrentPageIndex() !== data.pageIndex;

  if (s.getCurrentBookId() !== data.bookId) {
    const pdfjs = await s.ensurePdfJs();
    const doc = await pdfjs.getDocument({ url: `./${book.pdfPath}` }).promise;
    s.setBook(data.bookId, doc);
  }

  if (pageChanged) {
    const pdfDoc = s.getPdfDoc();
    const page = await pdfDoc.getPage(data.pageIndex + 1);
    const base = page.getViewport({ scale: 1 });
    const stage = s.canvas.parentElement;
    const maxW = stage ? stage.clientWidth : 1280;
    const maxH = stage ? stage.clientHeight : 720;
    const scale = Math.min(maxW / base.width, maxH / base.height);
    const viewport = page.getViewport({ scale });
    s.canvas.width = viewport.width;
    s.canvas.height = viewport.height;
    s.canvas.style.width = `${viewport.width}px`;
    s.canvas.style.height = `${viewport.height}px`;
    s.overlay.style.width = `${viewport.width}px`;
    s.overlay.style.height = `${viewport.height}px`;
    // Center overlay over canvas
    s.overlay.style.position = 'absolute';
    const prev = s.getRenderTask();
    if (prev) {
      try {
        prev.cancel();
      } catch (_) {
        /* ignore */
      }
    }
    const task = page.render({ canvasContext: s.canvas.getContext('2d'), viewport });
    s.setRenderTask(task);
    await task.promise;
    s.setPage(data.pageIndex);
  }

  // Overlay update (selection-only safe)
  let metadata = s.getMetadataCache().get(data.bookId);
  if (!metadata) {
    metadata = await fetch(`./${book.metadataPath}`).then((r) => r.json());
    s.getMetadataCache().set(data.bookId, metadata);
  }
  const pageMeta = metadata.pages[data.pageIndex];
  s.overlay.innerHTML = '';
  if (data.selection && pageMeta) {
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
          s.overlay.appendChild(div);
        }
      }
    }
  }
  if (s.setStatus) {
    s.setStatus(
      `book=${data.bookId} page=${data.pageIndex} seq=${data.seq}`,
    );
  }
}
