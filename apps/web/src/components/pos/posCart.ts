/**
 * Drugshop POS cart: pure state and arithmetic, kept apart from the page so every rule is testable.
 *
 * The cart never touches stock: stock is checked and deducted only by the server when the sale is
 * completed, in one transaction. Prices shown here come from the chosen price list and are
 * recomputed by the server, which is the authority for every amount on the receipt.
 */

export interface PosProduct {
  id: string;
  itemCode: string;
  name: string;
  genericName: string | null;
  brandName: string | null;
  strength: string | null;
  form: string | null;
  category: string | null;
  baseUnit: string;
  barcode: string | null;
  currency: string;
  price: number | null;
  priceSource: string | null;
  priceMissingReason: string | null;
  taxRate: number;
  prescriptionOnly: boolean;
  dispensingScope: string | null;
  lotTracked: boolean;
  expiryTracked: boolean;
  availableQuantity: number;
}

export interface CartLine {
  product: PosProduct;
  quantity: number;
  discount: number;
  /** A manager's changed unit price, with its reason. */
  overridePrice: number | null;
  overrideReason: string;
}

export type Cart = CartLine[];

export type CartAction =
  | { type: "add"; product: PosProduct; quantity?: number }
  | { type: "quantity"; productId: string; quantity: number }
  | { type: "discount"; productId: string; discount: number }
  | { type: "override"; productId: string; price: number | null; reason: string }
  | { type: "remove"; productId: string }
  | { type: "reprice"; products: PosProduct[] }
  | { type: "clear" };

/** Adding a product already in the cart increases that line instead of adding a second one. */
export function cartReducer(cart: Cart, action: CartAction): Cart {
  switch (action.type) {
    case "add": {
      const step = action.quantity ?? 1;
      const existing = cart.find((line) => line.product.id === action.product.id);
      if (existing) {
        return cart.map((line) => line.product.id === action.product.id ? { ...line, product: action.product, quantity: roundQty(line.quantity + step) } : line);
      }
      return [...cart, { product: action.product, quantity: step, discount: 0, overridePrice: null, overrideReason: "" }];
    }
    case "quantity":
      return cart.map((line) => line.product.id === action.productId ? { ...line, quantity: Math.max(0, roundQty(action.quantity)) } : line);
    case "discount":
      return cart.map((line) => line.product.id === action.productId ? { ...line, discount: Math.max(0, action.discount) } : line);
    case "override":
      return cart.map((line) => line.product.id === action.productId ? { ...line, overridePrice: action.price, overrideReason: action.reason } : line);
    case "remove":
      return cart.filter((line) => line.product.id !== action.productId);
    case "reprice": {
      // A new price list replaces each line's price; overrides are dropped because they were made against the old list.
      const byId = new Map(action.products.map((product) => [product.id, product]));
      return cart.map((line) => {
        const product = byId.get(line.product.id);
        return product ? { ...line, product, overridePrice: null, overrideReason: "" } : { ...line, product: { ...line.product, price: null, priceSource: null, priceMissingReason: "Not available from this price list" }, overridePrice: null, overrideReason: "" };
      });
    }
    case "clear":
      return [];
  }
}

function roundQty(value: number): number {
  return Math.round(value * 10000) / 10000;
}

export function money(value: number): number {
  return Math.round(value * 100) / 100;
}

export function unitPriceOf(line: CartLine): number | null {
  return line.overridePrice ?? line.product.price;
}

export interface LineTotals { base: number; tax: number; total: number }

/** Mirrors the server: (price x quantity - discount), then tax on that, each rounded to cents. */
export function lineTotals(line: CartLine): LineTotals {
  const price = unitPriceOf(line);
  if (price === null) return { base: 0, tax: 0, total: 0 };
  const base = money(price * line.quantity - line.discount);
  const tax = money(Math.max(base, 0) * line.product.taxRate / 100);
  return { base, tax, total: money(Math.max(base, 0) + tax) };
}

export interface CartTotals {
  subtotal: number;
  lineDiscounts: number;
  saleDiscount: number;
  tax: number;
  total: number;
  itemCount: number;
}

export function cartTotals(cart: Cart, saleDiscount: number): CartTotals {
  let subtotal = 0;
  let tax = 0;
  let lineDiscounts = 0;
  let itemCount = 0;
  for (const line of cart) {
    const totals = lineTotals(line);
    subtotal = money(subtotal + Math.max(totals.base, 0));
    tax = money(tax + totals.tax);
    lineDiscounts = money(lineDiscounts + line.discount);
    itemCount = roundQty(itemCount + line.quantity);
  }
  const discount = Math.max(0, saleDiscount);
  return { subtotal, lineDiscounts, saleDiscount: discount, tax, total: money(Math.max(subtotal + tax - discount, 0)), itemCount };
}

/** Change due for a cash payment, or null when the cash received does not cover the total. */
export function changeDue(total: number, tendered: number | null): number | null {
  if (tendered === null || !Number.isFinite(tendered)) return null;
  return tendered + 0.00005 < total ? null : money(tendered - total);
}

export type LineIssue = "no-price" | "insufficient-stock" | "zero-quantity" | "prescription-only" | "discount-exceeds" | "override-reason";

