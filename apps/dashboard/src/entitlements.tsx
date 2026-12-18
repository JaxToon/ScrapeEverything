/**
 * The only place the dashboard reasons about plans. Components ask
 * `useEntitlements()` for a capability; they never compare plan names.
 */
import { createContext, useContext, type ReactNode } from "react";
import type { Entitlements } from "@scoutscrape/contracts";

export type BooleanFeature = {
  [K in keyof Entitlements]: Entitlements[K] extends boolean ? K : never;
}[keyof Entitlements];

export const PRO_PRICING_NOTE = "Pro (test price): Rp79.000/month or Rp699.000/year. Billing is not available yet.";

export const LOCKED: Entitlements = {
  plan: "unknown",
  max_saved_projects: 0,
  pagination_enabled: false,
  max_pages_per_run: 1,
  infinite_scroll_enabled: false,
  scheduler_enabled: false,
  xlsx_export_enabled: false,
  advanced_cleanup_enabled: false,
  run_history_enabled: false,
};

export function canCreateProject(e: Entitlements, currentCount: number): boolean {
  return e.max_saved_projects === null || currentCount < e.max_saved_projects;
}

export const FEATURE_LABELS: Record<BooleanFeature, string> = {
  pagination_enabled: "Pagination",
  infinite_scroll_enabled: "Infinite scroll (not yet available)",
  scheduler_enabled: "Local scheduling (not yet available)",
  xlsx_export_enabled: "XLSX export",
  advanced_cleanup_enabled: "Advanced cleanup",
  run_history_enabled: "Run history",
};

const Ctx = createContext<Entitlements>(LOCKED);

export function EntitlementsProvider({ value, children }: { value: Entitlements; children: ReactNode }) {
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useEntitlements(): Entitlements {
  return useContext(Ctx);
}

export function useFeature(feature: BooleanFeature): boolean {
  return useContext(Ctx)[feature];
}
