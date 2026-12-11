import { describe, expect, it } from "vitest";
import { csvToImportRows, parseCsv } from "../inventory/StockImportCard";

describe("stock import CSV", () => {
  it("parses quoted fields, embedded commas, quotes and CRLF line ends", () => {
    expect(parseCsv('a,b\r\n"x, y","say ""hi"""\r\n\r\n')).toEqual([["a", "b"], ["x, y", 'say "hi"']]);
  });

  it("maps template columns case-insensitively, converts numbers and reports unknown columns", () => {
    const text = "﻿CatalogueCode,itemcode,Name,category,openingQuantity,sellingPrice,Notes\n" +
      "PHM-0036,,,,100,,ignored\n" +
      ',OWN-1,"Gauze, 10cm",Dressings,40,"2,500",\n';
    const { rows, unknownColumns } = csvToImportRows(text);
    expect(unknownColumns).toEqual(["Notes"]);
    expect(rows).toEqual([
      { catalogueCode: "PHM-0036", openingQuantity: 100 },
      { itemCode: "OWN-1", name: "Gauze, 10cm", category: "Dressings", openingQuantity: 40, sellingPrice: 2500 },
    ]);
  });

  it("returns no rows for an empty file", () => {
    expect(csvToImportRows("")).toEqual({ rows: [], unknownColumns: [] });
  });
});
