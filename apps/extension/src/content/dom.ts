/**
 * DOM helpers shared by every selection mode.
 * Privacy: this module reads visible text, link hrefs and image srcs only.
 * It never reads form values, storage, cookies or hidden inputs.
 */
import type { FieldType } from "@scoutscrape/contracts";

export const OVERLAY_ATTR = "data-scoutscrape-overlay";

const SKIP_TAGS = new Set([
  "SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE", "HEAD", "META", "LINK", "TITLE", "IFRAME", "OBJECT", "EMBED", "CANVAS", "HTML", "BODY",
]);
const FORM_CONTROL_TAGS = new Set(["INPUT", "TEXTAREA", "SELECT", "OPTION", "OPTGROUP", "DATALIST", "BUTTON"]);

/** jsdom (unit tests) has no layout engine; real browsers do. */
export const layoutAvailable = (): boolean => !/jsdom/i.test(globalThis.navigator?.userAgent ?? "");

export function isOverlay(el: Element): boolean {
  return !!el.closest(`[${OVERLAY_ATTR}]`);
}

export function isVisible(el: Element): boolean {
  if (!el.isConnected) return false;
  if (layoutAvailable()) {
    const anyEl = el as Element & { checkVisibility?: (o?: object) => boolean };
    if (typeof anyEl.checkVisibility === "function" && !anyEl.checkVisibility({ opacityProperty: true, visibilityProperty: true }))
      return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  }
  for (let n: Element | null = el; n; n = n.parentElement) {
    if ((n as HTMLElement).hidden) return false;
    const s = getComputedStyle(n);
    if (s.display === "none" || s.visibility === "hidden") return false;
  }
  return true;
}

/** Map svg internals to their svg root; everything else unchanged. */
export function normalizeTarget(el: Element): Element {
  const svg = el.closest("svg");
  return svg && svg !== el ? svg : el;
}

/** Elements a user may select as a data field. Form controls and buttons are excluded. */
export function isFieldEligible(el: Element): boolean {
  if (SKIP_TAGS.has(el.tagName) || FORM_CONTROL_TAGS.has(el.tagName)) return false;
  if (isOverlay(el)) return false;
  if (el.closest("svg") && el.tagName.toLowerCase() !== "svg") return false;
  return isVisible(el);
}

/** Elements eligible as a "Next" control (links and buttons). */
export function isControlEligible(el: Element): boolean {
  if (isOverlay(el) || SKIP_TAGS.has(el.tagName)) return false;
  return isVisible(el);
}

export function normalizeText(s: string | null | undefined): string | null {
  if (s == null) return null;
  const out = s.replace(/[​-‍⁠﻿]/g, "").replace(/\s+/g, " ").trim();
  return out || null;
}

/** Visible, normalized text of an element. */
export function textOf(el: Element): string | null {
  const raw = layoutAvailable() && el instanceof HTMLElement ? el.innerText : el.textContent;
  return normalizeText(raw);
}

export function ownText(el: Element): string | null {
  let s = "";
  el.childNodes.forEach((n) => {
    if (n.nodeType === Node.TEXT_NODE) s += n.textContent ?? "";
  });
  return normalizeText(s);
}

const LINK_PROTOCOLS = new Set(["http:", "https:", "mailto:", "tel:"]);
const IMAGE_PROTOCOLS = new Set(["http:", "https:"]);

export function absoluteUrl(raw: string | null | undefined, allowed = LINK_PROTOCOLS, doc: Document = document): string | null {
  if (!raw) return null;
  try {
    const u = new URL(raw.trim(), doc.baseURI);
    return allowed.has(u.protocol) ? u.href : null;
  } catch {
    return null;
  }
}

export function linkOf(el: Element): string | null {
  const a = el.closest("a[href]") ?? el.querySelector("a[href]");
  return a ? absoluteUrl(a.getAttribute("href"), LINK_PROTOCOLS, el.ownerDocument) : null;
}

export function imageOf(el: Element): string | null {
  const img = (el.tagName === "IMG" ? el : el.querySelector("img")) as HTMLImageElement | null;
  if (!img) return null;
  const src = (layoutAvailable() && img.currentSrc) || img.getAttribute("src");
  return absoluteUrl(src, IMAGE_PROTOCOLS, el.ownerDocument);
}

export function valueOf(el: Element, type: FieldType): string | null {
  if (type === "link") return linkOf(el);
  if (type === "image") return imageOf(el);
  return textOf(el);
}

export const PRICE_RE = /(?:rp\.?|idr|usd|us\$|\$|€|£|¥|sgd|myr)\s?\d|\d[\d.,]*\s?(?:rp|idr|usd|eur|€)\b/i;
const NAME_HINTS = ["title", "name", "price", "date", "address", "phone", "email", "author", "rating", "category", "description", "summary", "company", "city"];
const GENERIC_LINK_TEXT = /^(website|link|more|read more|details|view|visit|selengkapnya|lihat)$/i;

export function suggestType(el: Element): FieldType {
  if (el.tagName === "IMG" || el.tagName === "PICTURE") return "image";
  if (!textOf(el) && el.querySelector("img")) return "image";
  const a = el.closest("a[href]");
  if (a && GENERIC_LINK_TEXT.test(textOf(a) ?? "")) return "link";
  return "text";
}

export function toFieldName(raw: string): string {
  const cleaned = raw
    .replace(/[^A-Za-z0-9 _-]+/g, "_")
    .replace(/_+/g, "_")
    .replace(/^[^A-Za-z0-9]+/, "")
    .trim()
    .slice(0, 64);
  return cleaned || "field";
}

export function uniqueName(name: string, used: Set<string>): string {
  let n = toFieldName(name);
  let i = 2;
  while (used.has(n.toLowerCase())) n = `${toFieldName(name).slice(0, 60)}_${i++}`;
  used.add(n.toLowerCase());
  return n;
}

export function suggestName(el: Element, type: FieldType): string {
  const prop = el.getAttribute("itemprop") ?? el.closest("[itemprop]")?.getAttribute("itemprop");
  if (prop && type === "text") return toFieldName(prop);
  if (type === "image") return "image";
  if (type === "link") return el.closest("h1,h2,h3,h4,h5,h6") || el.querySelector("h1,h2,h3,h4,h5,h6") ? "url" : "link";
  const tokens = [el, el.parentElement]
    .filter((x): x is Element => !!x)
    .flatMap((x) => [...x.classList].map((c) => c.toLowerCase()));
  for (const hint of NAME_HINTS) if (tokens.some((t) => t.includes(hint))) return hint;
  if (el.closest("h1,h2,h3,h4,h5,h6")) return "title";
  if (el.tagName === "TIME" || el.closest("time")) return "date";
  if (PRICE_RE.test(textOf(el) ?? "")) return "price";
  return "text";
}

export function describe(el: Element): string {
  const tag = el.tagName.toLowerCase();
  const cls = [...el.classList].slice(0, 2).map((c) => `.${c}`).join("");
  return `${tag}${cls}`;
}
