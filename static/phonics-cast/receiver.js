/**
 * Read Together CAF custom receiver.
 * Namespace: urn:x-cast:com.readtogether.phonics.v1
 *
 * Never accepts arbitrary fetch URLs from the sender. Only catalogue-approved
 * same-origin fixture/authorized assets are loaded.
 */

import { validateStateMessage, applyState, createReceiverRuntime } from './protocol.js?v=20261217c';

const NAMESPACE = 'urn:x-cast:com.readtogether.phonics.v1';
const statusEl = document.getElementById('status');
const slots = [...document.querySelectorAll('.page-slot')].map((slot) => ({
  root: slot,
  canvas: slot.querySelector('.pdf-canvas'),
  overlay: slot.querySelector('.overlay'),
}));

const runtime = createReceiverRuntime({
  slots,
  setStatus: (t) => {
    statusEl.textContent = t;
  },
});

async function boot() {
  const catalogue = await fetch('./catalogue.json').then((r) => r.json());
  runtime.setCatalogue(catalogue);

  // CAF is available on Cast devices. For browser harness, fall back to postMessage.
  if (window.cast && cast.framework) {
    const context = cast.framework.CastReceiverContext.getInstance();
    const options = new cast.framework.CastReceiverOptions();
    options.customNamespaces = Object.assign({}, options.customNamespaces, {
      [NAMESPACE]: cast.framework.system.MessageType.JSON,
    });
    // This receiver never plays media. Without this, CAF closes the session
    // after about five minutes even while the phone is sending page updates.
    options.disableIdleTimeout = true;

    context.addCustomMessageListener(NAMESPACE, (event) => {
      handleMessage(parseMessage(event.data), (reply) => {
        context.sendCustomMessage(NAMESPACE, event.senderId, reply);
      });
    });

    context.addEventListener(
      cast.framework.system.EventType.SENDER_DISCONNECTED,
      () => runtime.clearSession(),
    );

    context.start(options);
    statusEl.textContent = 'CAF receiver ready';
    const prompt = document.getElementById('library-prompt');
    const spread = document.getElementById('spread');
    if (prompt) prompt.hidden = false;
    if (spread) spread.hidden = true;
  } else {
    statusEl.textContent = 'Browser harness mode (no CAF)';
    window.addEventListener('message', (event) => {
      if (!event.data || event.data.channel !== NAMESPACE) return;
      handleMessage(event.data.payload, (reply) => {
        event.source?.postMessage(
          { channel: NAMESPACE, payload: reply },
          event.origin,
        );
      });
    });
    window.parent?.postMessage(
      { channel: NAMESPACE, payload: { v: 1, type: 'ready', protocolVersion: 1 } },
      '*',
    );
  }
}

function parseMessage(data) {
  if (typeof data === 'string') {
    try {
      return JSON.parse(data);
    } catch (_) {
      return data;
    }
  }
  return data;
}

let pendingJob = null;
let pumping = false;

function handleMessage(data, reply) {
  const parsed = parseMessage(data);
  const result = validateStateMessage(parsed, runtime.approvedBookIds());
  if (!result.ok) {
    reply({
      v: 1,
      type: 'error',
      code: result.code,
      seq: parsed && parsed.seq,
      message: result.message,
    });
    return;
  }
  if (pendingJob) {
    pendingJob.reply({
      v: 1,
      type: 'ack',
      sessionId: pendingJob.data.sessionId,
      seq: pendingJob.data.seq,
    });
  }
  pendingJob = { data: parsed, reply };
  pump();
}

async function pump() {
  if (pumping) return;
  pumping = true;
  try {
    while (pendingJob) {
      const job = pendingJob;
      pendingJob = null;
      try {
        await applyState(runtime, job.data);
        job.reply({
          v: 1,
          type: 'ack',
          sessionId: job.data.sessionId,
          seq: job.data.seq,
        });
      } catch (err) {
        const message = String(err && err.message ? err.message : err);
        showReceiverError(message);
        job.reply({
          v: 1,
          type: 'error',
          code: 'RENDER_FAILED',
          seq: job.data.seq,
          message,
        });
      }
    }
  } finally {
    pumping = false;
    if (pendingJob) pump();
  }
}

function showReceiverError(message) {
  const prompt = document.getElementById('library-prompt');
  const spread = document.getElementById('spread');
  if (spread) spread.hidden = true;
  if (prompt) {
    prompt.hidden = false;
    prompt.innerHTML =
      '<h1>Could not show this book</h1><p></p>';
    prompt.querySelector('p').textContent = message;
  }
}

boot().catch((err) => {
  showReceiverError(`Boot failed: ${err}`);
});
