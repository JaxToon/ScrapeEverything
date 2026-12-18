/**
 * Selector generation and diagnostics.
 * Priority: stable test/semantic attributes > stable id > stable classes >
 * tag/attribute combos > ancestor-scoped > positional (last resort).
 */
import type { SelectorDiagnostics } from "@scoutscrape/contracts";

export const STABLE_ATTRS = ["data-testid", "data-test", "data-test-id", "data-qa", "data-cy", "itemprop"] as const;

const STATE_CLASS =
  /^(is-|has-|active$|selected$|current$|hover|focus|open$|opened$|visible$|hidden$|show$|shown$|collapsed$|expanded$|disabled$|ng-|scoutscrape)/i;
const FRAMEWORK_HASH = /^(css|sc|jsx|emotion|styled|tw|svelte|astro|chakra|mui|makeStyles|jss)[-_][A-Za-z0-9_-]*\d/i;

export function cssEscape(v: string): string {
  const native = (globalThis as { CSS?: { escape?: (s: string) => string } }).CSS?.escape;
  if (native) return native(v);
  return v.replace(/(^-?\d)|[^A-Za-z0-9_-]/g, (m, lead: string | undefined) =>
    lead ? `\\${lead.charCodeAt(lead.length - 1).toString(16)} ` : `\\${m}`,
  );
}

export const attrValue = (v: string) => `"${v.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;

/** Heuristic: does this class/id/attribute value look machine-generated? */
export function isGeneratedToken(token: string): boolean {
  if (!token || token.length > 48) return true;
  if (/^\d/.test(token)) return true;
  if (FRAMEWORK_HASH.test(token)) return true;
  if (/__[A-Za-z0-9_-]{5,}$/.test(token) && /\d/.test(token)) return true; // CSS modules: Card_title__3xYz1
  if (/^[0-9a-f]{8,}$/i.test(token) || /^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(token)) return true; // hex / uuid
  if (/\d{4,}/.test(token)) return true; // long numbers: ids, timestamps
  for (const part of token.split(/[-_:]/)) {
    if (part.length < 5) continue;
    const digits = (part.match(/\d/g) ?? []).length;
    const letters = (part.match(/[A-Za-z]/g) ?? []).length;
    if (digits >= 1 && letters >= 1 && digits / part.length >= 0.15) return true; // x9k2pq, 1x9k2pq
    if (/[a-z][A-Z].*[a-z][A-Z]/.test(part) && part.length >= 6 && !/^[A-Z]?[a-z]+([A-Z][a-z]+)+$/.test(part)) return true; // aBcDeF
  }
  return false;
}

export function stableClasses(el: Element): string[] {
  return [...el.classList].filter((c) => !STATE_CLASS.test(c) && !isGeneratedToken(c));
}

export function isStableId(id: string): boolean {
  return !!id && id.length <= 50 && !isGeneratedToken(id) && !/\d{3,}/.test(id);
}

export function qsa(root: ParentNode, selector: string): Element[] {
  try {
    return Array.from(root.querySelectorAll(selector));
  } catch {
    return [];
  }
}

/** Query relative to an item; ":scope" means the item itself. */
export function queryIn(item: Element, selector: string): Element | null {
  if (selector === ":scope") return item;
  try {
    return item.querySelector(selector);
  } catch {
    return null;
  }
}

export function isValidSelector(selector: string, doc: Document = document): boolean {
  try {
    doc.createDocumentFragment().querySelector(selector);
    return true;
  } catch {
    return false;
  }
}

interface Candidate {
  sel: string;
  strategy: string;
  stability: number;
  explain: string;
}

function attrCandidates(el: Element, withTag: boolean): Candidate[] {
  const tag = el.tagName.toLowerCase();
  const out: Candidate[] = [];
  for (const attr of STABLE_ATTRS) {
    const v = el.getAttribute(attr);
    if (v && v.length <= 80 && !isGeneratedToken(v.replace(/\s+/g, "-"))) {
      out.push({
        sel: `${withTag ? tag : ""}[${attr}=${attrValue(v)}]`,
        strategy: "attribute",
        stability: attr === "itemprop" ? 0.9 : 1,
        explain: `${attr}="${v}" attribute`,
      });
    }
  }
  return out;
}

function classCandidates(el: Element, explainPrefix = ""): Candidate[] {
  const tag = el.tagName.toLowerCase();
  const classes = stableClasses(el).slice(0, 4);
  const out: Candidate[] = classes.map((c) => ({
    sel: `${tag}.${cssEscape(c)}`,
    strategy: "class",
    stability: 0.75,
    explain: `${explainPrefix}class "${c}"`,
  }));
  for (let i = 0; i < classes.length; i++)
    for (let j = i + 1; j < classes.length; j++)
      out.push({
        sel: `${tag}.${cssEscape(classes[i])}.${cssEscape(classes[j])}`,
        strategy: "class",
        stability: 0.72,
        explain: `${explainPrefix}classes "${classes[i]}" + "${classes[j]}"`,
      });
  return out;
}

/** A selector that uniquely identifies an ancestor, if a stable one exists. */
function anchorSelector(el: Element, root: ParentNode): string | null {
  if (el.id && isStableId(el.id)) {
    const s = `#${cssEscape(el.id)}`;
    if (qsa(root, s).length === 1) return s;
  }
  for (const c of [...attrCandidates(el, true), ...classCandidates(el)]) if (qsa(root, c.sel).length === 1) return c.sel;
  return null;
}

