import { describe, expect, it } from "vitest";
import {
  grossProfitPerUnit,
  isPriceBookSellable,
  kindForCategory,
  priceBookSaleTotals,
  priceBookSellability,
  profitMargin,
  reviewFlags,
  unitCostFromPack,
} from "@medveris/domain";

const medicine = {
  name: "Amoxicillin 500 mg capsule",
  category: "Medicines",
  strength: "500 mg",
  dosageForm: "capsule",
  dispensingUnit: "capsule",
  unitAcquisitionCost: 300,
  sellingPrice: 500,
  trackStock: false,
  status: "active" as const,
};

describe("facility price book pricing", () => {
  it("converts a supplier pack cost into a cost per saleable unit", () => {
    expect(unitCostFromPack(50_000, 100)).toBe(500);
    expect(unitCostFromPack(12_000, 3)).toBe(4000);
  });

  it("does not invent a unit cost when the pack quantity is unknown", () => {
    expect(unitCostFromPack(50_000, null)).toBeNull();
    expect(unitCostFromPack(50_000, 0)).toBeNull();
    expect(unitCostFromPack(null, 100)).toBeNull();
  });

  it("calculates gross profit and margin from the approved selling price only", () => {
    expect(grossProfitPerUnit(500, 300)).toBe(200);
    expect(profitMargin(500, 300)).toBe(40);
    expect(grossProfitPerUnit(null, 300)).toBeNull();
    expect(profitMargin(500, null)).toBeNull();
  });
});

describe("facility price book sellability", () => {
  it("accepts a complete medicine with an approved price", () => {
    expect(priceBookSellability(medicine)).toEqual([]);
    expect(isPriceBookSellable(medicine)).toBe(true);
  });

  it("refuses an item with no approved price", () => {
    const issues = priceBookSellability({ ...medicine, sellingPrice: null });
    expect(issues.map((issue) => issue.field)).toContain("sellingPrice");
  });

  it("refuses a medicine with no strength and a supply with no specification", () => {
    expect(reviewFlags({ ...medicine, strength: null })).toContain("strength-missing");
    expect(reviewFlags({
      name: "Examination gloves",
      category: "Medical Consumables",
      dispensingUnit: "pair",
      sellingPrice: 1000,
    })).toContain("specification-missing");
  });

  it("does not ask a service for medicine-specific fields", () => {
    expect(kindForCategory("Laboratory Tests")).toBe("service");
    expect(isPriceBookSellable({
      name: "Full blood count",
      category: "Laboratory Tests",
      dispensingUnit: "test",
      sellingPrice: 15_000,
      status: "active",
    })).toBe(true);
  });

  it("refuses a stock-controlled item that is not linked to inventory", () => {
    const issues = priceBookSellability({ ...medicine, trackStock: true, inventoryItemId: null });
    expect(issues.map((issue) => issue.field)).toContain("inventoryItemId");
  });

  it("refuses a draft even when its price is complete", () => {
    expect(isPriceBookSellable({ ...medicine, status: "draft" })).toBe(false);
  });
});

describe("price book sale totals", () => {
  it("adds tax on the discounted line base", () => {
    const totals = priceBookSaleTotals([{ unitPrice: 1000, quantity: 2, taxRate: 18 }]);
    expect(totals).toEqual({ subtotal: 2000, tax: 360, discount: 0, total: 2360 });
  });

  it("applies a line discount before tax", () => {
    const totals = priceBookSaleTotals([{ unitPrice: 1000, quantity: 1, discount: 200, taxRate: 10 }]);
    expect(totals).toEqual({ subtotal: 800, tax: 80, discount: 0, total: 880 });
  });

  it("applies an invoice discount after tax", () => {
    const totals = priceBookSaleTotals([{ unitPrice: 500, quantity: 3 }], 100);
    expect(totals).toEqual({ subtotal: 1500, tax: 0, discount: 100, total: 1400 });
  });

  it("refuses a discount larger than the sale", () => {
    expect(() => priceBookSaleTotals([{ unitPrice: 100, quantity: 1 }], 500)).toThrow(/cannot exceed/);
  });

  it("refuses a non-positive quantity", () => {
    expect(() => priceBookSaleTotals([{ unitPrice: 100, quantity: 0 }])).toThrow(/greater than zero/);
  });
});
