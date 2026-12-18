import { readFileSync } from "node:fs";
import { resolve } from "node:path";

export const FIXTURES = resolve(__dirname, "../../../tests/fixtures");

/** Load a fixture into the jsdom document at http://localhost:8000/<name>. */
export function loadFixture(name: string): Document {
  const html = readFileSync(resolve(FIXTURES, name), "utf8").replace(/^<!doctype html>/i, "");
  window.history.replaceState(null, "", `/${name}`);
  document.documentElement.innerHTML = html.replace(/^\s*<html[^>]*>/i, "").replace(/<\/html>\s*$/i, "");
  return document;
}

export const $ = (sel: string) => {
  const el = document.querySelector(sel);
  if (!el) throw new Error(`fixture element not found: ${sel}`);
  return el;
};
export const $$ = (sel: string) => [...document.querySelectorAll(sel)];
