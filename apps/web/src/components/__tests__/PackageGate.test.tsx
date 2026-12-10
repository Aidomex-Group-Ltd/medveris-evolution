import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";

import { PackageGate } from "../PackageGate";
import * as queryModule from "../../lib/useQuery";

const LITE = { code: "basic", name: "Medveris Lite", entitlements: ["patients", "clinical"] };

function mockStatus(data: unknown) {
  vi.spyOn(queryModule, "useQuery").mockReturnValue({ data, loading: false, error: null, reload: vi.fn() } as never);
}

function renderGate() {
  render(
    <MemoryRouter>
      <PackageGate entitlement="advanced-diagnostics" feature="Radiology and imaging reporting">
        <p>Radiology workspace</p>
      </PackageGate>
    </MemoryRouter>,
  );
}

describe("PackageGate", () => {
  afterEach(() => vi.restoreAllMocks());

  it("shows the upgrade notice when enforcement is on and the package lacks the module", () => {
    mockStatus({ enforcement: "enforce", package: LITE });
    renderGate();
    expect(screen.queryByText("Radiology workspace")).not.toBeInTheDocument();
    expect(screen.getByText(/is not included in Medveris Lite/)).toBeInTheDocument();
  });

  it("keeps every module open while enforcement is notify or off, as the API guard does", () => {
    mockStatus({ enforcement: "notify", package: LITE });
    renderGate();
    expect(screen.getByText("Radiology workspace")).toBeInTheDocument();
  });

  it("opens the module when the package includes it", () => {
    mockStatus({ enforcement: "enforce", package: { ...LITE, entitlements: [...LITE.entitlements, "advanced-diagnostics"] } });
    renderGate();
    expect(screen.getByText("Radiology workspace")).toBeInTheDocument();
  });
});
