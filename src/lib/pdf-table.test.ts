import { describe, expect, it } from "vitest";
import { guessMapping, parseDate } from "./orders";
import { goodsAnchors, invoiceGoods, pdfToMatrix, PdfReadError, splitAddress, type PdfPage, type PdfText } from "./pdf-table";

// Text runs as pdf.js reports them: x/y in points, y down, ~6pt per character at 10pt.
const t = (str: string, x: number, y: number, h = 10): PdfText => ({ str, x, y, w: str.length * h * 0.5, h });
const COLS = [40, 100, 200, 360, 440, 500];

function tableRow(y: number, cells: string[]) {
  return cells.flatMap((c, i) => (c ? [t(c, COLS[i], y)] : []));
}

describe("pdfToMatrix — table reports", () => {
  it("rebuilds rows under the header, ignoring the title block and page footers", () => {
    const page: PdfPage = [
      t("Foodpac — Daily run sheet", 40, 30, 16),
      ...tableRow(80, ["Order", "Customer", "Address", "Suburb", "Postcode", "Qty"]),
      ...tableRow(100, ["A1001", "Acme Pty Ltd", "12 Example St", "Toowong", "4066", "3"]),
      ...tableRow(120, ["A1002", "Cafe Two", "8 Queen St", "Brisbane", "4000", "1"]),
      t("Page 1 of 1", 280, 800),
    ];
    expect(pdfToMatrix([page])).toEqual([
      ["Order", "Customer", "Address", "Suburb", "Postcode", "Qty"],
      ["A1001", "Acme Pty Ltd", "12 Example St", "Toowong", "4066", "3"],
      ["A1002", "Cafe Two", "8 Queen St", "Brisbane", "4000", "1"],
    ]);
  });

  it("joins wrapped cells, two-line headings and rows over several pages", () => {
    const heading = [...tableRow(40, ["Order", "Customer", "Delivery", "Suburb", "Postcode", "Delivery"]), ...tableRow(52, ["No.", "", "Address", "", "", "Window"])];
    const p1: PdfPage = [
      ...heading,
      ...tableRow(80, ["A1", "Golden", "Unit 4, 25 Very", "Sunnybank", "4109", "9am-"]),
      ...tableRow(92, ["", "Dragon", "Long Road", "Hills", "", "12pm"]),
    ];
    const p2: PdfPage = [...heading, ...tableRow(80, ["A2", "Acme", "3 Short St", "Toowong", "4066", "9am-12pm"])];
    expect(pdfToMatrix([p1, p2])).toEqual([
      ["Order No.", "Customer", "Delivery Address", "Suburb", "Postcode", "Delivery Window"],
      ["A1", "Golden Dragon", "Unit 4, 25 Very Long Road", "Sunnybank Hills", "4109", "9am-12pm"],
      ["A2", "Acme", "3 Short St", "Toowong", "4066", "9am-12pm"],
    ]);
  });

  it("puts right-aligned numbers under their heading", () => {
    const page: PdfPage = [
      ...tableRow(80, ["Order", "Customer", "Address"]),
      t("Qty", 470, 80),
      ...tableRow(100, ["A1", "Acme", "12 Example St"]),
      t("12", 478, 100),
    ];
    expect(pdfToMatrix([page])[1]).toEqual(["A1", "Acme", "12 Example St", "12"]);
  });
});

// The layout of the delivery orders Foodpac's system prints (positions taken from a real
// one, details made up): customer heading, SHIP TO block on the left, a label/value block
// on the right sharing those lines, an item table, and a second page with the last items.
function deliveryOrder(n: number): PdfPage[] {
  const label = (s: string, y: number) => t(s, 359, y, 9);
  const value = (s: string, y: number) => ({ ...t(s, 0, y, 9), x: 565 - s.length * 4.5 });
  return [
    [
      t("DELIVERY ORDER", 388, 145, 20),
      t(`Noodle House ${n} (West End)`, 32, 180.5, 15),
      t("SHIP TO:", 30, 203.7, 9),
      t(`${n} Boundary St, West End QLD 4101`, 30, 233.7, 9),
      t("West end, 4101", 30, 248.7, 9),
      t("Jane Citizen", 30, 263.7, 9),
      t("Email: jane@example.com", 30, 323.7, 9),
      label("DELIVERY ORDER #:", 206), value(`DO00${n}`, 206),
      label("DATE:", 217.9), value("Nov 09, 2026", 217.9),
      label("DELIVERY TERMS:", 229.8),
      label("DELIVERY METHOD:", 241.8),
      label("SALES ORDER #:", 253.7), value(`SO00${n}`, 253.7),
      label("CUSTOMER PO#:", 265.7),
      label("TRACKING NUMBER:", 277.6),
      t("#", 31, 362.9, 9), t("NAME", 48, 362.9, 9), t("UNIT", 319, 362.9, 9), t("QTY", 546, 362.9, 9),
      t("1", 30, 387.8, 9), t("PAPER BOWL 750ml Bamboo print", 85, 387.8, 9), t("竹纹纸碗 50PC*12PK/CTN", 85, 398.6, 9), t("PKT [1.00]", 318, 387.8, 9), t("5.00", 547, 387.8, 9),
      t(`DO00${n}`, 30, 800, 9), t("Page 1 of 2", 480, 800, 9),
    ],
    [
      t("2", 30, 170, 9), t("XYW-05 sushi container", 85, 170, 9), t("Unit(s) [1.00]", 318, 170, 9), t("2.00", 547, 170, 9),
      t("Total", 470, 278, 9), t("31.00", 547, 278, 9),
      t(`DO00${n}`, 30, 800, 9), t("Page 2 of 2", 480, 800, 9),
    ],
  ];
}

