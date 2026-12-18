/**
 * Similar mode: find repeated containers around a selected element.
 * Walk ancestors, compare each ancestor with its same-tag siblings structurally,
 * and score candidate groups by repetition, similarity, selector stability,
 * field coverage, and content richness. A shared class alone is never enough.
 */
import type { GroupCandidate } from "@scoutscrape/contracts";
import { isOverlay, isVisible, ownText, textOf, valueOf } from "./dom";
import {
  attrValue,
  buildSelector,
  cssEscape,
  qsa,
  queryIn,
  relativeSelectorAcross,
  STABLE_ATTRS,
  stableClasses,
} from "./selector";

const IGNORED = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE"]);
export const SIMILARITY_THRESHOLD = 0.5;

export interface Signature {
  tag: string;
  classes: Set<string>;
  paths: Set<string>;
}

export function signature(el: Element): Signature {
  const paths = new Set<string>();
  const walk = (node: Element, prefix: string, depth: number) => {
    let i = 0;
    for (const child of node.children) {
      if (IGNORED.has(child.tagName) || i++ > 40) continue;
      const p = `${prefix}/${child.tagName}`;
      paths.add(p);
      if (depth < 3) walk(child, p, depth + 1);
    }
  };
  walk(el, "", 0);
  return { tag: el.tagName, classes: new Set(stableClasses(el)), paths };
}

function jaccard(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 && b.size === 0) return 1;
  let inter = 0;
  a.forEach((x) => b.has(x) && inter++);
  return inter / (a.size + b.size - inter);
}

export function similarity(a: Signature, b: Signature): number {
  if (a.tag !== b.tag) return 0;
  return 0.35 * jaccard(a.classes, b.classes) + 0.65 * jaccard(a.paths, b.paths);
}

export interface GroupSelector {
  selector: string;
  exact: boolean;
  matchCount: number;
  stability: number;
  warnings: string[];
}

/** A selector matching exactly the given (visible) items, or the tightest superset. */
export function groupSelector(items: Element[]): GroupSelector | null {
  if (items.length === 0) return null;
  const doc = items[0].ownerDocument;
  const first = items[0];
  const tag = first.tagName.toLowerCase();
  const bases: { sel: string; stability: number }[] = [];
  for (const attr of [...STABLE_ATTRS, "itemtype"]) {
    const v = first.getAttribute(attr);
    if (v && v.length <= 120 && items.every((i) => i.getAttribute(attr) === v))
      bases.push({ sel: `${tag}[${attr}=${attrValue(v)}]`, stability: 0.95 });
  }
  const common = stableClasses(first).filter((c) => items.every((i) => i.classList.contains(c)));
  if (common.length >= 2) bases.push({ sel: `${tag}.${cssEscape(common[0])}.${cssEscape(common[1])}`, stability: 0.8 });
  for (const c of common.slice(0, 3)) bases.push({ sel: `${tag}.${cssEscape(c)}`, stability: 0.78 });
  bases.push({ sel: tag, stability: 0.5 });

  const parent = first.parentElement;
  const sameParent = !!parent && items.every((i) => i.parentElement === parent);
  const parentDiag = sameParent && parent ? buildSelector(parent) : null;

  let fallback: GroupSelector | null = null;
  for (const b of bases) {
    const options: [string, number][] = [[b.sel, b.stability]];
    if (parentDiag)
      options.push([`${parentDiag.selector} > ${b.sel}`, Math.min(b.stability, 0.4 + 0.6 * parentDiag.stability)]);
    for (const [sel, stability] of options) {
      const visible = qsa(doc, sel).filter(isVisible);
      if (!items.every((i) => visible.includes(i))) continue;
      if (visible.length === items.length) return { selector: sel, exact: true, matchCount: visible.length, stability, warnings: [] };
      if (!fallback || visible.length < fallback.matchCount)
        fallback = { selector: sel, exact: false, matchCount: visible.length, stability, warnings: [] };
    }
  }
  if (fallback)
    fallback.warnings.push(
      `Selector matches ${fallback.matchCount} visible elements, ${fallback.matchCount - items.length} more than the detected group.`,
    );
  return fallback;
}

