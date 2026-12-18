/**
 * On-page selection UI. Everything lives in one shadow-root host marked with
 * OVERLAY_ATTR and is removed on stop(); page listeners are only suppressed
 * while a tool is active, and all suppression listeners are removed on exit.
 */
import { describe, isControlEligible, isFieldEligible, normalizeTarget, OVERLAY_ATTR, suggestType, textOf } from "./dom";
import type { Rect } from "./rectangle";

const Z = "2147483647";
const ACCENT = "#1f6feb";
const SUPPRESSED = [
  "click", "mousedown", "mouseup", "pointerdown", "pointerup", "dblclick", "auxclick", "contextmenu", "submit", "touchstart", "touchend",
] as const;

function createHost(interactive: boolean): { host: HTMLElement; root: ShadowRoot } {
  const host = document.createElement("div");
  host.setAttribute(OVERLAY_ATTR, "");
  host.style.cssText = `all: initial; position: fixed; left: 0; top: 0; width: 100vw; height: 100vh; z-index: ${Z}; pointer-events: ${
    interactive ? "auto" : "none"
  };`;
  const root = host.attachShadow({ mode: "closed" });
  document.documentElement.appendChild(host);
  return { host, root };
}

function boxStyle(color = ACCENT): string {
  return `position: fixed; pointer-events: none; border: 2px solid ${color}; background: rgba(31,111,235,.10); border-radius: 2px; box-sizing: border-box; display: none;`;
}

const LABEL_STYLE =
  "position: fixed; pointer-events: none; font: 12px/1.3 system-ui, sans-serif; color: #fff; background: #1c2430; padding: 3px 6px; border-radius: 4px; max-width: 360px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; display: none;";

export type PickTarget = "field" | "control";

export class Picker {
  private host: HTMLElement | null = null;
  private box: HTMLDivElement | null = null;
  private label: HTMLDivElement | null = null;
  private active = false;

  constructor(
    private readonly target: PickTarget,
    private readonly onPick: (el: Element) => void,
    private readonly onCancel: () => void,
  ) {}

  get isActive(): boolean {
    return this.active;
  }

  start(): void {
    if (this.active) return;
    const { host, root } = createHost(false);
    this.host = host;
    this.box = document.createElement("div");
    this.box.style.cssText = boxStyle();
    this.label = document.createElement("div");
    this.label.style.cssText = LABEL_STYLE;
    root.append(this.box, this.label);
    this.active = true;
    window.addEventListener("mousemove", this.onMove, true);
    window.addEventListener("keydown", this.onKey, true);
    for (const t of SUPPRESSED) window.addEventListener(t, this.onSuppress, true);
  }

  stop(): void {
    if (!this.active) return;
    this.active = false;
    window.removeEventListener("mousemove", this.onMove, true);
    window.removeEventListener("keydown", this.onKey, true);
    for (const t of SUPPRESSED) window.removeEventListener(t, this.onSuppress, true);
    this.host?.remove();
    this.host = this.box = this.label = null;
  }

  private resolve(e: Event): Element | null {
    let el = e.target instanceof Element ? e.target : (e.target as Node | null)?.parentElement ?? null;
    if (!el) return null;
    el = normalizeTarget(el);
    if (this.target === "control") {
      const ctl = el.closest("a, button, [role='button'], [role='link'], input[type='submit'], input[type='button']");
      return ctl && isControlEligible(ctl) ? ctl : null;
    }
    for (let i = 0; el && i < 6; i++, el = el.parentElement) if (isFieldEligible(el)) return el;
    return null;
  }