describe("pdfToMatrix — delivery orders", () => {
  const headers = ["Customer", "SHIP TO", "Suburb", "Postcode", "Notes", "DELIVERY ORDER #", "DATE", "SALES ORDER #", "Email", "Goods"];
  const goods = "5 × PAPER BOWL 750ml Bamboo print 竹纹纸碗 50PC*12PK/CTN · PKT\n2 × XYW-05 sushi container";

  it("reads one delivery order spread over two pages as one order", () => {
    expect(pdfToMatrix(deliveryOrder(7))).toEqual([
      headers,
      ["Noodle House 7 (West End)", "7 Boundary St, West End QLD 4101", "West end", "4101", "Attn: Jane Citizen", "DO007", "Nov 09, 2026", "SO007", "jane@example.com", goods],
    ]);
  });

  it("reads several delivery orders saved into one PDF", () => {
    const m = pdfToMatrix([...deliveryOrder(1), ...deliveryOrder(2), ...deliveryOrder(3)]);
    expect(m.slice(1).map((r) => r[5])).toEqual(["DO001", "DO002", "DO003"]);
  });

  it("maps to the right import columns, with a date the importer reads", () => {
    const [h, row] = pdfToMatrix(deliveryOrder(7));
    const m = guessMapping(h);
    expect(m).toMatchObject({ customerName: 0, address: 1, suburb: 2, postcode: 3, notes: 4, orderNumber: 5, deliveryDate: 6, goods: 9 });
    // The quantity column is the order's units, not the goods list.
    expect(m.demand).toBeUndefined();
    expect(parseDate(row[m.deliveryDate!])).toBe("2026-11-09");
  });
});

describe("splitAddress", () => {
  it("separates the street address, suburb line and the person it is for", () => {
    expect(splitAddress(["66 Ernest St, South Brisbane QLD 4101", "South brisbane, 4101", "Hao Lin"])).toEqual({
      address: "66 Ernest St, South Brisbane QLD 4101",
      suburb: "South brisbane",
      postcode: "4101",
      attention: "Hao Lin",
    });
  });

  it("keeps a suburb line that completes the address, and lifts out a business name", () => {
    expect(splitAddress(["Acme Pty Ltd", "Unit 3, 12 Smith St", "TOOWONG QLD 4066", "Attn: Bob"])).toEqual({
      address: "Unit 3, 12 Smith St, TOOWONG QLD 4066",
      company: "Acme Pty Ltd",
      suburb: "TOOWONG",
      postcode: "4066",
      attention: "Bob",
    });
  });
});

describe("pdfToMatrix — one order per page", () => {
  it("reads Label: value lines, including an address block under its label", () => {
    const docket = (n: number): PdfPage => [
      t("TAX INVOICE", 40, 30, 18),
      t(`Order No: INV-${n}`, 40, 80),
      t(`Customer: Cafe ${n}`, 40, 100),
      t("Delivery Address:", 40, 120),
      t(`${n} Queen Street`, 40, 132),
      t("Brisbane QLD 4000", 40, 144),
      t("Phone:", 40, 170),
      t("0400 000 000", 120, 170),
    ];
    expect(pdfToMatrix([docket(1), docket(2)])).toEqual([
      ["Order No", "Customer", "Delivery Address", "Suburb", "Postcode", "Phone"],
      ["INV-1", "Cafe 1", "1 Queen Street, Brisbane QLD 4000", "Brisbane", "4000", "0400 000 000"],
      ["INV-2", "Cafe 2", "2 Queen Street, Brisbane QLD 4000", "Brisbane", "4000", "0400 000 000"],
    ]);
  });
});

