// Types for packages/integrations/src/index.mjs (plain JavaScript).
declare module "@bitbot/integrations" {
  export type Permission = "read" | "draft" | "write" | "publish";
  export interface ToolDefinition {
    permission: Permission;
    description: string;
    inputSchema: Record<string, unknown>;
  }
  export interface ReviewText {
    action: "draft" | "send" | "schedule" | "publish";
    title: string;
    fields: { label: string; value: string }[];
  }
  export interface ConnectorDefinition {
    title: string;
    protocol: string;
    manifest: { name: string; tools: string[]; [key: string]: unknown };
    toolPermissions: Record<string, Permission>;
    tools: Record<string, ToolDefinition>;
    describe(call: {
      tool: string;
      args: Record<string, unknown>;
      account: string;
      read(tool: string, args: Record<string, unknown>): Promise<unknown>;
    }): Promise<ReviewText>;
    beforeDispatch(call: { tool: string; args: Record<string, unknown>; now: number }): void;
  }
  export const GMAIL: ConnectorDefinition & {
    oauth: {
      authorizeUrl: string;
      tokenUrl: string;
      revokeUrl: string;
      accountUrl: string;
      scopes: string[];
    };
    toolsFor(scopes: string[]): string[];
  };
  export const BUFFER: ConnectorDefinition & { accountOf(reply: unknown): string | undefined };

  /** The text without anything a reader could not see. For showing, never for sending. */
  export function visibleText(value: string): string;

  export class HostError extends Error {
    constructor(code: string, message?: string);
    code: string;
    retryAfterMs?: number;
  }
  export interface ToolCallRequest {
    connector: string;
    tool: string;
    permission: Permission;
    args: Record<string, unknown>;
  }
  export interface ToolResult {
    content?: { type: string; text?: string }[];
    structuredContent?: unknown;
    isError?: boolean;
  }
  export class ConnectorHost {
    constructor(deps: {
      credentials: { get(name: string): string | undefined };
      authorize(request: ToolCallRequest, signal: AbortSignal): Promise<boolean>;
      elicit(
        request: ToolCallRequest & { message: string; title: string },
        signal: AbortSignal,
      ): Promise<boolean>;
      timeoutMs?: number;
      maxRetryWaitMs?: number;
      maxResponseBytes?: number;
    });
    register(
      manifest: ConnectorDefinition["manifest"],
      toolPermissions: Record<string, Permission>,
      options: { tools: Record<string, ToolDefinition>; protocol: string },
    ): void;
    connect(name: string, options?: { signal?: AbortSignal }): Promise<void>;
    disconnect(name: string): Promise<void>;
    listTools(): { name: string; connector: string }[];
    callTool(
      name: string,
      args: unknown,
      options: { signal: AbortSignal },
    ): Promise<ToolResult | undefined>;
    callToolSafely(
      name: string,
      args: unknown,
      options: { signal: AbortSignal; maxAttempts?: number },
    ): Promise<ToolResult | undefined>;
    shutdown(): Promise<void>;
  }

  export const GIT_STATUS_TOOL: ToolDefinition & { name: string };
  export interface GitStatus {
    branch: string | null;
    upstream: string | null;
    ahead: number | null;
    behind: number | null;
    entries: { state: string; path: string }[];
    truncated: boolean;
  }
  export function gitStatus(options: {
    root: string;
    path?: string;
    signal: AbortSignal;
  }): Promise<GitStatus>;
}
