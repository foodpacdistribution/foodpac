// What a text message says and how long it is. No server code here: the form counts as you type.

/** Longest message the office can write, before the name and the opt-out line. */
export const MAX_SMS_BODY = 480;

/**
 * The first Australian mobile in what someone typed ("0412 345 678", "+61 412…", "07 3341 0520 /
 * 0412 345 678"), as +614…; null when there's none (a landline can't get texts).
 */
export function auMobile(raw: string | null | undefined): string | null {
  const m = /(?<!\d)(?:\+?\s*61[\s-]*(?:\(0\)|0)?|0)[\s-]*(4(?:[\s-]*\d){8})(?!\d)/.exec(String(raw ?? ""));
  return m ? `+61${m[1].replace(/\D/g, "")}` : null;
}

/** +61412345678 → 0412 345 678. */
export const showMobile = (e164: string) => e164.replace(/^\+61(4\d\d)(\d{3})(\d{3})$/, "0$1 $2 $3");

// The phone network's own alphabet. A single character outside it (Chinese, an emoji) makes the
// whole message cost more: 70 characters a part instead of 160.
const GSM = new Set("@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !\"#¤%&'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà");
const GSM_EXTENDED = new Set("^{}\\[~]|€\f");

/** How many parts a message is sent (and charged) as. */
export function smsSegments(text: string): { parts: number; chars: number; unicode: boolean } {
  let units = 0;
  let unicode = false;
  for (const ch of text) {
    if (GSM.has(ch)) units += 1;
    else if (GSM_EXTENDED.has(ch)) units += 2;
    else {
      unicode = true;
      break;
    }
  }
  if (unicode) units = text.length;
  const [one, many] = unicode ? [70, 67] : [160, 153];
  return { parts: units === 0 ? 0 : units <= one ? 1 : Math.ceil(units / many), chars: units, unicode };
}

/** Curly quotes and dashes from a phone or Word as plain ones, which the network's alphabet has. */
const plain = (s: string) => s.replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[–—]/g, "-").replace(/…/g, "...").replace(/\u00a0/g, " ");

export type SmsParts = {
  body: string;
  name: string;
  code: string;
  /** Added on its own line (the order page). */
  link?: string | null;
  /** How they say no more: reply to a number, or a link when the sender can't be replied to. */
  optOut: { kind: "reply" } | { kind: "link"; url: string };
  /** The opt-out line in Chinese; left out, it follows the message. */
  zh?: boolean;
};

/**
 * The whole message: who it's from, what the office wrote ({name} and {code} filled in), the link,
 * and how to stop. Australia's Spam Act wants the sender and the way out in every one.
 */
export function composeSms(p: SmsParts) {
  const body = plain(p.body.trim()).replaceAll("{name}", plain(p.name)).replaceAll("{code}", p.code);
  const from = /foodpac/i.test(p.body) ? "" : "Foodpac: ";
  const zh = p.zh ?? /[\u4e00-\u9fff]/.test(p.body);
  const stop = p.optOut.kind === "reply" ? (zh ? "回复STOP退订" : "Reply STOP to opt out") : zh ? `退订 ${p.optOut.url}` : `Opt out ${p.optOut.url}`;
  return [`${from}${body}`, p.link, stop].filter(Boolean).join("\n");
}

const STOP = new Set(["stop", "stopall", "unsubscribe", "cancel", "end", "quit", "optout", "revoke", "退订", "停止"]);
const START = new Set(["start", "unstop"]);

/** What a reply asks for: no more texts, texts again, or something for a person to read. */
export function replyKind(text: string): "stop" | "start" | "other" {
  const t = text.trim().toLowerCase().replace(/[.!。！"'“”\s-]+/g, "");
  return STOP.has(t) || /^(stop\b|退订)/.test(text.trim().toLowerCase()) ? "stop" : START.has(t) ? "start" : "other";
}
