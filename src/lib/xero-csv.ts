import { GST_RATE } from "./money";
import { toCsv } from "./product-import";

// The file Xero imports sales invoices from (Business → Invoices → Import), in the columns of
// Xero's own template. Xero works the GST out again itself, rounded on each line, so an invoice
// goes over as at most two lines, everything with GST and everything without: that rounds the way
// we do (on the whole taxable amount), and the totals can't differ by a cent.

export const XERO_HEADERS = [
  "*ContactName", "EmailAddress", "POAddressLine1", "POAddressLine2", "POAddressLine3", "POAddressLine4", "POCity", "PORegion", "POPostalCode", "POCountry",
  "*InvoiceNumber", "Reference", "*InvoiceDate", "*DueDate", "InventoryItemCode", "*Description", "*Quantity", "*UnitAmount", "Discount", "*AccountCode", "*TaxType",
  "TrackingName1", "TrackingOption1", "TrackingName2", "TrackingOption2", "Currency", "BrandingTheme",
];

/** The names of the Australian tax rates in Xero. */
export const XERO_TAX = { gst: "GST on Income", free: "GST Free Income" } as const;

export type XeroInvoice = {
  number: string;
  contact: string;
  email: string | null;
  /** YYYY-MM-DD, in the business's timezone. */
  issued: string;
  due: string | null;
  taxableCents: number;
  freeCents: number;
  gstCents: number;
  totalCents: number;
  creditCents: number;
};

/** Why an invoice can't go to Xero as it is: its GST isn't 10% of its taxable lines, so Xero would make a different total. */
export function xeroBlocker(i: XeroInvoice) {
  if (i.taxableCents < 0 || i.freeCents < 0 || i.taxableCents + i.freeCents <= 0) return "It has no amount.";
  if (Math.round(i.taxableCents * GST_RATE) !== i.gstCents || i.taxableCents + i.freeCents + i.gstCents !== i.totalCents) return "Its GST or total doesn't add up from its lines.";
  return null;
}

const date = (d: string) => d.split("-").reverse().join("/");
const oneLine = (s: string) => s.replace(/\s+/g, " ").trim();

export function xeroCsv(invoices: XeroInvoice[], account: string) {
  const rows = invoices.flatMap((i) => {
    const line = (what: string, cents: number, tax: string) =>
      XERO_HEADERS.map((h) => {
        switch (h) {
          case "*ContactName": return oneLine(i.contact);
          case "EmailAddress": return i.email ?? "";
          case "*InvoiceNumber": return i.number;
          // Store credit isn't in the invoice: the bookkeeper allocates it in Xero.
          case "Reference": return i.creditCents > 0 ? `Store credit used ${(i.creditCents / 100).toFixed(2)}` : "";
          case "*InvoiceDate": return date(i.issued);
          case "*DueDate": return date(i.due ?? i.issued);
          case "*Description": return what;
          case "*Quantity": return "1";
          case "*UnitAmount": return (cents / 100).toFixed(2);
          case "*AccountCode": return account;
          case "*TaxType": return tax;
          case "Currency": return "AUD";
          default: return "";
        }
      });
    return [
      ...(i.taxableCents > 0 ? [line(`Goods and delivery, invoice ${i.number}`, i.taxableCents, XERO_TAX.gst)] : []),
      ...(i.freeCents > 0 ? [line(`GST free goods, invoice ${i.number}`, i.freeCents, XERO_TAX.free)] : []),
    ];
  });
  // Without the byte-order mark toCsv adds for Excel: Xero would read it as part of the first heading.
  return toCsv([XERO_HEADERS, ...rows]).replace(/^﻿/, "");
}