describe("pdfToMatrix — unreadable PDFs", () => {
  it("explains a scanned PDF", () => {
    expect(() => pdfToMatrix([[], []])).toThrow(PdfReadError);
    expect(() => pdfToMatrix([[]])).toThrow(/scan/);
  });

  it("explains a PDF without an order table", () => {
    expect(() => pdfToMatrix([[t("Just a letter about nothing in particular", 40, 40)]])).toThrow(/order table/);
  });
});

// The invoices Foodpac's old system prints (positions from a real one, details made up):
// letterhead top right, the customer as a heading over an empty BILL TO and a SHIP TO block
// whose address wraps over several lines, a label/value block on the right, and the bank
// details ("NAME: Foodpac Distribution") at the foot.
function invoice(heading: string, ship: string[], bill: string[] = []): PdfPage[] {
  const label = (s: string, y: number) => t(s, 535, y, 9);
  const value = (s: string, y: number) => ({ ...t(s, 0, y, 9), x: 877 - s.length * 4.5 });
  return [
    [
      t("FOODPAC DISTRIBUTION PTY LTD", 567, 55, 11),
      t("INVOICE", 750, 207, 22),
      t(heading, 49, 262, 15),
      t("BILL TO:", 47, 297, 9),
      ...bill.map((l, i) => t(l, 47, 314 + i * 17, 9)),
      t("SHIP TO:", 294, 297, 9),
      ...ship.map((l, i) => t(l, 294, 314 + i * 17, 9)),
      label("INVOICE #:", 301), value("INV002222", 301),
      label("DATE:", 320), value("Nov 11, 2026", 320),
      label("DATE DUE:", 339), value("Nov 25, 2026", 339),
      label("CUSTOMER INFO:", 431), value("distribution foodpac", 431),
      t("#", 47, 476, 9), t("ITEM", 72, 476, 9), t("PRICE", 342, 476, 9), t("QTY", 541, 476, 9),
      t("1", 47, 538, 9), t("Obento Sushi Rice 10KG", 72, 538, 9), t("16.00", 360, 538, 9), t("8.00", 548, 538, 9),
      t("NAME: Foodpac Distribution", 47, 982, 7), t("BSB: 014-269", 47, 990, 7), t("ACCOUNT: 803-095-111", 47, 998, 7),
      t("INV002222", 47, 1240, 9), t("Page 1 of 1", 787, 1240, 9),
    ],
  ];
}

