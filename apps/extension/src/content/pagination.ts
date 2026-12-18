/** Next-control detection and safety checks. Only navigation-like controls are ever clicked. */
import type { NextCandidate, NextCheck } from "@scoutscrape/contracts";
import { absoluteUrl, isControlEligible, normalizeText, textOf } from "./dom";
import { buildSelector, qsa } from "./selector";

const NEXT_WORDS = /^(next|next page|older|older posts|older entries|more results|selanjutnya|berikutnya|lanjut)$/i;
const ARROWS = /^[›»→>]+$/;
const DANGEROUS = /\b(buy|purchase|checkout|check out|cart|order|pay|delete|remove|submit|sign ?up|log ?in|subscribe|beli|hapus|bayar|pesan|daftar|masuk)\b/i;

function labelOf(el: Element): string {
  return normalizeText(el.getAttribute("aria-label")) ?? normalizeText(el.getAttribute("title")) ?? textOf(el) ?? "";
}

function looksLikeNext(el: Element): boolean {
  const label = labelOf(el);
  const stripped = label.replace(/[›»→>]/g, "").trim();
  return NEXT_WORDS.test(stripped) || ARROWS.test(label) || /^next\b/i.test(stripped);
}

export function isDisabled(el: Element): boolean {
  return (
    (el as HTMLButtonElement).disabled === true ||
    el.getAttribute("aria-disabled") === "true" ||
    el.classList.contains("disabled") ||
    !!el.closest(".disabled, [aria-disabled='true']") ||
    (el.tagName === "A" && !el.hasAttribute("href") && el.getAttribute("role") !== "button")
  );
}

/** Is this a plain navigation control (not submit/purchase/delete/cross-origin)? */
export function safety(el: Element): { safe: boolean; reason: string; href: string | null } {
  const label = labelOf(el);
  if (DANGEROUS.test(label)) return { safe: false, reason: `Label "${label}" looks like a non-navigation action.`, href: null };
  const form = el.closest("form");
  const isSubmit = el.matches("button:not([type]), button[type=submit], input[type=submit], input[type=image]");
  if (form && isSubmit) return { safe: false, reason: "This control submits a form.", href: null };
  if (el.tagName === "A" || el.tagName === "LINK") {
    const raw = el.getAttribute("href");
    if (raw && !raw.startsWith("#") && !/^javascript:/i.test(raw)) {
      const href = absoluteUrl(raw, new Set(["http:", "https:"]), el.ownerDocument);
      if (!href) return { safe: false, reason: "Unsupported link target.", href: null };
      if (new URL(href).origin !== el.ownerDocument.location.origin)
        return { safe: false, reason: "The next link leaves this site; ScoutScrape only has access to the current origin.", href };
      return { safe: true, reason: "Same-site navigation link.", href };
    }
  }
  return { safe: true, reason: "Click-only control (no link target).", href: null };
}

export function findNextCandidates(doc: Document = document): NextCandidate[] {
  const out: NextCandidate[] = [];
  const seen = new Set<Element>();
  const push = (el: Element, reason: string) => {
    if (seen.has(el)) return;
    seen.add(el);
    const s = safety(el);
    out.push({
      selector: buildSelector(el, doc).selector,
      text: labelOf(el).slice(0, 60),
      href: s.href,
      reason,
      safe: s.safe && !isDisabled(el),
      safetyReason: isDisabled(el) ? "The control is disabled (last page?)." : s.reason,
    });
  };
  for (const el of qsa(doc, "a[rel~='next'], button[rel~='next']")) if (isControlEligible(el)) push(el, 'rel="next"');
  for (const el of qsa(doc, "a, button, [role='button'], [role='link']"))
    if (isControlEligible(el) && looksLikeNext(el)) push(el, `label "${labelOf(el).slice(0, 30)}"`);
  for (const el of qsa(doc, "link[rel~='next'][href]")) push(el, '<link rel="next"> in the page head');
  return out.slice(0, 5);
}

export function checkNext(selector: string, doc: Document = document): NextCheck {
  const el = qsa(doc, selector)[0];
  if (!el) return { found: false, disabled: false, safe: false, href: null, text: "", reason: "Next control not found on this page." };
  const s = safety(el);
  const disabled = el.tagName !== "LINK" && isDisabled(el);
  return { found: true, disabled, safe: s.safe, href: s.href, text: labelOf(el).slice(0, 60), reason: disabled ? "Next control is disabled." : s.reason };
}

export function clickNext(selector: string, doc: Document = document): { ok: boolean; reason: string } {
  const check = checkNext(selector, doc);
  if (!check.found || check.disabled || !check.safe) return { ok: false, reason: check.reason };
  (qsa(doc, selector)[0] as HTMLElement).click();
  return { ok: true, reason: "clicked" };
}
