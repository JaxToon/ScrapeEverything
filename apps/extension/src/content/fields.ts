/** Derive per-item fields from a repeated group (used by Auto Detect and Rectangle). */
import type { FieldDef, Row } from "@scoutscrape/contracts";
import { isFieldEligible, ownText, suggestName, uniqueName } from "./dom";
import { relativeSelectorAcross } from "./selector";

const GENERIC_LINK_TEXT = /^(website|link|more|read more|details|view|visit|selengkapnya|lihat)$/i;
const MIN_COVERAGE = 0.5;

interface Options {
  /** Representative item to read fields from (defaults to the richest of the first three). */
  rep?: Element;
  /** Keep only field elements accepted by this predicate (Rectangle: inside the drawn region). */
  within?: (el: Element) => boolean;
  max?: number;
}

function richest(items: Element[]): Element {
  return items.slice(0, 3).reduce((a, b) => (b.querySelectorAll("*").length > a.querySelectorAll("*").length ? b : a));
}

function meaningfulOwnText(el: Element): boolean {
  const t = ownText(el);
  if (!t) return false;
  if (el.children.length === 0) return true;
  // Mixed content ("By <span>…</span> · <time>…") needs real words of its own.
  return (t.match(/[\p{L}\p{N}]/gu) ?? []).length >= 3;
}

export function deriveFields(items: Element[], opts: Options = {}): FieldDef[] {
  if (items.length === 0) return [];
  const rep = opts.rep ?? richest(items);
  const max = opts.max ?? 10;
  const used = new Set<string>();
  const seen = new Set<string>();
  const out: FieldDef[] = [];

  const add = (el: Element, type: FieldDef["field_type"]) => {
    if (out.length >= max) return;
    if (opts.within && !opts.within(el)) return;
    const rel = relativeSelectorAcross(el, rep, items);
    if (!rel || rel.coverage < MIN_COVERAGE) return;
    const key = `${type}|${rel.selector}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({
      name: uniqueName(suggestName(el, type), used),
      field_type: type,
      selector: rel.selector,
      relative_to_item: true,
      explanation: `${rel.strategy} selector; present in ${Math.round(rel.coverage * 100)}% of items`,
    });
  };

  for (const el of rep.querySelectorAll("*")) {
    if (el.tagName === "IMG") {
      if (el.closest("svg") === null && isFieldEligible(el)) add(el, "image");
      continue;
    }
    if (!isFieldEligible(el)) continue;
    const isLink = el.tagName === "A" && el.hasAttribute("href");
    if (meaningfulOwnText(el) && !(isLink && GENERIC_LINK_TEXT.test(ownText(el) ?? ""))) add(el, "text");
    if (isLink) add(el, "link");
  }
  return out;
}

/** The first link field whose values are present and unique enough to identify records. */
export function chooseKeyField(fields: FieldDef[], rows: Row[]): string | null {
  if (rows.length < 2) return null;
  for (const f of fields) {
    if (f.field_type !== "link") continue;
    const values = rows.map((r) => r[f.name]).filter((v): v is string => !!v);
    if (values.length >= 0.8 * rows.length && new Set(values).size === values.length) return f.name;
  }
  return null;
}
