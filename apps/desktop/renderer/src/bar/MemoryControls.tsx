import { Brain, Trash2 } from "lucide-react";
import type { MemoryStatus } from "../../../shared/ipc";
import { Button } from "@/components/ui/button";
import { memoryLine } from "./format";

/** Turn memory on or off and forget everything; main confirms both in its own dialog. */
export function MemoryControls(props: {
  memory: MemoryStatus;
  onToggle: () => void;
  onForget: () => void;
}) {
  const { memory } = props;
  return (
    <div id="memory" className="flex flex-wrap items-center gap-2 text-sm">
      <Button
        id="memory-toggle"
        size="sm"
        variant="outline"
        aria-pressed={memory.enabled}
        title={
          memory.enabled
            ? "Stop saving new memories. Saved ones stay until you forget them."
            : "Save short text notes about your tasks on this computer"
        }
        onClick={props.onToggle}
      >
        <Brain /> Remember conversations
      </Button>
      <Button
        id="memory-forget"
        size="sm"
        variant="outline"
        disabled={memory.count === 0}
        title="Delete every saved memory"
        onClick={props.onForget}
      >
        <Trash2 /> Forget everything
      </Button>
      <p id="memory-status" role="status" className="text-muted-foreground">
        {memoryLine(memory)}
      </p>
    </div>
  );
}
