import { DispatchGate } from "../../dist/main/actions/dispatch-gate.js";

/** A gate whose task is always active, for tests about something else. */
export const openGate = (options = {}) => new DispatchGate({ isActive: () => true, ...options });