describe("pdfToMatrix — invoices", () => {
  const read = (pages: PdfPage[]) => {
    const [h, row] = pdfToMatrix(pages);
    const m = guessMapping(h);
    const v = (k: keyof typeof m) => (m[k] === undefined ? undefined : row[m[k]!]);
    return { customer: v("customerName"), address: v("address"), suburb: v("suburb"), postcode: v("postcode"), notes: v("notes"), order: v("orderNumber"), date: v("deliveryDate") };
  };

  it("takes the customer from the heading, not the bank details or the sender", () => {
    const r = read(invoice("Shikii Sushi (Redbank)", ["Shop 3334, 1 Collingwood Dr,", "Redbank Plaza, Redbank QLD", "4301, Australia", "Redbank, 4301"]));
    expect(r.customer).toBe("Shikii Sushi (Redbank)");
    expect(r.order).toBe("INV002222");
    expect(r.date).toBeUndefined();
  });

  it("finds the heading over a tax number line, and leaves the invoice date out of the delivery date", () => {
    const pages = invoice("1st Care Community", ["1/17 LEAROYD RD, Acacia Ridge"], ["1/17 LEAROYD RD, Acacia Ridge"]);
    pages[0] = pages[0].map((x) => (x.str === "1st Care Community" ? { ...x, y: 270 } : x));
    pages[0].push(t("Tax Registration Number: ABN 55612123412", 49, 282, 9));
    const r = read(pages);
    expect(r).toMatchObject({ customer: "1st Care Community", address: "1/17 LEAROYD RD, Acacia Ridge", date: undefined });
  });

  it("keeps a whole address that wraps, and never takes a shop number for the postcode", () => {
    expect(read(invoice("Shikii Sushi (Redbank)", ["Shop 3334, 1 Collingwood Dr,", "Redbank Plaza, Redbank QLD", "4301, Australia", "Redbank, 4301"]))).toMatchObject({
      address: "Shop 3334, 1 Collingwood Dr, Redbank Plaza, Redbank QLD 4301",
      suburb: "Redbank",
      postcode: "4301",
    });
    expect(read(invoice("Sushi party (Middle park)", ["Metro Middle Park Shopping", "Centre, Kiosk 2/90 Horizon Dr,", "Middle Park QLD 4074", "Middle park, 4078"]))).toMatchObject({
      customer: "Sushi party (Middle park)",
      address: "Metro Middle Park Shopping Centre, Kiosk 2/90 Horizon Dr, Middle Park QLD 4074",
      postcode: "4074",
    });
    expect(read(invoice("Go N sushi (Plainland)", ["Plainland Plaza Shopping Centre, 3", "Gehrke Rd, Plainland QLD 4341,", "Australia", "Plainlands, 4341"])).address).toBe(
      "Plainland Plaza Shopping Centre, 3 Gehrke Rd, Plainland QLD 4341",
    );
  });

  it("puts directions for the driver into the notes, and keeps a customer that is a Pty Ltd", () => {
    expect(read(invoice("Sushi Guru (Moorooka)", ["WWS门口，Shopping Centre,", "SHOP 7/125 Beaudesert Rd,", "Moorooka QLD 4105", "Blair"]))).toMatchObject({
      address: "SHOP 7/125 Beaudesert Rd, Moorooka QLD 4105",
      notes: "WWS门口，Shopping Centre · Attn: Blair",
    });
    expect(read(invoice("Soraya Foods Pty Ltd", ["4/26 Felix St ，Brisbane City", "Brisbane, QLD, Australia, 4000", "Lindy"])).customer).toBe("Soraya Foods Pty Ltd");
  });

  it("reads the goods from the item table, up to the payment details", () => {
    const [h, row] = pdfToMatrix(invoice("Shikii Sushi (Redbank)", ["1 Collingwood Dr, Redbank QLD 4301"]));
    expect(row[h.indexOf("Goods")]).toBe("8 × Obento Sushi Rice 10KG");
  });

  it("delivers to the billing address when the ship-to block only names a person", () => {
    expect(read(invoice("13 Asian Supermarket (New Town)", ["sean"], ["475 Tor St, Newtown QLD 4350", "sean"]))).toMatchObject({
      address: "475 Tor St, Newtown QLD 4350",
      postcode: "4350",
      notes: "Attn: sean",
    });
  });
});

// INV002239 as the old system prints it (positions from the real one): a product photo before
// each name, the name wrapping over several lines, "GST(10%)" under each line's tax, and the
// sales order as a heading row inside the table.
function invoiceWithPhotos(): PdfPage[] {
  const label = (s: string, y: number) => t(s, 535, y, 9);
  const value = (s: string, y: number) => ({ ...t(s, 0, y, 9), x: 877 - s.length * 4.5 });
  const item = (n: string, y: number, name: string[], price: string, unit: string, qty: string, tax: string, amount: string) => [
    t(n, 47, y, 9),
    ...name.map((l, i) => t(l, 135, y + i * 16, 9)),
    t(price, 350, y, 9), t(unit, 407, y, 9), t(qty, 541, y, 9), t("--", 645, y, 9), t(tax, 735, y, 9), t("GST(10%)", 707, y + 16, 9), t(amount, 840, y, 9),
  ];
  return [
    [
      t("FOODPAC DISTRIBUTION PTY LTD", 567, 55, 11),
      t("INVOICE", 750, 207, 22),
      t("New Alley (Woolloongabba)", 49, 262, 15),
      t("BILL TO:", 47, 297, 9), t("joe zhou", 47, 331, 9),
      t("SHIP TO:", 294, 297, 9), t("Princess Plaza Shopping Centre", 294, 314, 9), t("Shop 4/14 Annerley Rd,", 294, 331, 9), t("Woolloongabba QLD 4102", 294, 348, 9),
      label("INVOICE #:", 301), value("INV002239", 301),
      label("DATE:", 320), value("Nov 12, 2026", 320),
      t("#", 47, 517, 9), t("ITEM", 72, 517, 9), t("PRICE", 345, 517, 9), t("UNIT", 448, 517, 9), t("QTY", 541, 517, 9), t("DISC.", 630, 517, 9), t("TAX", 726, 517, 9), t("AMOUNT (AUD)", 773, 517, 9),
      t("SALES ORDER SO002305", 58, 551, 9),
      ...item("1", 578, ["Fortune Pak round", "container 打包圆盒", "20oz (600ml)", "50pc*10pk/ctn"], "44.00", "CTN [10.00]", "1.00", "4.40", "44.00"),
      ...item("2", 657, ["Fortune Pak round", "container 打包圆盒 8oz", "(225ml) 50pc*20pk/ctn"], "2.67", "PKT [1.00]", "4.00", "1.07", "10.68"),
      t("TOTAL QUANTITY", 47, 720, 9), t("5.00", 540, 720, 9),
      t("Sub Total", 513, 751, 9), t("54.68", 850, 751, 9),
      t("GST (10%)", 515, 772, 9), t("5.47", 855, 772, 9),
      t("NAME: Foodpac Distribution", 47, 907, 7), t("BSB: 014-269", 47, 927, 7),
      t("INV002239", 47, 1240, 9), t("Page 1 of 1", 787, 1240, 9),
    ],
  ];
}

