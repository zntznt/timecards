// Small DOM and formatting helpers shared by every web module.

export const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

export const el = (tag: string, cls: string, text?: string): HTMLElement => {
  const e = document.createElement(tag); e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
};

export function button(cls: string, text: string, label: string, fn: (e: MouseEvent) => void): HTMLButtonElement {
  const b = el("button", cls, text) as HTMLButtonElement;
  b.type = "button";
  b.setAttribute("aria-label", label);
  b.onclick = fn;
  return b;
}

export const reducedMotion = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

/** Restart a one-shot CSS animation class. */
export function replay(node: Element, cls: string) {
  node.classList.remove(cls); void (node as HTMLElement).offsetWidth; node.classList.add(cls);
}

export function isoDate(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export function shortDur(ms: number): string {
  const m = Math.floor(ms / 60000), h = Math.floor(m / 60);
  if (h > 0) return `${h}h ${m % 60}m`;
  if (m > 0) return `${m}m`;
  return `${Math.floor(ms / 1000)}s`;
}