  private onMove = (e: MouseEvent): void => {
    const el = this.resolve(e);
    if (!el || !this.box || !this.label) {
      if (this.box) this.box.style.display = "none";
      if (this.label) this.label.style.display = "none";
      return;
    }
    const r = el.getBoundingClientRect();
    Object.assign(this.box.style, { display: "block", left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px` });
    const text = (textOf(el) ?? "").slice(0, 50);
    this.label.textContent = `${describe(el)} · ${suggestType(el)}${text ? ` · “${text}”` : ""}`;
    Object.assign(this.label.style, { display: "block", left: `${Math.max(0, r.left)}px`, top: `${Math.max(0, r.top - 24)}px` });
  };

  private onSuppress = (e: Event): void => {
    if (!this.active) return;
    e.preventDefault();
    e.stopPropagation();
    e.stopImmediatePropagation();
    if (e.type === "click" && (e as MouseEvent).button === 0) {
      const el = this.resolve(e);
      if (!el) return;
      this.stop();
      this.onPick(el);
    }
  };

  private onKey = (e: KeyboardEvent): void => {
    if (e.key !== "Escape") return;
    e.preventDefault();
    e.stopImmediatePropagation();
    this.stop();
    this.onCancel();
  };
}

export class RectangleTool {
  private host: HTMLElement | null = null;
  private rectEl: HTMLDivElement | null = null;
  private origin: { x: number; y: number } | null = null;
  private active = false;

  constructor(
    private readonly onDone: (rect: Rect) => void,
    private readonly onCancel: () => void,
  ) {}

  get isActive(): boolean {
    return this.active;
  }

  start(): void {
    if (this.active) return;
    const { host, root } = createHost(true);
    host.style.cursor = "crosshair";
    host.style.background = "rgba(28,36,48,.06)";
    const hint = document.createElement("div");
    hint.style.cssText = `${LABEL_STYLE} display: block; left: 50%; top: 12px; transform: translateX(-50%);`;
    hint.textContent = "Drag a rectangle around the data · Esc to cancel";
    this.rectEl = document.createElement("div");
    this.rectEl.style.cssText = boxStyle();
    root.append(hint, this.rectEl);
    this.host = host;
    this.active = true;
    host.addEventListener("pointerdown", this.onDown);
    host.addEventListener("pointermove", this.onMoveRect);
    host.addEventListener("pointerup", this.onUp);
    window.addEventListener("keydown", this.onKey, true);
  }

  stop(): void {
    if (!this.active) return;
    this.active = false;
    window.removeEventListener("keydown", this.onKey, true);
    this.host?.remove();
    this.host = this.rectEl = null;
    this.origin = null;
  }

  private current(e: PointerEvent): Rect {
    const o = this.origin!;
    return { left: Math.min(o.x, e.clientX), top: Math.min(o.y, e.clientY), right: Math.max(o.x, e.clientX), bottom: Math.max(o.y, e.clientY) };
  }

  private onDown = (e: PointerEvent): void => {
    e.preventDefault();
    this.origin = { x: e.clientX, y: e.clientY };
    this.host?.setPointerCapture?.(e.pointerId);
  };

  private onMoveRect = (e: PointerEvent): void => {
    if (!this.origin || !this.rectEl) return;
    const r = this.current(e);
    Object.assign(this.rectEl.style, {
      display: "block",
      left: `${r.left}px`,
      top: `${r.top}px`,
      width: `${r.right - r.left}px`,
      height: `${r.bottom - r.top}px`,
    });
  };

  private onUp = (e: PointerEvent): void => {
    if (!this.origin) return;
    const r = this.current(e);
    this.origin = null;
    if (r.right - r.left < 6 || r.bottom - r.top < 6) return; // a click, not a drag
    this.stop(); // remove the overlay before hit testing the page
    this.onDone(r);
  };

  private onKey = (e: KeyboardEvent): void => {
    if (e.key !== "Escape") return;
    e.preventDefault();
    e.stopImmediatePropagation();
    this.stop();
    this.onCancel();
  };
}

/** Outlines matched elements (e.g. a proposed group or the Next control) until cleared. */
export class Highlighter {
  private host: HTMLElement | null = null;

  show(elements: Element[], color = ACCENT): number {
    this.clear();
    const host = document.createElement("div");
    host.setAttribute(OVERLAY_ATTR, "");
    host.style.cssText = `all: initial; position: absolute; left: 0; top: 0; width: 0; height: 0; z-index: ${Z}; pointer-events: none;`;
    const root = host.attachShadow({ mode: "closed" });
    for (const el of elements.slice(0, 200)) {
      const r = el.getBoundingClientRect();
      const b = document.createElement("div");
      b.style.cssText = `${boxStyle(color)} position: absolute; display: block; left: ${r.left + scrollX}px; top: ${r.top + scrollY}px; width: ${r.width}px; height: ${r.height}px;`;
      root.append(b);
    }
    document.documentElement.appendChild(host);
    this.host = host;
    elements[0]?.scrollIntoView?.({ block: "center", behavior: "smooth" });
    return elements.length;
  }

  clear(): void {
    this.host?.remove();
    this.host = null;
  }
}
