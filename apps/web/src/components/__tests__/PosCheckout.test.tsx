import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";

import { PosCheckout } from "../pos/PosCheckout";
import * as apiModule from "../../lib/api";

vi.mock("../../lib/api", async () => {
  const actual = await vi.importActual<typeof import("../../lib/api")>("../../lib/api");
  return { ...actual, api: vi.fn() };
});

const api = vi.mocked(apiModule.api);

const item = {
  id: "p-1", itemCode: "PARA-500", name: "Paracetamol 500 mg", genericName: "Paracetamol", brandName: "Panadol", strength: "500 mg",
  form: "tablet", category: "Analgesics", baseUnit: "tablet", barcode: "6001234", currency: "UGX", price: 500, priceSource: "item",
  priceMissingReason: null, taxRate: 0, prescriptionOnly: false, dispensingScope: "otc", lotTracked: true, expiryTracked: true, availableQuantity: 20,
};
const ors = { ...item, id: "p-2", itemCode: "ORS", name: "ORS sachet", genericName: null, brandName: null, barcode: "6009999", price: 1200, category: "Rehydration" };
const listPrices: Record<string, number> = { "p-1": 600, "p-2": 1500 };

let saleResponses: Array<() => Promise<unknown>> = [];
let canOverridePrice = false;

function mockApi() {
  api.mockImplementation(((path: string, options?: { method?: string }) => {
    if (options?.method === "POST" && path === "/pharmacy/sales") {
      const next = saleResponses.shift();
      return next ? next() : Promise.resolve({ sale: { id: "s-1", saleNumber: "SALE-2026-00001" } });
    }
    if (path === "/pharmacy/pos/counters") return Promise.resolve({ counters: [{ id: "loc-1", name: "Front counter", locationType: "department-store", status: "active" }] });
    if (path === "/pharmacy/pos/price-lists") {
      return Promise.resolve({
        canOverridePrice,
        priceLists: [
          { basis: "item", id: null, name: "Shop retail price", description: "Each product's own selling price", effectiveFrom: null, effectiveTo: null },
          { basis: "list", id: "pl-1", name: "Counter retail", description: "Facility price list", effectiveFrom: "2026-12-01", effectiveTo: null },
        ],
      });
    }
    if (path.startsWith("/pharmacy/pos/catalog")) {
      const fromList = path.includes("priceBasis=list");
      const items = [item, ors].map((entry) => fromList ? { ...entry, price: listPrices[entry.id]!, priceSource: "list" } : entry);
      return Promise.resolve({ items, categories: ["Analgesics", "Rehydration"] });
    }
    if (path.startsWith("/pharmacy/pos/items/")) return Promise.resolve({ lots: [{ id: "l-1", lotNumber: "LOT-SOON", expiresOn: "2027-01-31", available: 10 }] });
    if (path.startsWith("/pharmacy/sales/")) return Promise.resolve({ receipt: null });
    return Promise.resolve({});
  }) as never);
}

function renderPos(overrides: Partial<Parameters<typeof PosCheckout>[0]> = {}) {
  return render(<PosCheckout tenantId="t-1" shopName="Synthetic Corner Drugshop" operatorName="Synthetic Operator" isDrugshop canManagePrices={false} {...overrides} />);
}

async function addBySearch(text: string) {
  const search = await screen.findByLabelText("Find product") as HTMLInputElement;
  await waitFor(() => expect(search.disabled).toBe(false));
  fireEvent.change(search, { target: { value: text } });
  fireEvent.keyDown(search, { key: "Enter" });
}

function cart() {
  return screen.getByRole("table");
}

