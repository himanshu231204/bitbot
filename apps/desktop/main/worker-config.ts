/**
 * How main starts the Python worker, from environment settings.
 *
 * BITBOT_SESSION       fake (default) or gemini_live
 * BITBOT_FAKE_SCRIPT   script for the fake session (default: the M1 diagram flow fixture)
 * BITBOT_PYTHON        Python executable (default: python on Windows, python3 elsewhere)
 * BITBOT_WORKER_DIR    folder that holds bitbot_worker (default: workers/agent in this checkout)
 *
 * The packaged app does not bundle the worker yet, so these defaults point
 * into the repository; packaging the worker is separate work.
 */

import path from "node:path";

export interface WorkerCommand {
  command: string;
  args: string[];
  cwd: string;
}

export function workerCommand(
  repoRoot: string,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): WorkerCommand {
  const session = env.BITBOT_SESSION === "gemini_live" ? "gemini_live" : "fake";
  const cwd = env.BITBOT_WORKER_DIR || path.join(repoRoot, "workers", "agent");
  const command = env.BITBOT_PYTHON || (platform === "win32" ? "python" : "python3");
  const args = ["-m", "bitbot_worker", "--session", session];
  if (session === "fake") {
    args.push(
      "--script",
      env.BITBOT_FAKE_SCRIPT ||
        path.join(repoRoot, "tests", "fixtures", "live", "diagram-flow.json"),
    );
  }
  return { command, args, cwd };
}

/**
 * Environment for the worker: the parent's, with Python output unbuffered.
 * A key saved in the OS store is passed here, and only here; it wins over a
 * key in the developer's shell.
 */
export function workerEnv(
  env: NodeJS.ProcessEnv = process.env,
  apiKey: string | null = null,
): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = { ...env, PYTHONUNBUFFERED: "1", PYTHONIOENCODING: "utf-8" };
  if (apiKey) {
    out.GEMINI_API_KEY = apiKey;
    out.GOOGLE_API_KEY = apiKey;
  }
  return out;
}
