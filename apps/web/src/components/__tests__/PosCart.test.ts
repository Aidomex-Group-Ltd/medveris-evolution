import { describe, expect, it } from "vitest";
import {
  cartReducer,
  cartTotals,
  changeDue,
  checkoutBlockers,
  exactCodeMatch,
  lineIssues,
  lineTotals,
  loadDraft,
  priceListParams,
  saveDraft,
  type Cart,
  type CheckoutState,
  type PosProduct,
} from "../pos/posCart";

function product(overrides: Partial<PosProduct> = {}): PosProduct {
  return {
    id: "p-1", itemCode: "PARA-500", name: "Paracetamol 500 mg", genericName: "Paracetamol", brandName: "Panadol", strength: "500 mg",
    form: "tablet", category: "Analgesics", baseUnit: "tablet", barcode: "6001234", currency: "UGX", price: 500, priceSource: "item",
    priceMissingReason: null, taxRate: 0, prescriptionOnly: false, dispensingScope: "otc", lotTracked: true, expiryTracked: true,
    availableQuantity: 20, ...overrides,
  };
}

const ors = product({ id: "p-2", itemCode: "ORS", name: "ORS sachet", price: 1200, barcode: "6009999", taxRate: 18 });

function ready(cart: Cart, overrides: Partial<CheckoutState> = {}): CheckoutState {
  return {
    locationId: "loc-1", priceListKey: "item", cart, saleDiscount: 0, paymentMethod: "cash", paymentReference: "",
    paymentConfirmed: false, amountTendered: 100_000, needsPrescription: false, prescriptionId: "", isDrugshop: true, ...overrides,
  };
}

describe("Drugshop POS cart", () => {
  it("adds the same product to one line and raises its quantity (5)", () => {
    let cart = cartReducer([], { type: "add", product: product() });
    cart = cartReducer(cart, { type: "add", product: product() });
    cart = cartReducer(cart, { type: "add", product: ors });
    expect(cart).toHaveLength(2);
    expect(cart[0]).toMatchObject({ quantity: 2 });
  });

  it("computes line totals and the basket total, tax included (4, 5)", () => {
    let cart = cartReducer([], { type: "add", product: product(), quantity: 3 });
    cart = cartReducer(cart, { type: "add", product: ors, quantity: 2 });
    expect(lineTotals(cart[0]!)).toEqual({ base: 1500, tax: 0, total: 1500 });
    expect(lineTotals(cart[1]!)).toEqual({ base: 2400, tax: 432, total: 2832 });
    expect(cartTotals(cart, 100)).toMatchObject({ subtotal: 3900, tax: 432, saleDiscount: 100, total: 4232, itemCount: 5 });
  });

  it("updates totals when a quantity changes or a line is removed (6, 7)", () => {
    let cart = cartReducer([], { type: "add", product: product() });
    cart = cartReducer(cart, { type: "add", product: ors });
    cart = cartReducer(cart, { type: "quantity", productId: "p-1", quantity: 4 });
    expect(cartTotals(cart, 0).subtotal).toBe(3200);
    cart = cartReducer(cart, { type: "remove", productId: "p-2" });
    expect(cart.map((line) => line.product.id)).toEqual(["p-1"]);
    expect(cartTotals(cart, 0).total).toBe(2000);
    cart = cartReducer(cart, { type: "quantity", productId: "p-1", quantity: -3 });
    expect(cart[0]!.quantity).toBe(0);
  });

  it("re-prices every line from a new price list and drops overrides made against the old one (2)", () => {
    let cart = cartReducer([], { type: "add", product: product() });
    cart = cartReducer(cart, { type: "override", productId: "p-1", price: 450, reason: "Bulk customer" });
    cart = cartReducer(cart, { type: "add", product: ors });
    cart = cartReducer(cart, { type: "reprice", products: [product({ price: 600, priceSource: "list" })] });
    expect(cart[0]).toMatchObject({ overridePrice: null, product: { price: 600, priceSource: "list" } });
    expect(cart[1]!.product.price).toBeNull();
    expect(lineIssues(cart[1]!, true)).toContain("no-price");
  });

  it("flags missing prices, short stock and prescription-only items at a drug shop (8)", () => {
    const cart = cartReducer([], { type: "add", product: product({ price: null, priceMissingReason: "No selling price set for this product" }), quantity: 30 });
    expect(lineIssues(cart[0]!, true)).toEqual(expect.arrayContaining(["no-price", "insufficient-stock"]));
    const rx = cartReducer([], { type: "add", product: product({ prescriptionOnly: true }) });
    expect(lineIssues(rx[0]!, true)).toContain("prescription-only");
    expect(lineIssues(rx[0]!, false)).not.toContain("prescription-only");
  });

  it("computes change and refuses short cash (13)", () => {
    expect(changeDue(4232, 5000)).toBe(768);
    expect(changeDue(4232, 4232)).toBe(0);
    expect(changeDue(4232, 4000)).toBeNull();
    expect(changeDue(4232, null)).toBeNull();
  });

  it("explains every reason the sale cannot complete yet", () => {
    expect(checkoutBlockers(ready([], { locationId: "", priceListKey: "", amountTendered: null }))).toEqual([
      "Choose the counter", "Choose the price list", "Add at least one product", "Enter the cash received",
    ]);
    const cart = cartReducer([], { type: "add", product: product() });
    expect(checkoutBlockers(ready(cart))).toEqual([]);
    expect(checkoutBlockers(ready(cart, { amountTendered: 100 }))).toEqual(["Cash received is less than the total"]);
    expect(checkoutBlockers(ready(cart, { paymentMethod: "mobile-money" }))).toEqual([
      "Enter the Mobile Money transaction reference", "Confirm the Mobile Money payment was received",
    ]);
    expect(checkoutBlockers(ready(cart, { paymentMethod: "mobile-money", paymentReference: "MP123", paymentConfirmed: true }))).toEqual([]);
    const overridden = cartReducer(cart, { type: "override", productId: "p-1", price: 400, reason: "" });
    expect(checkoutBlockers(ready(overridden))).toEqual(["Paracetamol 500 mg: Give a reason for the changed price"]);
  });

  it("adds a scanned barcode or code exactly", () => {
    expect(exactCodeMatch([product(), ors], " 6009999 ")?.id).toBe("p-2");
    expect(exactCodeMatch([product(), ors], "para-500")?.id).toBe("p-1");
    expect(exactCodeMatch([product(), ors], "600")).toBeNull();
  });

  it("keeps the cart and its idempotency key across a reload (25)", () => {
    const store = new Map<string, string>();
    const storage = { getItem: (key: string) => store.get(key) ?? null, setItem: (key: string, value: string) => void store.set(key, value) };
    const draft = loadDraft(storage, "t-1");
    const cart = cartReducer([], { type: "add", product: product() });
    saveDraft(storage, "t-1", { ...draft, cart, pending: true });
    const restored = loadDraft(storage, "t-1");
    expect(restored.key).toBe(draft.key);
    expect(restored.pending).toBe(true);
    expect(restored.cart).toHaveLength(1);
    expect(loadDraft(storage, "t-2").key).not.toBe(draft.key);
    store.set("medveris.pos.draft.v1:t-3", "{not json");
    expect(loadDraft(storage, "t-3").cart).toEqual([]);
  });

  it("maps price-list choices to API parameters (1)", () => {
    expect(priceListParams("item")).toEqual({ priceBasis: "item" });
    expect(priceListParams("global")).toEqual({ priceBasis: "global" });
    expect(priceListParams("list:abc")).toEqual({ priceBasis: "list", priceListId: "abc" });
  });
});
