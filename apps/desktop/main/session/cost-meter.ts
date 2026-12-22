/**
 * Running cost estimate and per-session spend limit (#45).
 *
 * The worker reports new provider tokens; this meter keeps integer token
 * totals and prices them on demand, so rounding for display can never lose
 * spend. Electron main owns the estimate limit: when recorded usage reaches
 * it, onLimit fires once and main ends the session through normal shutdown.
 * Delayed or missing reports and approximate rates mean it is not a billing cap.
 */

import type { Pricing } from "../../shared/pricing";
import type { CostStatus } from "../../shared/ipc";

export interface CostMeterOptions {
  pricing: Pricing;
  /** Estimate limit in US dollars, or null for none. */
  limitUsd: number | null;
  onChange?: (status: CostStatus) => void;
  /** Called once per session when the estimate first reaches the limit. */
  onLimit?: (status: CostStatus) => void;
}

const isCount = (n: unknown): n is number => Number.isSafeInteger(n) && (n as number) >= 0;

export class CostMeter {
  private input = 0;
  private output = 0;
  private reported = false;
  private reportedSinceCompletion = false;
  private completedWithoutUsage = false;
  private limitFired = false;
  private limitUsd: number | null;

  constructor(private readonly options: CostMeterOptions) {
    this.limitUsd = options.limitUsd;
  }

  get status(): CostStatus {
    const { pricing } = this.options;
    const { limitUsd } = this;
    const usd = this.costUsd();
    const tracking = this.completedWithoutUsage
      ? "unavailable"
      : this.reported
        ? "tracking"
        : "waiting";
    return {
      inputTokens: this.input,
      outputTokens: this.output,
      estimatedUsd: tracking === "unavailable" ? null : usd,
      tracking,
      limitUsd,
      limitReached: limitUsd !== null && usd >= limitUsd,
      ratesCheckedOn: pricing.checkedOn,
    };
  }

  /** Add new tokens from one usage message. Anything that is not a count is ignored. */
  addUsage(inputTokens: number, outputTokens: number): void {
    if (!isCount(inputTokens) || !isCount(outputTokens)) return;
    this.input += inputTokens;
    this.output += outputTokens;
    this.reported = true;
    this.reportedSinceCompletion = true;
    this.notify();
  }

  /**
   * Usage messages are session-level, so look for a new report between
   * completions. If a report is missing, later usage cannot prove the session
   * total is complete; keep the warning until reset while still counting tokens.
   */
  taskCompleted(): void {
    const missing = !this.reportedSinceCompletion;
    this.reportedSinceCompletion = false;
    if (!missing || this.completedWithoutUsage) return;
    this.completedWithoutUsage = true;
    this.notify();
  }

  /** A new session starts at zero and the limit is armed again. */
  reset(limitUsd: number | null = this.limitUsd): void {
    this.limitUsd = limitUsd;
    this.input = 0;
    this.output = 0;
    this.reported = false;
    this.reportedSinceCompletion = false;
    this.completedWithoutUsage = false;
    this.limitFired = false;
    this.options.onChange?.(this.status);
  }

  private costUsd(): number {
    const { inputUsdPerMillion, outputUsdPerMillion } = this.options.pricing;
    return (this.input * inputUsdPerMillion + this.output * outputUsdPerMillion) / 1_000_000;
  }

  private notify(): void {
    const status = this.status;
    this.options.onChange?.(status);
    if (status.limitReached && !this.limitFired) {
      this.limitFired = true;
      this.options.onLimit?.(status);
    }
  }
}

/** No provider limit in fake mode. In Live mode, only an unset value disables it. */
export function parseSpendLimit(value: string | undefined, geminiLive = true): number | null {
  if (!geminiLive || value === undefined) return null;
  const trimmed = value.trim();
  const n = Number(trimmed);
  if (/^\+?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(trimmed) && Number.isFinite(n) && n > 0) {
    return n;
  }
  throw new RangeError(
    "BITBOT_SESSION_LIMIT_USD must be a positive, finite dollar amount or unset.",
  );
}

export { formatUsd } from "../../shared/pricing";
