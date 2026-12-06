import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  activeAreaMobileTabForPath,
  areaMobileTabsFor,
  DESTINATION_AREAS,
  MOBILE_AREA_TAB_LIMIT,
  NAV_AREAS,
  NAV_DESTINATIONS,
  navAreasFor,
  navFor,
  navSectionsFor,
  usesAreaMobileTabs,
} from "../../apps/web/src/lib/nav";
import { ROUTE_MATRIX } from "../../apps/web/src/lib/route-matrix";
import type { MeResponse } from "../../apps/web/src/lib/types";

/**
 * Phase 5 (DEC-06 A step 1) parity: the six-area model is a regrouping of the same destinations, so
 * no role gains or loses a destination, every shell route is accounted for, and no route is a dead end.
 */

const shellRoutes = (() => {
  const source = readFileSync(resolve(process.cwd(), "apps/web/src/App.tsx"), "utf8");
  const start = source.indexOf("<Route element={<ProtectedRoute><AppShell />");
  const end = source.indexOf('<Route path="*"', start);
  return [...source.slice(start, end).matchAll(/<Route path="([^"]+)"/g)].map((match) => match[1]!);
})();

const segments = (path: string) => path.replace(/^\//, "").split("/").filter(Boolean);
function routeExists(target: string): boolean {
  const right = segments(target);
  return shellRoutes.some((route) => {
    const left = segments(route);
    return left.length === right.length && left.every((part, i) => part.startsWith(":") || part === right[i]);
  });
}

function me(roles: string[], options: { patient?: boolean } = {}): MeResponse {
  return {
    user: { id: "u", email: "u@example.test", displayName: "U", mfaEnrolled: true },
    patientId: options.patient ? "p" : null,
    platformRoles: [],
    memberships: [],
    organizations: [],
    activeTenant: options.patient ? null : {
      id: "t", name: "Synthetic facility", roles,
      workspace: { serviceCategory: "hospital", enabledModules: [
        "reception", "outpatient", "emergency", "inpatient", "maternity", "theatre", "laboratory", "radiology",
        "pharmacy", "inventory", "finance", "programmes", "public-health",
      ] },
    },
  } as unknown as MeResponse;
}

const PERSONAS: Record<string, MeResponse> = {
  receptionist: me(["receptionist"]),
  nurse: me(["nurse"]),
  clinician: me(["clinician"]),
  pharmacist: me(["pharmacist"]),
  laboratory: me(["laboratory"]),
  finance: me(["finance"]),
  admin: me(["facility_admin"]),
  hr: me(["hr"]),
  porter: me(["porter"]),
  patient: me([], { patient: true }),
};

describe("six-area navigation parity", () => {
  it("defines exactly the six approved areas in order", () => {
    expect(NAV_AREAS.map((area) => area.label)).toEqual(["Home", "Patients", "Care", "Departments", "Finance", "Administration"]);
  });

  it("maps every facility destination to exactly one area, with no stale mappings", () => {
    for (const item of NAV_DESTINATIONS) expect(DESTINATION_AREAS[item.id], item.id).toBeDefined();
    const ids = new Set(NAV_DESTINATIONS.map((item) => item.id));
    for (const id of Object.keys(DESTINATION_AREAS)) expect(ids.has(id), id).toBe(true);
  });

  for (const [persona, account] of Object.entries(PERSONAS)) {
    it(`shows ${persona} the same destinations in both models`, () => {
      const sectionIds = navSectionsFor(account).flatMap((s) => s.items.map((i) => i.id)).sort();
      const areaIds = navAreasFor(account).flatMap((s) => s.items.map((i) => i.id)).sort();
      expect(areaIds).toEqual(sectionIds);
    });
  }

  it("keeps the 14-section model unless the flag asks for areas", () => {
    expect(navFor(PERSONAS.admin!).sections.length).toBeGreaterThan(6);
    expect(navFor(PERSONAS.admin!, { sixAreas: true }).sections.map((s) => s.id)).toEqual(["home", "patients", "care", "departments", "finance", "administration"]);
  });
});

describe("legacy route matrix", () => {
  it("lists every shell route once and nothing else", () => {
    const matrix = ROUTE_MATRIX.map((entry) => entry.path).sort();
    expect(new Set(matrix).size).toBe(matrix.length);
    expect(matrix).toEqual([...shellRoutes].sort());
  });

  it("gives every facility route an area and every redirect a reachable target", () => {
    for (const entry of ROUTE_MATRIX) {
      if (entry.disposition === "kept" || entry.disposition === "redirect") expect(entry.area, entry.path).not.toBeNull();
      if (entry.disposition === "redirect") expect(routeExists(entry.to!), entry.path).toBe(true);
    }
  });

  it("leaves no dead end: every destination and area landing resolves to a route", () => {
    for (const item of NAV_DESTINATIONS) expect(routeExists(item.to), item.to).toBe(true);
    for (const area of NAV_AREAS) expect(routeExists(area.to), area.to).toBe(true);
  });

  it("files each destination's route under the destination's area", () => {
    for (const item of NAV_DESTINATIONS) {
      const entry = ROUTE_MATRIX.find((row) => row.path === item.to.replace(/^\//, ""));
      if (entry?.disposition === "kept") expect(entry.area, item.id).toBe(DESTINATION_AREAS[item.id]);
    }
  });
});

describe("six-area mobile navigation (step 2)", () => {
  const staff = Object.entries(PERSONAS).filter(([, account]) => usesAreaMobileTabs(account));

  it("keeps patients on their own mobile tabs", () => {
    expect(usesAreaMobileTabs(PERSONAS.patient!)).toBe(false);
    expect(staff.length).toBe(Object.keys(PERSONAS).length - 1);
  });

  for (const [persona, account] of staff) {
    it(`gives ${persona} a bottom bar of at most five buttons, Home first, with no empty tab`, () => {
      const tabs = areaMobileTabsFor(account);
      expect(tabs.length).toBeLessThanOrEqual(MOBILE_AREA_TAB_LIMIT);
      expect(tabs[0]!.id).toBe("home");
      for (const tab of tabs.slice(1)) expect(tab.sections.flatMap((s) => s.items).length, tab.id).toBeGreaterThan(0);
      expect(new Set(tabs.map((tab) => tab.id)).size).toBe(tabs.length);
    });

    it(`lets ${persona} reach on a phone exactly the destinations the desktop areas show`, () => {
      const tabs = areaMobileTabsFor(account);
      const mobile = tabs.flatMap((tab) => tab.sections.flatMap((s) => s.items.map((i) => i.id)));
      const desktop = navAreasFor(account).flatMap((s) => s.items.map((i) => i.id));
      // The Home button itself opens the dashboard, so the dashboard is reachable without a sheet entry.
      const withHome = (ids: string[]) => [...new Set([...ids, "dashboard"])].sort();
      expect(withHome(mobile)).toEqual(withHome(desktop));
      expect(mobile.length, "no destination is listed twice").toBe(new Set(mobile).size);
    });

    it(`marks the tab holding each of ${persona}'s pages as current`, () => {
      const tabs = areaMobileTabsFor(account);
      for (const tab of tabs.slice(1)) {
        for (const item of tab.sections.flatMap((s) => s.items)) {
          expect(activeAreaMobileTabForPath(tabs, item.to), item.id).toBe(tab.id);
        }
      }
      expect(activeAreaMobileTabForPath(tabs, "/dashboard")).toBe("home");
    });
  }

  it("keeps the area order and moves overflow under More for a facility administrator", () => {
    const tabs = areaMobileTabsFor(PERSONAS.admin!);
    expect(tabs.map((tab) => tab.id)).toEqual(["home", "patients", "care", "departments", "more"]);
    const more = tabs.at(-1)!.sections.map((s) => s.id);
    expect(more).toEqual(expect.arrayContaining(["finance", "administration"]));
  });
});
