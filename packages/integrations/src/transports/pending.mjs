import { HostError } from "../errors.mjs";

/** Tracks in-flight JSON-RPC requests with abort and timeout support. */
export class Pending {
  #next = 1;
  #map = new Map();

  /** Registers a request, calls write(message), and resolves with the result. */
  send(write, method, params, { signal, timeoutMs, onCancel } = {}) {
    if (signal?.aborted) return Promise.reject(new HostError("cancelled", "call was cancelled"));
    const id = this.#next++;
    return new Promise((resolve, reject) => {
      let timer;
      const done = (fn, v) => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
        this.#map.delete(id);
        fn(v);
      };
      const onAbort = () => {
        onCancel?.(id);
        done(reject, new HostError("cancelled", "call was cancelled"));
      };
      signal?.addEventListener("abort", onAbort, { once: true });
      if (timeoutMs) {
        timer = setTimeout(() => {
          onCancel?.(id);
          done(reject, new HostError("timeout", `no answer within ${timeoutMs} ms`));
        }, timeoutMs);
      }
      this.#map.set(id, {
        resolve: (v) => done(resolve, v),
        reject: (e) => done(reject, e),
      });
      try {
        write({ jsonrpc: "2.0", id, method, params });
      } catch (e) {
        done(reject, e);
      }
    });
  }

  /** Settles the request a response message answers. */
  settle(msg) {
    const entry = this.#map.get(msg.id);
    if (!entry) return;
    if (msg.error)
      entry.reject(
        new HostError("transport_error", msg.error.message ?? "server error", {
          rpcCode: msg.error.code,
        }),
      );
    else entry.resolve(msg.result);
  }

  rejectAll(error) {
    for (const entry of [...this.#map.values()]) entry.reject(error);
  }
}
