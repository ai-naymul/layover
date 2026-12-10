// Keep just one request in the worker. Reader requests take the next slot;
// each background forecast yields to the browser before it can start.
export function workerClient(worker, { defer = (fn) => globalThis.requestIdleCallback ? requestIdleCallback(fn) : setTimeout(fn, 50) } = {}) {
  let seq = 0, active = null, scheduled = false, paused = false;
  const readers = [], background = [];
  function pump() {
    if (active) return;
    const next = readers.shift();
    if (next) return send(next);
    if (paused || !background.length || scheduled) return;
    scheduled = true;
    defer(() => {
      scheduled = false;
      if (active) return;
      const next = readers.shift() ?? (paused ? null : background.shift());
      if (next) send(next);
    });
  }
  function send(request) {
    active = request;
    worker.postMessage({ id: request.id, type: request.type, payload: request.payload });
  }
  worker.onmessage = ({ data: { id, ok, result, error } }) => {
    if (active?.id !== id) return;
    const request = active;
    active = null;
    ok ? request.resolve(result) : request.reject(new Error(error));
    pump();
  };
  const rpc = (type, payload, { background: idle = false } = {}) => new Promise((resolve, reject) => {
    (idle ? background : readers).push({ id: ++seq, type, payload, resolve, reject });
    pump();
  });
  rpc.setBackgroundPaused = (value) => { paused = value; pump(); };
  return rpc;
}