describe("Drugshop POS checkout", () => {
  beforeEach(() => {
    api.mockReset();
    window.sessionStorage.clear();
    window.localStorage.clear();
    saleResponses = [];
    canOverridePrice = false;
    mockApi();
  });

  it("shows the shop, counter, operator and transaction status", async () => {
    renderPos();
    const header = await screen.findByLabelText("Sale status");
    expect(within(header).getByText("Synthetic Corner Drugshop")).toBeTruthy();
    expect(within(header).getByText("Synthetic Operator")).toBeTruthy();
    expect(await within(header).findByText("Front counter")).toBeTruthy();
    expect(within(header).getByText("Building sale")).toBeTruthy();
  });

  it("adds a scanned product, merges repeats, and updates totals on quantity change and removal (1, 4, 5, 6, 7)", async () => {
    renderPos();
    await addBySearch("6001234");
    await addBySearch("6001234");
    await addBySearch("6009999");
    const table = cart();
    expect(within(table).getAllByRole("row")).toHaveLength(3);
    expect((screen.getByLabelText("Quantity of Paracetamol 500 mg") as HTMLInputElement).value).toBe("2");
    expect(screen.getByText(/Total payable/).nextSibling?.textContent).toMatch(/2,200/);
    fireEvent.change(screen.getByLabelText("Quantity of Paracetamol 500 mg"), { target: { value: "4" } });
    expect(screen.getByText(/Total payable/).nextSibling?.textContent).toMatch(/3,200/);
    fireEvent.click(screen.getByRole("button", { name: "Remove ORS sachet" }));
    expect(screen.getByText(/Total payable/).nextSibling?.textContent).toMatch(/2,000/);
    expect(await screen.findByText(/Next batch LOT-SOON/)).toBeTruthy();
  });

  it("re-prices the cart when the price list changes (2, 3)", async () => {
    renderPos();
    await addBySearch("6001234");
    expect(screen.getByText(/Total payable/).nextSibling?.textContent).toMatch(/500/);
    fireEvent.change(screen.getByLabelText("Price list"), { target: { value: "list:pl-1" } });
    await waitFor(() => expect(screen.getByText(/Total payable/).nextSibling?.textContent).toMatch(/600/));
  });

  it("keeps Complete disabled and says why until the payment is valid, then shows change (13)", async () => {
    renderPos();
    await addBySearch("6001234");
    const complete = screen.getByRole("button", { name: "Complete Sale & Issue Receipt" }) as HTMLButtonElement;
    expect(complete.disabled).toBe(true);
    expect(screen.getByText("Enter the cash received")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Cash received"), { target: { value: "300" } });
    expect(screen.getByText("Cash received is less than the total")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Cash received"), { target: { value: "1000" } });
    expect(screen.getByText(/Change:/).textContent).toMatch(/500/);
    expect(complete.disabled).toBe(false);
  });

  it("needs a reference and the operator's confirmation for Mobile Money (14)", async () => {
    renderPos();
    await addBySearch("6001234");
    fireEvent.click(screen.getByLabelText("Mobile Money"));
    expect(screen.getByText("Enter the Mobile Money transaction reference")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Mobile Money transaction reference"), { target: { value: "MP2612110001" } });
    expect(screen.getByText("Confirm the Mobile Money payment was received")).toBeTruthy();
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.click(screen.getByRole("button", { name: "Complete Sale & Issue Receipt" }));
    await waitFor(() => expect(api).toHaveBeenCalledWith("/pharmacy/sales", expect.objectContaining({
      method: "POST",
      body: expect.objectContaining({ paymentMethod: "mobile-money", paymentReference: "MP2612110001", paymentConfirmed: true, priceBasis: "item", lines: [{ itemId: "p-1", quantity: 1, discount: 0 }] }),
    })));
  });

  it("retries with the same key after a lost response and never shows the sale as complete meanwhile (15, 25)", async () => {
    saleResponses = [() => Promise.reject(new TypeError("Failed to fetch"))];
    renderPos();
    await addBySearch("6001234");
    fireEvent.change(screen.getByLabelText("Cash received"), { target: { value: "500" } });
    fireEvent.click(screen.getByRole("button", { name: "Complete Sale & Issue Receipt" }));
    expect(await screen.findByText("Sale not confirmed")).toBeTruthy();
    expect(screen.queryByText(/Sale SALE-.* completed/)).toBeNull();
    expect(screen.getByText("Not confirmed: retry")).toBeTruthy();
    // The cart survives a reload with the same key.
    const stored = JSON.parse(window.sessionStorage.getItem("medveris.pos.draft.v1:t-1")!);
    expect(stored.pending).toBe(true);
    expect(stored.cart).toHaveLength(1);

    fireEvent.click(screen.getByRole("button", { name: "Retry: Complete Sale & Issue Receipt" }));
    expect(await screen.findByText("Sale SALE-2026-00001 completed")).toBeTruthy();
    const keys = api.mock.calls.filter(([path, options]) => path === "/pharmacy/sales" && (options as { method?: string })?.method === "POST")
      .map(([, options]) => (options as { headers: Record<string, string> }).headers["idempotency-key"]);
    expect(keys).toHaveLength(2);
    expect(keys[0]).toBe(keys[1]);
    const next = JSON.parse(window.sessionStorage.getItem("medveris.pos.draft.v1:t-1")!);
    expect(next.key).not.toBe(keys[0]);
    expect(next.cart).toEqual([]);
  });

  it("lets a refused sale be corrected without keeping it pending", async () => {
    saleResponses = [() => Promise.reject(new apiModule.ApiError(409, "conflict", "Insufficient available stock for Paracetamol 500 mg"))];
    renderPos();
    await addBySearch("6001234");
    fireEvent.change(screen.getByLabelText("Cash received"), { target: { value: "500" } });
    fireEvent.click(screen.getByRole("button", { name: "Complete Sale & Issue Receipt" }));
    expect(await screen.findByText(/Insufficient available stock/)).toBeTruthy();
    expect(screen.getByText("Sale not completed")).toBeTruthy();
    await waitFor(() => expect(JSON.parse(window.sessionStorage.getItem("medveris.pos.draft.v1:t-1")!).pending).toBe(false), { timeout: 5000 });
  });

  it("marks prescription-only products as not sellable at a drug shop", async () => {
    api.mockImplementation(((path: string) => {
      if (path.startsWith("/pharmacy/pos/catalog")) return Promise.resolve({ items: [{ ...item, prescriptionOnly: true }], categories: [] });
      if (path === "/pharmacy/pos/counters") return Promise.resolve({ counters: [{ id: "loc-1", name: "Front counter", locationType: "department-store", status: "active" }] });
      if (path === "/pharmacy/pos/price-lists") return Promise.resolve({ canOverridePrice: false, priceLists: [{ basis: "item", id: null, name: "Shop retail price", description: "", effectiveFrom: null, effectiveTo: null }] });
      return Promise.resolve({});
    }) as never);
    renderPos();
    const search = await screen.findByLabelText("Find product") as HTMLInputElement;
    await waitFor(() => expect(search.disabled).toBe(false));
    fireEvent.change(search, { target: { value: "para" } });
    const option = await screen.findByRole("option", { name: /Paracetamol/ });
    expect((option as HTMLButtonElement).disabled).toBe(true);
    expect(within(option).getByText("Rx only: not sellable here")).toBeTruthy();
  });

  it("offers price changes and discounts only to a manager (17)", async () => {
    const { unmount } = renderPos();
    await addBySearch("6001234");
    expect(screen.queryByRole("button", { name: "Change price" })).toBeNull();
    expect(screen.queryByLabelText("Discount for Paracetamol 500 mg")).toBeNull();
    unmount();
    window.sessionStorage.clear();
    canOverridePrice = true;
    renderPos({ canManagePrices: true });
    await addBySearch("6001234");
    fireEvent.click(await screen.findByRole("button", { name: "Change price" }));
    fireEvent.change(screen.getByLabelText("New price for Paracetamol 500 mg"), { target: { value: "450" } });
    expect(screen.getByText("Give a reason for the changed price")).toBeTruthy();
  });
});
