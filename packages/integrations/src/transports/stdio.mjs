import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { HostError } from "../errors.mjs";
import { Pending } from "./pending.mjs";

const GRACE_MS = 1000;

/** MCP over a reviewed local command: newline-delimited JSON-RPC on stdio. */
export class StdioTransport {
  constructor(manifest, { secret } = {}) {
    const [cmd, ...args] = manifest.command;
    // Do not hand the app's own environment (API keys and the like) to a third-party server.
    const env = {};
    for (const k of [
      "PATH",
      "Path",
      "SystemRoot",
      "HOME",
      "USERPROFILE",
      "TEMP",
      "TMP",
      "TMPDIR",
      "LANG",
    ])
      if (process.env[k] !== undefined) env[k] = process.env[k];
    if (secret) env.BITBOT_CONNECTOR_TOKEN = secret;
    this.child = spawn(cmd, args, { stdio: ["pipe", "pipe", "ignore"], env, shell: false });
    this.pending = new Pending();
    this.closed = false;
    this.child.on("error", (e) =>
      this.#fail(new HostError("transport_error", `cannot start connector: ${e.message}`)),
    );
    this.child.on("exit", () =>
      this.#fail(new HostError("transport_error", "connector process exited")),
    );
    this.child.stdin.on("error", () => {});
    createInterface({ input: this.child.stdout }).on("line", (line) => {
      try {
        this.pending.settle(JSON.parse(line));
      } catch {
        // Ignore non-JSON output; it cannot be matched to a request.
      }
    });
  }

  #fail(error) {
    this.pending.rejectAll(error);
  }

  request(method, params, opts) {
    return this.pending.send(
      (msg) => {
        if (this.closed || !this.child.stdin.writable)
          throw new HostError("transport_error", "connector is not running");
        this.child.stdin.write(JSON.stringify(msg) + "\n");
      },
      method,
      params,
      opts,
    );
  }

  notify(method, params) {
    if (!this.closed && this.child.stdin.writable)
      this.child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method, params }) + "\n");
  }

  async close() {
    if (this.closed) return;
    this.closed = true;
    this.pending.rejectAll(new HostError("cancelled", "connector shut down"));
    const exited = new Promise((r) =>
      this.child.exitCode !== null || this.child.signalCode ? r() : this.child.once("exit", r),
    );
    this.child.stdin.end();
    this.child.kill("SIGTERM");
    const timer = setTimeout(() => this.child.kill("SIGKILL"), GRACE_MS);
    await exited;
    clearTimeout(timer);
  }
}
