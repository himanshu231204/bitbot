import { test, expect, vi, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import React from "react";
import { SessionPicker } from "@/bar/SessionPicker";

afterEach(cleanup);

function bridge(status = { selected: "fake", ollamaModel: "gemma3:4b", locked: false }) {
  const api = {
    sessionChoice: vi.fn().mockResolvedValue(status),
    setSessionChoice: vi.fn(async (selected: string, ollamaModel?: string) => ({
      ok: true,
      status: { ...status, selected, ollamaModel: ollamaModel ?? status.ollamaModel },
    })),
  };
  (window as any).bitbot = api;
  return api;
}

const session = () => screen.findByRole("combobox", { name: "Session" });

test("offers the three sessions and saves the choice", async () => {
  const api = bridge();
  const onChanged = vi.fn();
  render(<SessionPicker inSession={false} onChanged={onChanged} />);
  const select = (await session()) as HTMLSelectElement;
  expect([...select.options].map((o) => o.textContent)).toEqual([
    "Demo (fake)",
    "Gemini Live",
    "Offline (Ollama)",
  ]);
  fireEvent.change(select, { target: { value: "gemini_live" } });
  await vi.waitFor(() => expect(onChanged).toHaveBeenCalled());
  expect(api.setSessionChoice).toHaveBeenCalledWith("gemini_live", undefined);
  expect(select.value).toBe("gemini_live");
});

test("offline asks for a model name and says it stays local", async () => {
  const api = bridge({ selected: "ollama", ollamaModel: "gemma3:4b", locked: false });
  render(<SessionPicker inSession={false} onChanged={() => {}} />);
  const model = await screen.findByRole("textbox", { name: "Ollama model" });
  expect(screen.getByText(/stays on this computer/)).toBeTruthy();
  fireEvent.change(model, { target: { value: "qwen3:4b" } });
  fireEvent.click(screen.getByRole("button", { name: "Use model" }));
  await vi.waitFor(() => expect(api.setSessionChoice).toHaveBeenCalledWith("ollama", "qwen3:4b"));
});

test("shows why main refused a choice", async () => {
  const api = bridge({ selected: "ollama", ollamaModel: "gemma3:4b", locked: false });
  api.setSessionChoice.mockResolvedValue({ ok: false, reason: "Enter a model name." } as any);
  render(<SessionPicker inSession={false} onChanged={() => {}} />);
  fireEvent.click(await screen.findByRole("button", { name: "Use model" }));
  expect((await screen.findByRole("alert")).textContent).toBe("Enter a model name.");
});

test("BITBOT_SESSION locks the picker", async () => {
  bridge({ selected: "gemini_live", ollamaModel: "gemma3:4b", locked: true });
  render(<SessionPicker inSession={false} onChanged={() => {}} />);
  expect(((await session()) as HTMLSelectElement).disabled).toBe(true);
  expect(screen.getByText(/BITBOT_SESSION/)).toBeTruthy();
});

test("says a change waits for the next session while one runs", async () => {
  bridge();
  render(<SessionPicker inSession={true} onChanged={() => {}} />);
  await session();
  expect(screen.getByText(/next session/)).toBeTruthy();
});
