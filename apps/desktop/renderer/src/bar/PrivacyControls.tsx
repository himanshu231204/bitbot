import { useEffect, useState, type FormEvent } from "react";
import { EyeOff } from "lucide-react";
import { Button } from "@/components/ui/button";

const count = (n: number) => (n === 1 ? "1 entry" : `${n} entries`);

/** The user's own list of windows that pause screen sharing (docs/privacy.md). Main checks and keeps it. */
export function PrivacyControls() {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [status, setStatus] = useState("");

  useEffect(() => {
    window.bitbot
      .blockList()
      .then((entries) => {
        setText((entries ?? []).join("\n"));
        setStatus(
          entries
            ? count(entries.length)
            : "Your block list could not be read, so sharing stays paused. Save it again.",
        );
      })
      .catch(() => setStatus("The block list could not be loaded."));
  }, []);

  const save = (event: FormEvent) => {
    event.preventDefault();
    const entries = text
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean);
    window.bitbot
      .setBlockList(entries)
      .then((result) =>
        setStatus(result.ok ? `Saved, ${count(result.entries.length)}` : result.reason),
      )
      .catch(() => setStatus("The block list could not be saved."));
  };

  return (
    <div id="privacy" className="space-y-2 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <Button
          id="block-list-toggle"
          size="sm"
          variant="outline"
          aria-expanded={open}
          aria-controls="block-list-form"
          onClick={() => setOpen(!open)}
        >
          <EyeOff /> Windows that pause sharing
        </Button>
        <p id="block-list-status" role="status" className="text-muted-foreground">
          {status}
        </p>
      </div>
      {open && (
        <form id="block-list-form" onSubmit={save} className="space-y-2">
          <label htmlFor="block-list-text" className="block text-muted-foreground">
            Password fields, banking and UPI windows always pause sharing. Add part of a window
            title or program name, one per line.
          </label>
          <textarea
            id="block-list-text"
            rows={4}
            spellCheck={false}
            value={text}
            onChange={(event) => setText(event.target.value)}
            className="w-full rounded-md border border-input bg-transparent px-3 py-1 text-sm outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50"
          />
          <Button type="submit" size="sm">
            Save list
          </Button>
        </form>
      )}
    </div>
  );
}