/** Positional path from the nearest uniquely identifiable ancestor (or body). */
export function positionalPath(el: Element, stopAt?: Element): string {
  const steps: string[] = [];
  let n: Element | null = el;
  while (n && n !== stopAt && n.tagName !== "BODY" && n.tagName !== "HTML") {
    const anchor = stopAt ? null : anchorSelector(n, n.ownerDocument);
    if (anchor) {
      steps.unshift(anchor);
      return steps.join(" > ");
    }
    const tag = n.tagName.toLowerCase();
    const parent: Element | null = n.parentElement;
    const sameTag = parent ? [...parent.children].filter((c) => c.tagName === n!.tagName) : [n];
    steps.unshift(sameTag.length > 1 ? `${tag}:nth-of-type(${sameTag.indexOf(n) + 1})` : tag);
    n = parent;
  }
  if (stopAt) steps.unshift(":scope");
  else steps.unshift("body");
  return steps.join(" > ");
}

export function diagnose(
  selector: string,
  target: Element | null,
  root: ParentNode = document,
  strategy = "custom",
  stability = 0.5,
  explain = "",
): SelectorDiagnostics {
  const matches = qsa(root, selector);
  const warnings: string[] = [];
  const includesTarget = target ? matches.includes(target) : matches.length > 0;
  if (matches.length === 0) warnings.push("Selector matches nothing on this page.");
  else if (matches.length > 1) warnings.push(`Ambiguous: matches ${matches.length} elements.`);
  if (target && !includesTarget) warnings.push("Selector does not include the selected element.");
  if (strategy === "positional") warnings.push("Positional selector: it may break if the page layout changes.");
  return {
    selector,
    matchCount: matches.length,
    includesTarget,
    unique: matches.length === 1 && includesTarget,
    strategy,
    stability,
    explanation: explain,
    warnings,
  };
}

/** Best page-level selector for one element. */
export function buildSelector(el: Element, root: ParentNode = el.ownerDocument): SelectorDiagnostics {
  const tag = el.tagName.toLowerCase();
  const cands: Candidate[] = [...attrCandidates(el, true)];
  if (el.id && isStableId(el.id))
    cands.push({ sel: `#${cssEscape(el.id)}`, strategy: "id", stability: 0.9, explain: `id "${el.id}"` });
  cands.push(...classCandidates(el));
  let anc = el.parentElement;
  for (let depth = 0; anc && depth < 6 && anc.tagName !== "BODY"; depth++, anc = anc.parentElement) {
    const a = anchorSelector(anc, root);
    if (!a) continue;
    const inner = [...attrCandidates(el, true), ...classCandidates(el)].map((c) => c.sel);
    for (const s of [...inner, tag])
      cands.push({ sel: `${a} ${s}`, strategy: "scoped", stability: 0.6, explain: `${s} inside ${a}` });
    break;
  }
  for (const c of cands) {
    const m = qsa(root, c.sel);
    if (m.length === 1 && m[0] === el) return diagnose(c.sel, el, root, c.strategy, c.stability, `Unique ${c.explain}`);
  }
  const path = positionalPath(el);
  return diagnose(path, el, root, "positional", 0.2, "Positional path (no stable attribute or class was unique)");
}

export interface RelativeSelector {
  selector: string;
  strategy: string;
  stability: number;
  coverage: number;
}

/** Candidate selectors for `target` relative to `item`, most stable first. */
export function relativeCandidates(target: Element, item: Element): Candidate[] {
  if (target === item) return [{ sel: ":scope", strategy: "self", stability: 1, explain: "the item itself" }];
  const tag = target.tagName.toLowerCase();
  const out: Candidate[] = [...attrCandidates(target, true), ...attrCandidates(target, false), ...classCandidates(target)];
  out.push({ sel: tag, strategy: "tag", stability: 0.55, explain: `first <${tag}>` });
  const parent = target.parentElement;
  if (parent && parent !== item) {
    const ptag = parent.tagName.toLowerCase();
    const pcls = stableClasses(parent)[0];
    const pSel = pcls ? `${ptag}.${cssEscape(pcls)}` : ptag;
    const tcls = stableClasses(target)[0];
    out.push({ sel: `${pSel} > ${tag}`, strategy: "scoped", stability: 0.5, explain: `<${tag}> in ${pSel}` });
    if (tcls)
      out.push({ sel: `${pSel} > ${tag}.${cssEscape(tcls)}`, strategy: "scoped", stability: 0.5, explain: `${tag}.${tcls} in ${pSel}` });
  }
  out.push({ sel: positionalPath(target, item), strategy: "positional", stability: 0.25, explain: "position inside the item" });
  return out;
}

/** Pick the relative selector that hits `target` in `item` and generalizes best across `items`. */
export function relativeSelectorAcross(target: Element, item: Element, items: Element[]): RelativeSelector | null {
  let best: RelativeSelector | null = null;
  let bestScore = -1;
  for (const c of relativeCandidates(target, item)) {
    if (queryIn(item, c.sel) !== target) continue;
    const hits = items.filter((i) => queryIn(i, c.sel) !== null).length;
    const coverage = items.length ? hits / items.length : 0;
    const score = coverage + 0.25 * c.stability;
    if (score > bestScore + 1e-9) {
      best = { selector: c.sel, strategy: c.strategy, stability: c.stability, coverage };
      bestScore = score;
    }
  }
  return best;
}
