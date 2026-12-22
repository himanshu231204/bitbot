/**
 * Connects connector changes to the dispatch gate and the review in the bar
 * (#36, #39, #49, #50). Nothing is drafted, sent or posted unless the gate
 * lets the task act, the user approves exactly this, and the gate agrees again.
 */
import {
  type DispatchGate,
  type GateRequest,
  type RiskClass,
  refusal,
  refusalFor,
} from "../actions/dispatch-gate";
import { type RequestReview, reviewReason } from "../actions/review";
import type { Review, ReviewRequest } from "./connector-service";

/** Shorter than a connector call may take, so the answer still counts. */
export const CONNECTOR_REVIEW_MS = 180_000;

const RISK: Record<ReviewRequest["action"], RiskClass> = {
  // A draft stays in the account until the user sends it, but it is still written there.
  draft: "unknown",
  send: "send",
  schedule: "publish",
  publish: "publish",
  provider_confirmation: "send",
};

/** The service puts it in a sentence of its own. */
const said = (detail: string) => detail.replace(/\.$/, "");

export function connectorReview(options: {
  gate: Pick<DispatchGate, "check" | "record">;
  request: RequestReview;
  /** The connected account and display name, read now. */
  account: (connector: string) => { title: string; account: string | null };
}): Review {
  const { gate } = options;
  return async (request, signal, { taskId, callId }) => {
    if (!taskId) return false;
    const { title, account } = options.account(request.connector);
    if (!account) return false;
    const risk = RISK[request.action];
    const ask = (approved: Partial<GateRequest> = {}): GateRequest => ({
      kind: "connector_tool",
      taskId,
      permitted: true,
      account: { expected: account, current: options.account(request.connector).account },
      labels: [request.title],
      targetId: `${request.connector}.${request.tool}`,
      risk,
      ...approved,
    });
    const log = (outcome: "blocked" | "declined" | "cancelled", reason: string) =>
      gate.record({
        taskId,
        kind: "connector_tool",
        operation: request.tool,
        app: title,
        outcome,
        reason,
      });
    const first = gate.check(ask(), signal);
    if (first.decision === "refuse") {
      log("blocked", first.reason);
      return said(refusalFor(first).detail);
    }
    const result = await options.request(
      {
        taskId,
        callId: callId ?? null,
        kind: "connector_tool",
        destination: `${title} (${account})`,
        target: `${request.connector}.${request.tool}`,
        summary: request.title,
        content: request.fields,
        risk: first.risk,
        ...(request.warning ? { warning: request.warning } : {}),
        limitMs: CONNECTOR_REVIEW_MS,
      },
      signal,
    );
    if (result !== "approved") {
      log(result === "declined" ? "declined" : "cancelled", result);
      return said(refusal(reviewReason(result)).detail);
    }
    const last = gate.check(ask({ approvedRisk: first.risk }), signal);
    if (last.decision === "allow") return true;
    log("blocked", last.reason);
    return said(refusalFor(last).detail);
  };
}
