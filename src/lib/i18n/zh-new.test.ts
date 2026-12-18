import { describe, expect, it } from "vitest";
import { translate } from ".";
import * as zh from "./zh";

describe("margins and new customers in Chinese", () => {
  it("translates the report's lines", () => {
    expect(translate(zh, "FP-1001 · 12 units · 23% margin")).toBe("FP-1001 · 12 件 · 毛利 23%");
    expect(translate(zh, " · $1,234.00 gross profit · 18% margin")).toBe(" · 毛利 $1,234.00 · 毛利率 18%");
    expect(translate(zh, "approved in 2 days (median)")).toBe("审批用时 2 天(中位数)");
    expect(translate(zh, "Margin {pct}%", { pct: 30 })).toBe("毛利 30%");
  });
});

describe("price match in Chinese", () => {
  it("translates the messages after saving and deciding", () => {
    expect(translate(zh, "Paper bowl 750ml: their price is now $20.90")).toBe("Paper bowl 750ml：专属价已改为 $20.90");
    expect(translate(zh, "Paper bowl 750ml: $1,019.50 sent to the office to approve")).toBe("Paper bowl 750ml：$1,019.50 已提交办公室审批");
    expect(translate(zh, "Approved: Cling wrap")).toBe("已批准：Cling wrap");
    expect(translate(zh, "3 products added to their list")).toBe("已将 3 个商品加入客户清单");
    expect(translate(zh, "They save {amount} each ({pct}%)", { amount: "$1.00", pct: 5 })).toBe("每件省 $1.00（5%）");
  });
});

describe("shipped invoices in Chinese", () => {
  it("translates the page and its messages", () => {
    expect(translate(zh, "Take off stock for {n} invoices", { n: 61 })).toBe("扣减 61 张发票的库存");
    expect(translate(zh, "Stock taken off for 61 invoices")).toBe("已扣减 61 张发票的库存");
    expect(translate(zh, "3 lines still need a product. Pick one or leave the line out.")).toBe("还有 3 行需要指定商品。请选择商品或不扣这一行。");
    expect(translate(zh, "Sold here by the carton, but the invoice has 3 PKT")).toBe("本系统按箱销售，但发票上是 3 PKT");
  });
});

describe("customer logins in Chinese", () => {
  it("translates the bulk login form and its message", () => {
    expect(translate(zh, "Create {n} logins", { n: 120 })).toBe("开通 120 个登录账号");
    expect(translate(zh, "Portal logins created for 120 customers")).toBe("已为 120 个客户开通登录账号");
  });
});

describe("carton prices in Chinese", () => {
  it("translates the carton price line and form", () => {
    expect(translate(zh, "{price} / carton of {n}", { price: "$98.00", n: 20 })).toBe("$98.00 / 箱（20）");
    expect(translate(zh, "Carton price, ex GST ($, optional)")).toBe("整箱价，不含GST（$，选填）");
  });
});

describe("selling by the carton or the pack, in Chinese", () => {
  it("says what the stock became either way", () => {
    expect(translate(zh, "Sold by the whole carton now: 6 cartons in stock")).toBe("已改为只按整箱卖：库存 6 箱");
    expect(translate(zh, "Sold by the roll now: 180 roll in stock")).toBe("已改为按 roll 卖：库存 180 roll");
  });
});

describe("the on-site card payment page in Chinese", () => {
  it("translates the notes and the carton line", () => {
    expect(translate(zh, "Your items are held for 30 minutes while you pay.")).toBe("付款期间为您保留商品 30 分钟。");
    expect(translate(zh, "{n} × carton ({units} {unit})", { n: 2, units: 40, unit: "packet" })).toBe("2 箱（40 packet）");
  });
});

describe("shipping, invoices and paying first in Chinese", () => {
  it("translates the new labels and messages", () => {
    expect(translate(zh, "Shipped")).toBe("已发货");
    expect(translate(zh, "Not shipped")).toBe("待发货");
    expect(translate(zh, "3 orders marked shipped")).toBe("已将 3 个订单标记为已发货");
    expect(translate(zh, "1 order marked delivered")).toBe("已将 1 个订单标记为已送达");
    expect(translate(zh, "Must pay before ordering")).toBe("必须先付款才能下单");
    expect(translate(zh, "Batch download ({n} PDFs)", { n: 12 })).toBe("批量下载（12 个 PDF）");
  });
});

describe("sales and the sales report in Chinese", () => {
  it("names the menu and translates the report's new lines", () => {
    expect(translate(zh, "Sales")).toBe("销售");
    expect(translate(zh, "Sales value")).toBe("销售额");
    expect(translate(zh, "This customer has 2 shop orders. Delete those in Sales first, or turn off Active to hide the customer.")).toBe("此客户有 2 个商城订单。请先在「销售」中删除，或关闭“启用”以隐藏此客户。");
    expect(translate(zh, "{n} invoice", { n: 1 })).toBe("1 张发票");
    expect(translate(zh, "last {date}", { date: "5 Dec" })).toBe("最近 5 Dec");
  });
});

