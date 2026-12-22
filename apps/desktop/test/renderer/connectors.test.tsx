import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import React from "react";
import { ConnectorControls } from "@/bar/ConnectorControls";
import type { ConnectorStatus } from "../../shared/ipc";

const row = (over: Partial<ConnectorStatus>): ConnectorStatus => ({
  id: "gmail",
  title: "Gmail",
  state: "off",
  account: null,
  ...over,
});
const ROWS = [
  row({}),
  row({ id: "buffer", title: "Buffer" }),
  row({ id: "git", title: "Git status" }),
];
let api: Record<string, ReturnType<typeof vi.fn>>;
let push: (rows: ConnectorStatus[]) => void;

beforeEach(() => {
  api = {
    connectorStatus: vi.fn().mockResolvedValue(ROWS),
    connectConnector: vi.fn().mockResolvedValue({ ok: true }),
    disconnectConnector: vi.fn().mockResolvedValue({ ok: true }),
    onConnectors: vi.fn((cb) => {
      push = cb;
      return vi.fn();
    }),
  };
  (window as any).bitbot = api;
});
afterEach(() => vi.restoreAllMocks());
const show = async () => {
  render(<ConnectorControls />);
  await act(async () => {});
};
const click = (name: RegExp) =>
  act(async () => void fireEvent.click(screen.getByRole("button", { name })));

test("every connector starts off with a way to connect it", async () => {
  await show();
  for (const name of [/Connect Gmail/, /Connect Buffer/, /Connect Git status/])
    expect(screen.getByRole("button", { name })).toBeInTheDocument();
});

test("the Buffer key goes to main once and is cleared from the page", async () => {
  await show();
  await click(/Connect Buffer/);
  const input = screen.getByLabelText(/Buffer API key/);
  expect(input).toHaveAttribute("type", "password");
  fireEvent.change(input, { target: { value: " test-key " } });
  await click(/^Connect$/);
  expect(api.connectConnector).toHaveBeenCalledWith("buffer", { apiKey: "test-key" });
  expect(screen.queryByLabelText(/Buffer API key/)).toBeNull();
  await click(/Connect Buffer/);
  expect(screen.getByLabelText(/Buffer API key/)).toHaveValue("");
});

test("Gmail asks for the user's own client, and a problem is shown", async () => {
  api.connectConnector.mockResolvedValue({ ok: false, reason: "You did not allow access." });
  await show();
  await click(/Connect Gmail/);
  fireEvent.change(screen.getByLabelText(/client ID/), { target: { value: "id" } });
  fireEvent.change(screen.getByLabelText(/client secret/), { target: { value: "secret" } });
  await click(/^Connect$/);
  expect(api.connectConnector).toHaveBeenCalledWith("gmail", {
    clientId: "id",
    clientSecret: "secret",
  });
  expect(screen.getByRole("alert")).toHaveTextContent("You did not allow access.");
});

test("Git status connects without a form; main asks for the folder", async () => {
  await show();
  await click(/Connect Git status/);
  expect(api.connectConnector).toHaveBeenCalledWith("git", undefined);
});

test("a connected row names the account and can be disconnected; an expired one says so", async () => {
  await show();
  act(() =>
    push([
      row({ state: "on", account: "me@example.com" }),
      row({ id: "buffer", title: "Buffer", state: "expired" }),
      row({ id: "git", title: "Git status", state: "connecting" }),
    ]),
  );
  expect(screen.getByText(/me@example.com/)).toBeInTheDocument();
  expect(screen.getByText(/connect it again/i)).toBeInTheDocument();
  await click(/Disconnect Gmail/);
  expect(api.disconnectConnector).toHaveBeenCalledWith("gmail");
  // A sign-in that is waiting for the browser can be cancelled.
  await click(/Cancel Git status/);
  expect(api.disconnectConnector).toHaveBeenCalledWith("git");
});

test("a sign-in that could not be deleted is reported", async () => {
  api.disconnectConnector.mockResolvedValue({ ok: false, reason: "BitBot could not delete it." });
  await show();
  act(() => push([row({ state: "on", account: "a" })]));
  await click(/Disconnect Gmail/);
  expect(screen.getByRole("alert")).toHaveTextContent("BitBot could not delete it.");
});

test("the bar says which session uses connectors", async () => {
  await show();
  expect(screen.getByText(/only in a Gemini Live session/)).toBeInTheDocument();
});

test("a failing call is reported, not thrown", async () => {
  api.disconnectConnector.mockRejectedValue(new Error("nope"));
  await show();
  act(() => push([row({ state: "on", account: "a" })]));
  await click(/Disconnect Gmail/);
  expect(screen.getByRole("alert")).toHaveTextContent(/could not/);
});
