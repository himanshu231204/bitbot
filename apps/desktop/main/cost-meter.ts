/**
 * Running cost estimate and per-session spend limit (#45).
 *
 * The worker reports new provider tokens; this meter keeps integer token
 * totals and prices them on demand, so rounding for display can never lose
 * spend. Electron main owns the limit: when the estimate reaches it, onLimit
 * fires once and main ends the session through the normal shutdown path.
 */

import type { Pricing } from "../shared/pricing";
import type { CostStatus } from "../shared/ipc";

export interface CostMeterOptions {
  pricing: Pricing;
  /** Spend limit in US dollars, or null for none. */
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
  private completedWithoutUsage = false;
  private limitFired = false;

  constructor(private readonly options: CostMeterOptions) {}

  get status(): CostStatus {
    const { pricing, limitUsd } = this.options;
    const usd = this.costUsd();
    const tracking = this.reported
      ? "tracking"
      : this.completedWithoutUsage
        ? "unavailable"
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
    this.notify();
  }

  /** A task finished. If the provider never sent token counts, say the cost is unavailable. */
  taskCompleted(): void {
    if (this.reported || this.completedWithoutUsage) return;
    this.completedWithoutUsage = true;
    this.notify();
  }

  /** A new session starts at zero and the limit is armed again. */
  reset(): void {
    this.input = 0;
    this.output = 0;
    this.reported = false;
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

/** A limit from settings or the environment: a positive, finite dollar amount, else none. */
export function parseSpendLimit(value: string | undefined): number | null {
  if (value === undefined) return null;
  const n = Number(value.trim());
  return Number.isFinite(n) && n > 0 ? n : null;
}

export { formatUsd } from "../shared/pricing";