describe("back orders in Chinese", () => {
  it("translates the status, tabs and messages", () => {
    expect(translate(zh, "Waiting for delivery")).toBe("等待发货");
    expect(translate(zh, "Back orders (3)")).toBe("欠货单 (3)");
    expect(translate(zh, "Waiting goods moved to back order FP-10057")).toBe("等库存的货已拆到欠货单 FP-10057");
    expect(translate(zh, "FP-10057 goes out Tue, 8 Dec with its tax invoice")).toBe("FP-10057 将于 12月8日 周二 发货，并开出税务发票");
    expect(translate(zh, "FP-10057 goes out Tue, 8 Dec with its tax invoice · still waiting: back order FP-10060")).toBe("FP-10057 将于 12月8日 周二 发货，并开出税务发票 · 仍在等货：欠货单 FP-10060");
    expect(translate(zh, "2 orders marked shipped · waiting goods moved to back order FP-10057 (from FP-10054)")).toBe("已将 2 个订单标记为已发货 · 等库存的货已拆到欠货单 FP-10057 (from FP-10054)");
    expect(translate(zh, "1 order marked shipped")).toBe("已将 1 个订单标记为已发货");
  });
});

describe("batch download in Chinese", () => {
  it("names the button by how many are ticked", () => {
    expect(translate(zh, "Batch download")).toBe("批量下载");
    expect(translate(zh, "Batch download ({n} PDFs)", { n: 27 })).toBe("批量下载（27 个 PDF）");
    expect(translate(zh, "Tick the invoices to download first.")).toBe("请先勾选要下载的发票。");
  });
  it("translates the SO / INV, invoice date and split messages", () => {
    expect(translate(zh, "Invoice INV-10034 emailed to a@b.test")).toBe("发票 INV-10034 已发送至 a@b.test");
    expect(translate(zh, "Invoice date set to 5 Dec 2026")).toBe("发票日期已改为 2026年12月5日");
    expect(translate(zh, "Split off to back order SO-10057 with $14.00 of what was paid. It's invoiced when it's sent.")).toBe("已拆到欠货单 SO-10057，已付款中的 $14.00 随货转过去。发货时再开发票。");
    expect(translate(zh, "Partly delivered")).toBe("部分配送");
  });
});

describe("pack sizes in Chinese", () => {
  it("translates the usual carton wording and leaves anything else as typed", async () => {
    const { translatePack } = await import(".");
    expect(translatePack(zh, "12 packets / carton")).toBe("12 包/箱");
    expect(translatePack(zh, "6 sleeves / carton")).toBe("6 条/箱");
    expect(translatePack(zh, "4 bottles / carton")).toBe("4 瓶/箱");
    expect(translatePack(zh, "10pkt/ctn")).toBe("10 包/箱");
    expect(translatePack(zh, "20sleeves/ctn")).toBe("20 条/箱");
    expect(translatePack(zh, "6 rolls/ carton")).toBe("6 卷/箱");
    expect(translatePack(zh, "500 pcs / carton")).toBe("500 个/箱");
    expect(translatePack(zh, "8 per carton")).toBe("每箱 8");
    expect(translatePack(zh, "1roll*10 packets / carton")).toBe("1roll*10 packets / carton");
    expect(translatePack(zh, "30cm x 100m")).toBe("30cm x 100m");
    expect(translatePack(null, "12 packets / carton")).toBe("12 packets / carton");
  });
});

describe("categories in Chinese", () => {
  it("translates the messages after saving and deleting", () => {
    expect(translate(zh, "Category saved · 12 products moved to the new name")).toBe("分类已保存 · 12 个商品已移到新名称下");
    expect(translate(zh, "“Bubble tea” deleted · 3 products moved")).toBe("“Bubble tea”已删除 · 已移动 3 个商品");
    expect(translate(zh, "There's already a category called “Frozen food”.")).toBe("已经有名为“Frozen food”的分类。");
    expect(translate(zh, "“Cups & lids” has 1 product. Choose a category to move them to.")).toBe("“Cups & lids”中有 1 个商品。请选择要移入的分类。");
  });
});

describe("minimum order in Chinese", () => {
  it("translates the cart's minimum order lines", () => {
    expect(translate(zh, "Add {more} more to reach the {min} minimum order", { more: "$20.00", min: "$150.00" })).toBe("最低起订 $150.00，还差 $20.00");
    expect(translate(zh, "Minimum order {amount} before GST", { amount: "$150.00" })).toBe("最低起订 $150.00(不含 GST)");
    expect(translate(zh, "Add {more} more to check out", { more: "$20.00" })).toBe("再买 $20.00 即可结账");
  });
});

describe("shop hours and the right shop, in Chinese", () => {
  it("translates the driver's and planner's lines", () => {
    expect(translate(zh, "Open {from}–{to} today", { from: "7:00", to: "15:00" })).toBe("今天营业 7:00–15:00");
    expect(translate(zh, "Your phone is {d} from {shop}. Check you're at the right shop before handing over.", { d: "1.2 km", shop: "Gong Cha" })).toBe("你的手机距离 Gong Cha 有 1.2 km。交货前请确认是这家店。");
    expect(translate(zh, "Google Maps didn't answer: quota exceeded")).toBe("Google 地图没有响应：quota exceeded");
    expect(translate(zh, "Free street parking")).toBe("路边免费停车");
  });
});

describe("months in Chinese", () => {
  it("translates a month with its year, and nothing that only starts like one", () => {
    for (const [en, cn] of [["Dec 2026", "2026年12月"], ["June 2026", "2026年6月"], ["Sept 2026", "2026年9月"], ["May 2026", "2026年5月"]]) expect(translate(zh, en)).toBe(cn);
    for (const name of ["Marcus", "Jan", "Mark 2026", "Decor 2026"]) expect(translate(zh, name)).toBe(name);
  });
});
