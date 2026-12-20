import type { FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

/** The Gemini API key field. The key goes to main and is never read back. */
export function ApiKeyForm(props: {
  keyText: string;
  onKeyTextChange: (text: string) => void;
  configured: boolean;
  problem: string;
  onSave: (event: FormEvent) => void;
  onCancel: () => void;
  onRemove: () => void;
}) {
  const { keyText } = props;
  return (
    <form id="api-key" autoComplete="off" className="flex flex-col gap-2" onSubmit={props.onSave}>
      <p className="text-sm">
        BitBot needs a Gemini API key. Your spoken and typed requests and the screen you share are
        sent to Google. On the free tier, Google may use that content to improve its products. The
        key is kept in Windows secure storage and is never shown again.
      </p>
      <label className="sr-only" htmlFor="api-key-text">
        Gemini API key
      </label>
      <div className="flex gap-2">
        <Input
          id="api-key-text"
          type="password"
          autoComplete="off"
          spellCheck={false}
          placeholder="Paste your Gemini API key"
          value={keyText}
          onChange={(e) => props.onKeyTextChange(e.target.value)}
        />
        <Button type="submit" size="sm" disabled={!keyText.trim()}>
          Save key
        </Button>
      </div>
      {props.configured && (
        <div className="flex gap-2">
          <Button type="button" size="sm" variant="outline" onClick={props.onCancel}>
            Cancel
          </Button>
          <Button type="button" size="sm" variant="outline" onClick={props.onRemove}>
            Remove saved key
          </Button>
        </div>
      )}
      <p role="alert" className="min-h-4 text-xs text-destructive">
        {props.problem}
      </p>
    </form>
  );
}
