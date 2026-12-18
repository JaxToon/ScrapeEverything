/**
 * Auto Detect: deterministic DOM heuristics, in this order of preference:
 * tables, article lists, list items, product/listing cards, generic repeated siblings.
 * Returns proposals only; it never starts a scrape.
 */
import type { FieldDef, Proposal } from "@scoutscrape/contracts";
import { emptySchema } from "@scoutscrape/contracts";
import { isOverlay, isVisible, PRICE_RE, textOf, toFieldName, uniqueName } from "./dom";
import { extractRows } from "./extract";
import { chooseKeyField, deriveFields } from "./fields";
import { stableClasses } from "./selector";
import { groupSelector, signature, similarity, SIMILARITY_THRESHOLD } from "./similar";

const SKIP = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE", "HEAD", "SVG", "TABLE", "TBODY", "THEAD", "TFOOT", "TR", "SELECT", "OPTGROUP"]);

function withSamples(p: Omit<Proposal, "sampleRows" | "recordKeyField">, doc: Document): Proposal | null {
  const schema = { ...emptySchema(), item_selector: p.itemSelector, fields: p.fields };
  const result = extractRows(schema, doc);
  if (!result.ok) return null;
  return { ...p, sampleRows: result.rows.slice(0, 5), recordKeyField: chooseKeyField(p.fields, result.rows) };
}

function tableProposal(table: HTMLTableElement, doc: Document): Proposal | null {
  let rows = table.tBodies.length ? [...table.tBodies].flatMap((b) => [...b.rows]) : [...table.rows];
  let header: Element[] = table.tHead?.rows[0] ? [...table.tHead.rows[0].cells] : [];
  if (!header.length && rows[0] && [...rows[0].cells].every((c) => c.tagName === "TH")) {
    header = [...rows[0].cells];
    rows = rows.slice(1);
  }
  const dataRows = rows.filter((r) => r.querySelector("td") && isVisible(r));
  if (dataRows.length < 2) return null;
  const gs = groupSelector(dataRows);
  if (!gs) return null;
  const cols = Math.max(...dataRows.map((r) => r.cells.length));
  const used = new Set<string>();
  const fields: FieldDef[] = [];
  for (let i = 0; i < cols && fields.length < 20; i++) {
    const label = header[i] ? textOf(header[i]) : null;
    const name = uniqueName(label ? toFieldName(label) : `column_${i + 1}`, used);
    fields.push({
      name,
      field_type: "text",
      selector: `:scope > :nth-child(${i + 1})`,
      relative_to_item: true,
      explanation: `Table column ${i + 1}${label ? ` ("${label}")` : ""}; table cells are positional by design`,
    });
    const withLinks = dataRows.filter((r) => r.cells[i]?.querySelector("a[href]")).length;
    if (withLinks >= dataRows.length / 2)
      fields.push({
        name: uniqueName(`${name}_url`, used),
        field_type: "link",
        selector: `:scope > :nth-child(${i + 1}) a[href]`,
        relative_to_item: true,
        explanation: `Link inside table column ${i + 1}`,
      });
  }
  const confidence = Math.min(0.99, 0.6 + (header.length ? 0.25 : 0) + Math.min(0.14, dataRows.length / 100));
  return withSamples(
    {
      id: "",
      kind: "table",
      itemSelector: gs.selector,
      fields,
      itemCount: gs.matchCount,
      confidence,
      reason: `Table with ${dataRows.length} data rows and ${cols} columns${header.length ? " (header row found)" : " (no header row)"}.`,
    },
    doc,
  );
}

interface Group {
  parent: Element;
  items: Element[];
}