describe("pdfToMatrix — goods on an invoice with photos and wrapped names", () => {
  it("reads every line with its whole name, quantity and unit, as on the invoice", () => {
    const [h, row] = pdfToMatrix(invoiceWithPhotos());
    expect(row[h.indexOf("Goods")]).toBe(
      "1 × Fortune Pak round container 打包圆盒 20oz (600ml) 50pc*10pk/ctn · CTN\n4 × Fortune Pak round container 打包圆盒 8oz (225ml) 50pc*20pk/ctn · PKT",
    );
  });

  it("says where each line is printed, so its photo can be matched", () => {
    const a = goodsAnchors(invoiceWithPhotos());
    expect(a.map((g) => [g.page, Math.round(g.top), Math.round(g.bottom)])).toEqual([
      [0, 569, 626],
      [0, 648, 689],
    ]);
    expect(a[0].nameRight).toBeLessThan(345);
  });
});

describe("invoiceGoods — what an invoice shipped, for taking it off stock", () => {
  it("gives the invoice number, the customer and each line with the units in its unit", () => {
    expect(invoiceGoods(invoiceWithPhotos())).toEqual([
      {
        number: "INV002239",
        customer: "New Alley (Woolloongabba)",
        goods: [
          { name: "Fortune Pak round container 打包圆盒 20oz (600ml) 50pc*10pk/ctn", qty: 1, unit: "CTN", per: 10 },
          { name: "Fortune Pak round container 打包圆盒 8oz (225ml) 50pc*20pk/ctn", qty: 4, unit: "PKT", per: 1 },
        ],
      },
    ]);
  });

  it("finds a long unit that ran into the price, and reads a document with no ship-to", () => {
    const pages = invoiceWithPhotos();
    pages[0] = pages[0].filter((x) => !(x.str === "PKT [1.00]" || x.str === "2.67"));
    pages[0].push(t("6.56BOTTLE [1.00]", 330, 657, 9));
    pages[0] = pages[0].filter((x) => !/^(SHIP TO:|Princess|Shop 4|Woolloongabba QLD)/.test(x.str));
    const [inv] = invoiceGoods(pages);
    expect(inv.goods[1]).toMatchObject({ qty: 4, unit: "BOTTLE", per: 1 });
  });

  it("reads line 10 on, where the two-digit number runs into the name", () => {
    // As the old system prints them: "9" and "10" both at x=30, the name at x=46 (6pt after "10").
    const pages = invoiceWithPhotos();
    const at = (n: string, y: number, name: string, qty: string) => [
      { str: n, x: 30, y, w: n.length * 5, h: 9 },
      t(name, 46, y, 9), t("2.00", 350, y, 9), t("PKT [1.00]", 407, y, 9), t(qty, 541, y, 9),
    ];
    pages[0] = pages[0].filter((x) => !/^(TOTAL QUANTITY|5\.00|Sub Total|54\.68|GST \(10%\)|5\.47)$/.test(x.str));
    pages[0].push(...at("9", 700, "SW wooden spork 160mm", "8.00"), t("木头叉勺 100 pc*20pk/ctn", 46, 716, 9), ...at("10", 740, "XYW-05 sushi container", "3.00"), ...at("11", 770, "TOP CHOICE cup 35ml", "4.00"));
    pages[0].push(t("TOTAL QUANTITY", 47, 800, 9), t("Sub Total", 513, 830, 9));
    const goods = invoiceGoods(pages)[0].goods;
    expect(goods.slice(2).map((g) => [g.name, g.qty])).toEqual([
      ["SW wooden spork 160mm 木头叉勺 100 pc*20pk/ctn", 8],
      ["XYW-05 sushi container", 3],
      ["TOP CHOICE cup 35ml", 4],
    ]);
  });

  it("keeps the carton size out of the goods on an imported order", () => {
    expect(goodsAnchors(invoiceWithPhotos())[0]).not.toHaveProperty("per");
  });
});
