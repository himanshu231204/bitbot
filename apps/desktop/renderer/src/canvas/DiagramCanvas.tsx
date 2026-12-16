/**
 * The editable diagram canvas (#15, docs/m1/ui-spec.md).
 *
 * Main has already checked the diagram against the active task and the v0
 * schema (diagramProblems) before it reaches the renderer, so this only draws
 * it. React Flow does the dragging; edges name their nodes by ID, so they stay
 * attached wherever a node goes. The user can drag a node, move the focused
 * node with the arrow keys, and rename a node (double-click or F2). Edits stay
 * on this canvas: sending them back to the model needs a contract change and
 * comes in a later PR.
 */

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import {
  Handle,
  MarkerType,
  Position,
  ReactFlow,
  type Edge,
  type Node,
  type NodeProps,
} from "@xyflow/react";
import {
  MAX_LABEL_LENGTH,
  moveNode,
  nudgeFor,
  renameNode,
  toCanvas,
  type Diagram,
} from "./diagram";

type BoxNode = Node<{ label: string }, "box">;

interface Editing {
  editing: string | null;
  start(id: string): void;
  commit(id: string, label: string): void;
  cancel(): void;
}

const EditingContext = createContext<Editing>({
  editing: null,
  start: () => {},
  commit: () => {},
  cancel: () => {},
});

/** One rounded box with its label, or a text box while it is being renamed. */
function Box({ id, data }: NodeProps<BoxNode>) {
  const { editing, start, commit, cancel } = useContext(EditingContext);
  const [draft, setDraft] = useState(data.label);
  const input = useRef<HTMLInputElement>(null);
  // Set once Enter or Escape has ended this edit, so a blur that follows
  // (the text box going away) cannot undo an Escape or save twice.
  const settled = useRef(false);
  const isEditing = editing === id;

  useEffect(() => {
    if (!isEditing) return;
    settled.current = false;
    setDraft(data.label);
    input.current?.focus();
    input.current?.select();
  }, [isEditing, data.label]);

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    // Keep Enter, Escape and the arrow keys inside the text box: Escape must
    // not count toward the bar's double-Escape Stop, nor the arrows move nodes.
    event.stopPropagation();
    // Enter and Escape belong to the input method while it is composing text.
    if (event.nativeEvent.isComposing) return;
    if (event.key !== "Enter" && event.key !== "Escape") return;
    event.preventDefault();
    settled.current = true;
    // Give focus back to the box, so the arrow keys and F2 keep working.
    const box = event.currentTarget.closest<HTMLElement>(".react-flow__node");
    if (event.key === "Enter") commit(id, draft);
    else cancel();
    box?.focus();
  };

  // Clicking away keeps the new name, like Enter.
  const onBlur = () => {
    if (settled.current) return;
    settled.current = true;
    commit(id, draft);
  };

  return (
    <div className="diagram-node" onDoubleClick={() => start(id)}>
      <Handle type="target" position={Position.Left} isConnectable={false} />
      {isEditing ? (
        <input
          ref={input}
          aria-label="Box name"
          className="nodrag diagram-node__input"
          maxLength={MAX_LABEL_LENGTH}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={onKeyDown}
          onBlur={onBlur}
        />
      ) : (
        <span className="diagram-node__label">{data.label}</span>
      )}
      <Handle type="source" position={Position.Right} isConnectable={false} />
    </div>
  );
}

const NODE_TYPES = { box: Box };

function flowNodes(diagram: Diagram): BoxNode[] {
  return toCanvas(diagram).nodes.map((n) => ({ ...n, type: "box" as const }));
}

function flowEdges(diagram: Diagram): Edge[] {
  return toCanvas(diagram).edges.map((e) => ({
    ...e,
    markerEnd: { type: MarkerType.ArrowClosed },
  }));
}

export interface DiagramCanvasProps {
  diagram: Diagram;
}

/**
 * Draw one diagram. A new diagram replaces the canvas, user moves and renames
 * included; Bar also gives each one a new `key`.
 */
export function DiagramCanvas({ diagram }: DiagramCanvasProps) {
  const [nodes, setNodes] = useState<BoxNode[]>(() => flowNodes(diagram));
  const edges = useMemo(() => flowEdges(diagram), [diagram]);
  const [editing, setEditing] = useState<string | null>(null);
  // A new diagram object starts over even if the parent keeps the same key:
  // fresh layout, no box being renamed. Edges follow it through useMemo.
  const [shown, setShown] = useState(diagram);
  if (shown !== diagram) {
    setShown(diagram);
    setNodes(flowNodes(diagram));
    setEditing(null);
  }

  const start = useCallback((id: string) => setEditing(id), []);
  const commit = useCallback((id: string, label: string) => {
    setNodes((current) => renameNode(current, id, label));
    setEditing(null);
  }, []);
  const cancel = useCallback(() => setEditing(null), []);
  const actions = useMemo<Editing>(
    () => ({ editing, start, commit, cancel }),
    [editing, start, commit, cancel],
  );

  // Arrow keys move the focused node; F2 renames it. React Flow gives each
  // node element a data-id attribute.
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (editing) return;
    const target = event.target as HTMLElement;
    const id = target.closest<HTMLElement>(".react-flow__node")?.dataset.id;
    if (!id) return;
    if (event.key === "F2") {
      event.preventDefault();
      setEditing(id);
      return;
    }
    if (event.ctrlKey || event.altKey || event.metaKey) return;
    const step = nudgeFor(event.key, event.shiftKey);
    if (!step) return;
    event.preventDefault();
    setNodes((current) => moveNode(current, id, step.x, step.y));
  };

  return (
    <EditingContext.Provider value={actions}>
      <section
        id="canvas"
        aria-label="Diagram"
        className="diagram-canvas h-64 min-h-40 flex-1 rounded-lg border border-border"
        onKeyDownCapture={onKeyDown}
      >
        <ReactFlow
          nodes={nodes}
          edges={edges}
          nodeTypes={NODE_TYPES}
          onNodesChange={(changes) => setNodes((current) => changes.applyTo(current))}
          nodesConnectable={false}
          edgesFocusable={false}
          deleteKeyCode={null}
          disableKeyboardA11y
          zoomOnDoubleClick={false}
          fitView
        />
      </section>
    </EditingContext.Provider>
  );
}
