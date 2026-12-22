/**
 * How main starts the Python worker, from environment settings.
 *
 * BITBOT_SESSION       fake, gemini_live or ollama; wins over the choice in the bar
 * BITBOT_FAKE_SCRIPT   script for the fake session (default: the M1 diagram flow fixture)
 * BITBOT_PYTHON        Python executable (default: python on Windows, python3 elsewhere)
 * BITBOT_WORKER_DIR    folder that holds bitbot_worker (default: workers/agent in this checkout)
 *
 * Installed Windows builds take the executable and demo from app resources.
 * Only development builds use the Python and path overrides above.
 */

import path from "node:path";

import type { SessionKind } from "../../shared/ipc";
import { sessionFromEnv, type SessionChoice } from "./session-settings";

export interface WorkerCommand {
  command: string;
  args: string[];
  cwd: string;
}

export function workerCommand(
  repoRoot: string,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  resourcesPath?: string,
  choice?: SessionChoice,
): WorkerCommand {
  const session = choice?.kind ?? sessionFromEnv(env) ?? "fake";
  // The host is never passed: the worker's default is loopback.
  const model = session === "ollama" && choice ? ["--model", choice.model] : [];
  if (platform === "win32" && resourcesPath) {
    const cwd = path.join(resourcesPath, "bitbot-worker");
    const args = ["--session", session, ...model];
    if (session === "fake") args.push("--script", path.join(cwd, "diagram-flow.json"));
    return { command: path.join(cwd, "bitbot-worker.exe"), cwd, args };
  }
  const cwd = env.BITBOT_WORKER_DIR || path.join(repoRoot, "workers", "agent");
  const command = env.BITBOT_PYTHON || (platform === "win32" ? "python" : "python3");
  const args = ["-m", "bitbot_worker", "--session", session, ...model];
  if (session === "fake") {
    args.push(
      "--script",
      env.BITBOT_FAKE_SCRIPT ||
        path.join(repoRoot, "tests", "fixtures", "live", "diagram-flow.json"),
    );
  }
  return { command, args, cwd };
}

function isApiKeyVariable(name: string): boolean {
  // Windows environment variable names are case-insensitive.
  const upper = name.toUpperCase();
  return upper === "GEMINI_API_KEY" || upper === "GOOGLE_API_KEY";
}

/** The actual API-key values in this environment, for secret redaction. */
export function workerApiKeys(env: NodeJS.ProcessEnv): (string | undefined)[] {
  return Object.entries(env)
    .filter(([name]) => isApiKeyVariable(name))
    .map(([, value]) => value);
}

/**
 * Environment for the worker: the parent's, with Python output unbuffered.
 * Only Gemini Live receives API keys; a saved key wins over shell keys.
 */
export function workerEnv(
  env: NodeJS.ProcessEnv = process.env,
  apiKey: string | null = null,
  session: SessionKind = sessionFromEnv(env) ?? "fake",
): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = { ...env, PYTHONUNBUFFERED: "1", PYTHONIOENCODING: "utf-8" };
  const live = session === "gemini_live";
  if (!live || apiKey) {
    for (const name of Object.keys(out)) {
      if (isApiKeyVariable(name)) delete out[name];
    }
  }
  if (live && apiKey) {
    out.GEMINI_API_KEY = apiKey;
    out.GOOGLE_API_KEY = apiKey;
  }
  return out;
}
