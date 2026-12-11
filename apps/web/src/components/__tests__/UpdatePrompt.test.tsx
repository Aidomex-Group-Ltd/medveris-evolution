import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { UpdatePrompt } from "../UpdatePrompt";
import { observeServerVersion, reportChunkLoadFailure, resetAppVersionForTests } from "../../lib/app-version";

describe("UpdatePrompt", () => {
  beforeEach(() => {
    resetAppVersionForTests();
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}")));
  });

  it("stays hidden while the tab runs the live release", () => {
    observeServerVersion("v1");
    render(<UpdatePrompt reload={vi.fn()} />);
    expect(screen.queryByText("A new version of Medveris is available.")).toBeNull();
  });

  it("appears when a new release goes live, and Update now reloads into it", () => {
    const reload = vi.fn();
    observeServerVersion("v1");
    render(<UpdatePrompt reload={reload} />);
    act(() => observeServerVersion("v2"));
    expect(screen.getByRole("alert").textContent).toContain("A new version of Medveris is available.");
    expect(screen.getByRole("alert").textContent).toContain("Save any work in progress first.");
    fireEvent.click(screen.getByRole("button", { name: "Update now" }));
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("Later hides this release, but the next release is offered again", () => {
    observeServerVersion("v1");
    render(<UpdatePrompt reload={vi.fn()} />);
    act(() => observeServerVersion("v2"));
    fireEvent.click(screen.getByRole("button", { name: "Later" }));
    expect(screen.queryByRole("alert")).toBeNull();
    act(() => observeServerVersion("v3"));
    expect(screen.getByRole("button", { name: "Update now" })).toBeTruthy();
  });

  it("asks for the update without a Later option when the page's files are gone", () => {
    render(<UpdatePrompt reload={vi.fn()} />);
    act(() => { reportChunkLoadFailure(new TypeError("Failed to fetch dynamically imported module: /assets/X.js")); });
    expect(screen.getByRole("alert").textContent).toContain("could not load because Medveris was updated");
    expect(screen.queryByRole("button", { name: "Later" })).toBeNull();
  });
});