export function lineIssues(line: CartLine, isDrugshop: boolean): LineIssue[] {
  const issues: LineIssue[] = [];
  if (unitPriceOf(line) === null) issues.push("no-price");
  if (line.quantity <= 0) issues.push("zero-quantity");
  if (line.quantity > line.product.availableQuantity + 0.00005) issues.push("insufficient-stock");
  if (isDrugshop && line.product.prescriptionOnly) issues.push("prescription-only");
  const price = unitPriceOf(line);
  if (price !== null && line.discount > price * line.quantity + 0.00005) issues.push("discount-exceeds");
  if (line.overridePrice !== null && line.overrideReason.trim().length < 5) issues.push("override-reason");
  return issues;
}

export const LINE_ISSUE_TEXT: Record<LineIssue, string> = {
  "no-price": "No selling price in this price list",
  "insufficient-stock": "Not enough stock at this counter",
  "zero-quantity": "Enter a quantity",
  "prescription-only": "Prescription-only: not sellable at a drug shop",
  "discount-exceeds": "Discount is more than the line price",
  "override-reason": "Give a reason for the changed price",
};

export const PAYMENT_METHODS = [
  { value: "cash", label: "Cash", electronic: false },
  { value: "mobile-money", label: "Mobile Money", electronic: true },
  { value: "card", label: "Card", electronic: true },
  { value: "bank-transfer", label: "Bank transfer", electronic: true },
] as const;

export interface CheckoutState {
  locationId: string;
  priceListKey: string;
  cart: Cart;
  saleDiscount: number;
  paymentMethod: string;
  paymentReference: string;
  paymentConfirmed: boolean;
  amountTendered: number | null;
  needsPrescription: boolean;
  prescriptionId: string;
  isDrugshop: boolean;
}

/** Every reason the sale cannot be completed yet, in the order an operator would fix them. Empty means ready. */
export function checkoutBlockers(state: CheckoutState): string[] {
  const blockers: string[] = [];
  if (!state.locationId) blockers.push("Choose the counter");
  if (!state.priceListKey) blockers.push("Choose the price list");
  if (!state.cart.length) blockers.push("Add at least one product");
  for (const line of state.cart) {
    for (const issue of lineIssues(line, state.isDrugshop)) blockers.push(`${line.product.name}: ${LINE_ISSUE_TEXT[issue]}`);
  }
  if (state.needsPrescription && !state.prescriptionId) blockers.push("Link a valid prescription for the prescription-only products");
  const totals = cartTotals(state.cart, state.saleDiscount);
  if (state.saleDiscount > totals.subtotal + totals.tax + 0.00005) blockers.push("The sale discount is more than the sale total");
  const method = PAYMENT_METHODS.find((entry) => entry.value === state.paymentMethod);
  if (!method) blockers.push("Choose the payment method");
  else if (method.electronic) {
    if (!state.paymentReference.trim()) blockers.push(`Enter the ${method.label} transaction reference`);
    if (!state.paymentConfirmed) blockers.push(`Confirm the ${method.label} payment was received`);
  } else if (state.amountTendered === null) {
    blockers.push("Enter the cash received");
  } else if (changeDue(totals.total, state.amountTendered) === null) {
    blockers.push("Cash received is less than the total");
  }
  return blockers;
}

/** Matches a scanned or typed code exactly against barcode or item code, for scanner-driven adds. */
export function exactCodeMatch(products: readonly PosProduct[], code: string): PosProduct | null {
  const wanted = code.trim().toLowerCase();
  if (!wanted) return null;
  return products.find((product) => product.barcode?.toLowerCase() === wanted || product.itemCode.toLowerCase() === wanted) ?? null;
}

// ---------------------------------------------------------------- draft persistence

/**
 * The cart and its idempotency key survive a reload, so a retry after a lost response replays the
 * same sale instead of creating a second one. The key changes only when a sale completes or the
 * operator clears the cart.
 */
export interface PosDraft {
  key: string;
  locationId: string;
  priceListKey: string;
  cart: Cart;
  saleDiscount: number;
  paymentMethod: string;
  paymentReference: string;
  /** Set when a submit was sent but no answer arrived: the next submit must reuse the key. */
  pending: boolean;
}

const DRAFT_KEY = "medveris.pos.draft.v1";

export function newDraft(): PosDraft {
  return { key: crypto.randomUUID(), locationId: "", priceListKey: "", cart: [], saleDiscount: 0, paymentMethod: "cash", paymentReference: "", pending: false };
}

export function loadDraft(storage: Pick<Storage, "getItem"> | undefined, tenantId: string): PosDraft {
  try {
    const raw = storage?.getItem(`${DRAFT_KEY}:${tenantId}`);
    if (!raw) return newDraft();
    const parsed = JSON.parse(raw) as Partial<PosDraft>;
    if (typeof parsed.key !== "string" || !Array.isArray(parsed.cart)) return newDraft();
    return { ...newDraft(), ...parsed } as PosDraft;
  } catch {
    return newDraft();
  }
}

export function saveDraft(storage: Pick<Storage, "setItem"> | undefined, tenantId: string, draft: PosDraft): void {
  try {
    storage?.setItem(`${DRAFT_KEY}:${tenantId}`, JSON.stringify(draft));
  } catch {
    // Storage full or blocked: the sale still works, only reload recovery is lost.
  }
}

export function priceListKeyOf(list: { basis: string; id: string | null }): string {
  return list.id ? `list:${list.id}` : list.basis;
}

export function priceListParams(key: string): { priceBasis: "item" | "global" | "list"; priceListId?: string } {
  if (key.startsWith("list:")) return { priceBasis: "list", priceListId: key.slice(5) };
  return { priceBasis: key === "global" ? "global" : "item" };
}