function repeatedGroups(doc: Document): Group[] {
  const groups: Group[] = [];
  const parents = [doc.body, ...doc.body.querySelectorAll("*")];
  for (const parent of parents) {
    if (SKIP.has(parent.tagName.toUpperCase()) || isOverlay(parent) || parent.children.length < 2) continue;
    if (!isVisible(parent)) continue;
    const buckets = new Map<string, Element[]>();
    for (const c of parent.children) {
      if (SKIP.has(c.tagName.toUpperCase()) || !isVisible(c)) continue;
      const key = `${c.tagName}|${stableClasses(c).sort().join(".")}`;
      buckets.set(key, [...(buckets.get(key) ?? []), c]);
    }
    for (const bucket of buckets.values()) {
      const min = bucket[0].tagName === "ARTICLE" ? 2 : 3;
      if (bucket.length < min) continue;
      const sig0 = signature(bucket[0]);
      const kept = bucket.filter((b, i) => i === 0 || similarity(sig0, signature(b)) >= SIMILARITY_THRESHOLD);
      if (kept.length >= min) groups.push({ parent, items: kept });
    }
  }
  // Drop repetition nested inside another group's items (e.g. tag lists inside each card).
  return groups.filter((g) => !groups.some((h) => h !== g && h.items.length >= 2 && h.items.some((it) => it !== g.parent && it.contains(g.parent))));
}

function classify(items: Element[]): Proposal["kind"] {
  const n = items.length;
  const count = (pred: (e: Element) => boolean) => items.filter(pred).length;
  const headingLinks = count((i) => !!i.querySelector("h1,h2,h3,h4,h5,h6") && !!i.querySelector("a[href]"));
  if (count((i) => !!i.querySelector("img") && PRICE_RE.test(textOf(i) ?? "")) >= 0.6 * n) return "cards";
  if (items.every((i) => i.tagName === "ARTICLE") || (headingLinks >= 0.8 * n && count((i) => !!i.querySelector("time, p")) >= 0.8 * n))
    return "article-list";
  if (count((i) => !!i.querySelector("img") && (PRICE_RE.test(textOf(i) ?? "") || !!i.querySelector("a[href]"))) >= 0.6 * n) return "cards";
  if (items[0].tagName === "LI") return "list";
  return "repeated";
}

const BASE: Record<Proposal["kind"], number> = { table: 0.85, "article-list": 0.8, cards: 0.8, list: 0.6, repeated: 0.55, fields: 0.4 };

function groupProposal(g: Group, doc: Document): Proposal | null {
  const gs = groupSelector(g.items);
  if (!gs) return null;
  const fields = deriveFields(g.items);
  if (fields.length === 0) return null;
  const kind = classify(g.items);
  const inNav = !!g.parent.closest("nav, header, footer, [role='navigation']");
  const confidence = Math.max(
    0.05,
    Math.min(0.97, BASE[kind] + Math.min(0.1, g.items.length / 100) + Math.min(0.08, fields.length * 0.02) - (inNav ? 0.4 : 0) - (gs.exact ? 0 : 0.05)),
  );
  const tag = g.items[0].tagName.toLowerCase();
  const reason = [
    `${g.items.length} repeated <${tag}> elements`,
    `${fields.length} fields found in most items`,
    gs.exact ? "" : "item selector also matches other elements",
    inNav ? "inside navigation/header/footer, probably menu links" : "",
  ]
    .filter(Boolean)
    .join("; ");
  return withSamples({ id: "", kind, itemSelector: gs.selector, fields, itemCount: gs.matchCount, confidence, reason: `${reason}.` }, doc);
}

export function autoDetect(doc: Document = document, max = 8): Proposal[] {
  const proposals: Proposal[] = [];
  for (const t of doc.querySelectorAll("table")) {
    if (!isVisible(t)) continue;
    const p = tableProposal(t as HTMLTableElement, doc);
    if (p) proposals.push(p);
  }
  for (const g of repeatedGroups(doc)) {
    const p = groupProposal(g, doc);
    if (p) proposals.push(p);
  }
  const seen = new Set<string>();
  return proposals
    .sort((a, b) => b.confidence - a.confidence)
    .filter((p) => !seen.has(p.itemSelector ?? "") && !!seen.add(p.itemSelector ?? ""))
    .slice(0, max)
    .map((p, i) => ({ ...p, id: `${p.kind}-${i + 1}`, confidence: Math.round(p.confidence * 100) / 100 }));
}

