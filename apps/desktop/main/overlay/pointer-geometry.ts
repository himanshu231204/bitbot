import type { PointerDisplay, PointerPlacement, Rect } from "./pointer-types";

// Match the existing UIA reader's defensive physical coordinate bound.
const MAX_COORDINATE = 10_000_000;

export function validRect(rect: Rect): boolean {
  if (!rect) return false;
  const { x, y, width, height } = rect;
  return (
    [x, y, width, height, x + width, y + height].every(
      (n) => typeof n === "number" && Number.isFinite(n) && Math.abs(n) <= MAX_COORDINATE,
    ) &&
    width > 0 &&
    height > 0 &&
    x + width > x &&
    y + height > y
  );
}

export function validDisplays(displays: readonly PointerDisplay[]): boolean {
  const ids = new Set<string>();
  for (const d of displays) {
    if (
      !d ||
      typeof d.id !== "string" ||
      !d.id ||
      ids.has(d.id) ||
      !validRect(d.physical) ||
      !validRect(d.dip) ||
      !Number.isFinite(d.scaleFactor) ||
      d.scaleFactor <= 0
    )
      return false;
    ids.add(d.id);
  }
  return displays.length > 0;
}

/** Choose exactly one physical display by the target center; clip before converting. */
export function mapTarget(
  target: Rect,
  displays: readonly PointerDisplay[],
): PointerPlacement | null {
  if (!validRect(target) || !validDisplays(displays)) return null;
  const x = target.x + target.width / 2;
  const y = target.y + target.height / 2;
  const owners = displays.filter(
    ({ physical: p }) => x >= p.x && x < p.x + p.width && y >= p.y && y < p.y + p.height,
  );
  if (owners.length !== 1) return null;
  const owner = owners[0]!;
  const p = owner.physical;
  const d = owner.dip;
  const localX = (value: number) => ((value - p.x) * d.width) / p.width;
  const localY = (value: number) => ((value - p.y) * d.height) / p.height;
  const left = Math.max(target.x, p.x);
  const top = Math.max(target.y, p.y);
  const right = Math.min(target.x + target.width, p.x + p.width);
  const bottom = Math.min(target.y + target.height, p.y + p.height);
  const ring = {
    x: localX(left),
    y: localY(top),
    width: ((right - left) * d.width) / p.width,
    height: ((bottom - top) * d.height) / p.height,
  };
  if (!validRect(ring)) return null;
  return { displayId: owner.id, tip: { x: localX(x), y: localY(y) }, ring };
}
