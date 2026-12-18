/** Extraction of rows from the current page, with diagnostics. Never silently "succeeds" on zero matches. */
import type { ExtractionResult, ExtractionSchema, FieldStat, Row } from "@scoutscrape/contracts";
import { isVisible, textOf, valueOf } from "./dom";
import { isValidSelector, qsa, queryIn } from "./selector";

function fail(url: string, code: string, message: string): ExtractionResult {
  return { ok: false, url, rows: [], itemCount: 0, fieldStats: [], warnings: [], error: { code, message } };
}

export function extractRows(schema: ExtractionSchema, doc: Document = document, limit?: number): ExtractionResult {
  const url = doc.location?.href ?? doc.URL;
  if (schema.fields.length === 0) return fail(url, "no_fields", "Add at least one field before extracting.");
  for (const s of [schema.item_selector, ...schema.fields.map((f) => f.selector)])
    if (s && s !== ":scope" && !isValidSelector(s, doc)) return fail(url, "invalid_selector", `Invalid selector: ${s}`);

  const warnings: string[] = [];
  const stats: FieldStat[] = schema.fields.map((f) => ({ name: f.name, matched: 0, empty: 0 }));
  const pageValues = new Map<string, string | null>();
  for (const f of schema.fields.filter((x) => !x.relative_to_item)) {
    const matches = qsa(doc, f.selector).filter(isVisible);
    if (matches.length > 1) warnings.push(`Page field "${f.name}" is ambiguous: ${matches.length} matches, using the first.`);
    pageValues.set(f.name, matches[0] ? valueOf(matches[0], f.field_type) : null);
  }

  let items: (Element | null)[] = [null];
  if (schema.item_selector) {
    items = qsa(doc, schema.item_selector).filter(isVisible);
    if (items.length === 0)
      return fail(url, "no_items", "The repeated item selector matched nothing visible on this page. The page layout may have changed.");
  }
  const itemCount = items.length;
  const take = limit ? items.slice(0, limit) : items;

  const rows: Row[] = take.map((item) => {
    const row: Row = {};
    schema.fields.forEach((f, i) => {
      let value: string | null;
      if (!f.relative_to_item || !item) {
        value = pageValues.get(f.name) ?? null;
        if (pageValues.has(f.name) && value !== null) stats[i].matched++;
      } else {
        const el = queryIn(item, f.selector);
        value = el && (el === item || isVisible(el)) ? valueOf(el, f.field_type) : null;
        if (el) stats[i].matched++;
      }
      if (value === null) stats[i].empty++;
      row[f.name] = value;
    });
    return row;
  });

  for (const s of stats) {
    if (s.matched === 0) warnings.push(`Field "${s.name}" matched nothing. Its selector may be broken.`);
    else if (s.empty > rows.length / 2) warnings.push(`Field "${s.name}" is empty in ${s.empty} of ${rows.length} rows.`);
  }
  const anyValue = rows.some((r) => Object.values(r).some((v) => v !== null));
  if (!anyValue) return { ...fail(url, "no_matches", "No field returned a value on this page."), itemCount, fieldStats: stats, warnings };
  return { ok: true, url, rows, itemCount, fieldStats: stats, warnings, error: null };
}

/** Cheap content fingerprint to detect "page did not change" after pagination. */
export function pageFingerprint(doc: Document = document, itemSelector?: string | null): string {
  const items = itemSelector ? qsa(doc, itemSelector).slice(0, 30) : [];
  const text = items.length ? items.map((i) => textOf(i) ?? "").join("|") : (textOf(doc.body) ?? "").slice(0, 4000);
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return `${items.length}:${text.length}:${(h >>> 0).toString(16)}`;
}

const CHALLENGE_TITLE = /(just a moment|attention required|access denied|verify you are human|are you a robot|captcha|security check)/i;

/** Detect CAPTCHA / bot-check / access-denied pages so runs stop clearly. We never try to solve them. */
export function detectChallenge(doc: Document = document): string | null {
  if (CHALLENGE_TITLE.test(doc.title)) return `The page title suggests an access check ("${doc.title.slice(0, 60)}").`;
  for (const f of qsa(doc, "iframe[src]")) {
    const src = f.getAttribute("src") ?? "";
    if (/recaptcha|hcaptcha|challenges\.cloudflare|turnstile|arkoselabs|funcaptcha/i.test(src))
      return "The page shows a CAPTCHA or bot check.";
  }
  if (qsa(doc, "#challenge-form, .cf-challenge, #cf-challenge-running, .g-recaptcha, .h-captcha, [data-sitekey]").length)
    return "The page shows a CAPTCHA or bot check.";
  return null;
}