function richness(item: Element): number {
  let leaves = 0;
  for (const el of item.querySelectorAll("*")) {
    if (el.tagName === "IMG" || ownText(el)) leaves++;
    if (leaves >= 4) break;
  }
  return leaves / 4;
}

function sampleValue(el: Element | null): string | null {
  if (!el) return null;
  return valueOf(el, "text") ?? valueOf(el, "link") ?? valueOf(el, "image");
}

/** Similar mode: candidate repeated groups for a selected element, best first. */
export function findGroups(target: Element, maxCandidates = 4): GroupCandidate[] {
  const out: GroupCandidate[] = [];
  let node: Element | null = target;
  for (let depth = 0; node && depth < 12; depth++) {
    const parent: Element | null = node.parentElement;
    if (!parent || node.tagName === "BODY" || node.tagName === "HTML") break;
    const sig = signature(node);
    const current = node;
    const sims = [...parent.children]
      .filter((c) => c !== current && c.tagName === current.tagName && !isOverlay(c) && isVisible(c))
      .map((c) => [c, similarity(sig, signature(c))] as const)
      .filter(([, v]) => v >= SIMILARITY_THRESHOLD);
    if (sims.length >= 1) {
      const items = [...parent.children].filter((c) => c === current || sims.some(([s]) => s === c));
      const gs = groupSelector(items);
      const rel = gs ? relativeSelectorAcross(target, current, items) : null;
      if (gs && rel) {
        const avgSim = (1 + sims.reduce((a, [, v]) => a + v, 0)) / items.length;
        const countF = Math.min(1, Math.log2(items.length + 1) / Math.log2(31));
        const rich = Math.min(1, richness(current));
        const score =
          0.33 * countF + 0.22 * avgSim + 0.18 * gs.stability + 0.17 * rel.coverage + 0.1 * rich - 0.015 * depth - (gs.exact ? 0 : 0.05);
        const warnings = [...gs.warnings];
        if (rel.strategy === "positional") warnings.push("Field position inside each item is positional.");
        if (rel.coverage < 1) warnings.push(`Field found in ${Math.round(rel.coverage * items.length)} of ${items.length} items.`);
        out.push({
          itemSelector: gs.selector,
          itemCount: gs.matchCount,
          relativeSelector: rel.selector,
          fieldMatchCount: Math.round(rel.coverage * items.length),
          score: Math.round(score * 1000) / 1000,
          reasons: [
            `${items.length} similar <${current.tagName.toLowerCase()}> siblings (avg similarity ${avgSim.toFixed(2)})`,
            gs.exact ? "Item selector matches exactly the group" : "Item selector is a superset",
            `Field selector: ${rel.selector} (${rel.strategy})`,
          ],
          samples: items.slice(0, 5).map((i) => sampleValue(queryIn(i, rel.selector))),
          warnings,
        });
      }
    }
    node = parent;
  }
  const seen = new Set<string>();
  return out
    .sort((a, b) => b.score - a.score)
    .filter((g) => !seen.has(g.itemSelector) && !!seen.add(g.itemSelector))
    .slice(0, maxCandidates);
}

/** Evaluate a user-confirmed group: count, field coverage and samples. */
export function evaluateGroup(itemSelector: string, relativeSelector: string, doc: Document = document) {
  const items = qsa(doc, itemSelector).filter(isVisible);
  const hits = items.map((i) => queryIn(i, relativeSelector));
  return {
    itemCount: items.length,
    matchCount: hits.filter(Boolean).length,
    samples: hits.slice(0, 5).map((h) => (h ? textOf(h) ?? sampleValue(h) : null)),
  };
}
