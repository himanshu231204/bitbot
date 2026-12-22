import { Plug, Unplug } from "lucide-react";
import { type FormEvent, useEffect, useState } from "react";
import type { ConnectorStatus } from "../../../shared/ipc";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

type Id = ConnectorStatus["id"];

const FIELDS: Record<"gmail" | "buffer", { name: string; label: string; secret: boolean }[]> = {
  gmail: [
    { name: "clientId", label: "Google desktop client ID", secret: false },
    { name: "clientSecret", label: "Google desktop client secret", secret: true },
  ],
  buffer: [{ name: "apiKey", label: "Buffer API key", secret: true }],
};

function line(row: ConnectorStatus): string {
  if (row.state === "on") return `${row.title}: ${row.account ?? "connected"}`;
  if (row.state === "connecting") return `${row.title}: waiting for you to finish the sign-in`;
  if (row.state === "expired") return `${row.title}: the sign-in ended. Connect it again.`;
  return `${row.title}: off`;
}

/** Connect or disconnect Gmail, Buffer and Git status. Main confirms each in its own dialog. */
export function ConnectorControls() {
  const [rows, setRows] = useState<ConnectorStatus[]>([]);
  const [form, setForm] = useState<"gmail" | "buffer" | null>(null);
  const [values, setValues] = useState<Record<string, string>>({});
  const [problem, setProblem] = useState("");

  useEffect(() => {
    let live = true;
    window.bitbot
      .connectorStatus()
      .then((status) => live && setRows(status))
      .catch(() => {});
    const stop = window.bitbot.onConnectors(setRows);
    return () => {
      live = false;
      stop();
    };
  }, []);

  const connect = (id: Id, input?: Record<string, string>) => {
    setProblem("");
    // Do not keep a credential in the page once main has it.
    setForm(null);
    setValues({});
    window.bitbot
      .connectConnector(id, input)
      .then((result) => setProblem(result.ok ? "" : result.reason))
      .catch(() => setProblem("That could not be connected."));
  };
  const disconnect = (id: Id) => {
    setProblem("");
    window.bitbot
      .disconnectConnector(id)
      .then((result) => setProblem(result.ok ? "" : result.reason))
      .catch(() => setProblem("That could not be disconnected."));
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!form) return;
    connect(
      form,
      Object.fromEntries(FIELDS[form].map((f) => [f.name, (values[f.name] ?? "").trim()])),
    );
  };

  return (
    <section id="connectors" aria-label="Connectors" className="flex flex-col gap-2 text-sm">
      <p className="text-muted-foreground">
        Connected services are used only in a Gemini Live session. Every draft, message and post
        waits for your approval.
      </p>
      {rows.map((row) => {
        const on = row.state === "on" || row.state === "connecting";
        const verb = row.state === "on" ? "Disconnect" : on ? "Cancel" : "Connect";
        return (
          <div key={row.id} className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => {
                if (on) return disconnect(row.id);
                if (row.id === "git") return connect(row.id);
                setValues({});
                setForm(form === row.id ? null : row.id);
              }}
            >
              {on ? <Unplug /> : <Plug />} {verb} {row.title}
            </Button>
            <p className="min-w-0 break-words text-muted-foreground">{line(row)}</p>
          </div>
        );
      })}
      {form && (
        <form autoComplete="off" className="flex flex-col gap-2" onSubmit={submit}>
          {FIELDS[form].map((field) => (
            <label key={field.name} className="flex flex-col gap-1">
              {field.label}
              <Input
                type={field.secret ? "password" : "text"}
                autoComplete="off"
                spellCheck={false}
                value={values[field.name] ?? ""}
                onChange={(e) => setValues({ ...values, [field.name]: e.target.value })}
              />
            </label>
          ))}
          <p className="text-xs text-muted-foreground">
            Kept in this computer&apos;s secure storage and never shown again.
          </p>
          <div className="flex gap-2">
            <Button
              type="submit"
              size="sm"
              disabled={!FIELDS[form].every((f) => values[f.name]?.trim())}
            >
              Connect
            </Button>
            <Button type="button" size="sm" variant="outline" onClick={() => setForm(null)}>
              Not now
            </Button>
          </div>
        </form>
      )}
      {problem && (
        <p role="alert" className="text-xs text-destructive">
          {problem}
        </p>
      )}
    </section>
  );
}
