// Types for the validators in packages/contracts/src/index.mjs (plain JavaScript).
declare module "@bitbot/contracts" {
  export const PROTOCOL_VERSION: 0;
  export function validateMessage(message: unknown): string[];
  export function diagramProblems(diagram: {
    nodes: { id: string }[];
    edges: { from: string; to: string }[];
  }): string[];
}
