/**
 * Read Together CAF custom receiver.
 * Namespace: urn:x-cast:com.readtogether.phonics.v1
 *
 * Never accepts arbitrary fetch URLs from the sender. Only catalogue-approved
 * same-origin fixture/authorized assets are loaded.
 */

import { validateStateMessage, applyState, createReceiverRuntime } from './protocol.js';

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

    context.addCustomMessageListener(NAMESPACE, (event) => {
      handleMessage(event.data, (reply) => {
        context.sendCustomMessage(NAMESPACE, event.senderId, reply);
      });
    });

    context.addEventListener(
      cast.framework.system.EventType.SENDER_DISCONNECTED,
      () => runtime.clearSession(),
    );

    context.start(options);
    statusEl.textContent = 'CAF receiver ready';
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

function handleMessage(data, reply) {
  const result = validateStateMessage(data, runtime.approvedBookIds());
  if (!result.ok) {
    reply({
      v: 1,
      type: 'error',
      code: result.code,
      seq: data && data.seq,
      message: result.message,
    });
    return;
  }
  applyState(runtime, data)
    .then(() => {
      reply({ v: 1, type: 'ack', sessionId: data.sessionId, seq: data.seq });
    })
    .catch((err) => {
      reply({
        v: 1,
        type: 'error',
        code: 'RENDER_FAILED',
        seq: data.seq,
        message: String(err && err.message ? err.message : err),
      });
    });
}

boot().catch((err) => {
  statusEl.textContent = `Boot failed: ${err}`;
});
