import "@testing-library/jest-dom/vitest";

// React Flow measures nodes with ResizeObserver and reads the zoom from
// DOMMatrixReadOnly, neither of which jsdom has. These shims follow React
// Flow's testing guide (reactflow.dev/learn/advanced-use/testing).
class ResizeObserverShim {
  constructor(private readonly callback: ResizeObserverCallback) {}
  observe(target: Element) {
    setTimeout(() => this.callback([{ target } as ResizeObserverEntry], this), 0);
  }
  unobserve() {}
  disconnect() {}
}

class DOMMatrixReadOnlyShim {
  m22: number;
  constructor(transform?: string) {
    const scale = transform?.match(/scale\(([1-9.])\)/)?.[1];
    this.m22 = scale !== undefined ? +scale : 1;
  }
}

globalThis.ResizeObserver ??= ResizeObserverShim as unknown as typeof ResizeObserver;
// @ts-expect-error jsdom has no DOMMatrixReadOnly
globalThis.DOMMatrixReadOnly ??= DOMMatrixReadOnlyShim;

Object.defineProperties(HTMLElement.prototype, {
  offsetHeight: {
    configurable: true,
    get() {
      return parseFloat((this as HTMLElement).style.height) || 1;
    },
  },
  offsetWidth: {
    configurable: true,
    get() {
      return parseFloat((this as HTMLElement).style.width) || 1;
    },
  },
});

(SVGElement.prototype as unknown as { getBBox: () => DOMRect }).getBBox = () =>
  ({ x: 0, y: 0, width: 0, height: 0 }) as DOMRect;
