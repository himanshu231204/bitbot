import type { FormEvent } from "react";
import { Send } from "lucide-react";
import { MAX_TEXT_LENGTH } from "../../../shared/ipc";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

/** The typed request box; it works only while a session is running. */
export function AskForm(props: {
  text: string;
  onTextChange: (text: string) => void;
  running: boolean;
  onSubmit: (event: FormEvent) => void;
}) {
  const { text, running } = props;
  return (
    <form id="ask" autoComplete="off" className="flex gap-2" onSubmit={props.onSubmit}>
      <label className="sr-only" htmlFor="ask-text">
        Type a request
      </label>
      <Input
        id="ask-text"
        placeholder={running ? "Type a request" : "Start a session to type a request"}
        maxLength={MAX_TEXT_LENGTH}
        value={text}
        onChange={(e) => props.onTextChange(e.target.value)}
        disabled={!running}
      />
      <Button
        type="submit"
        size="icon"
        variant="secondary"
        aria-label="Send"
        disabled={!running || !text.trim()}
      >
        <Send />
      </Button>
    </form>
  );
}
