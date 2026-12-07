"use client";

import { createContext, use, useCallback, useMemo } from "react";
import { type Dictionary, type Locale, loadZh, translate, translatePack, withExtra } from "@/lib/i18n";

const LocaleContext = createContext<{ locale: Locale; dict: Dictionary | null }>({ locale: "en", dict: null });

export function I18nProvider({ locale, extra, children }: { locale: Locale; extra?: Record<string, string>; children: React.ReactNode }) {
  // Only 中文 pages wait for the dictionary; English ones never load it.
  const base = locale === "zh" ? use(loadZh()) : null;
  // Category names and descriptions from the back office go on top.
  const dict = useMemo(() => (base ? withExtra(base, extra) : null), [base, extra]);
  const value = useMemo(() => ({ locale, dict }), [locale, dict]);
  return <LocaleContext value={value}>{children}</LocaleContext>;
}

export function useLocale() {
  return use(LocaleContext).locale;
}

/** `const t = useT(); t("Save")` in client components. */
export function useT() {
  const { dict } = use(LocaleContext);
  // The same function until the language changes, so lists that use it aren't rebuilt for nothing.
  return useCallback((text: string, vars?: Record<string, string | number>) => translate(dict, text, vars), [dict]);
}

/** `<T>Save</T>`: translated text that works inside server and client components alike. */
export function T({ children, vars }: { children: string; vars?: Record<string, string | number> }) {
  return translate(use(LocaleContext).dict, children, vars);
}

/** `const pack = usePack(); pack(p.packSize)`: a product's pack size in the visitor's language. */
export function usePack() {
  const { dict } = use(LocaleContext);
  return useCallback((text: string) => translatePack(dict, text), [dict]);
}

/** `<Pack>{p.packSize}</Pack>`: a pack size in server and client components alike. */
export function Pack({ children }: { children: string }) {
  return translatePack(use(LocaleContext).dict, children);
}

/** Translates its content when it's plain text (a label from a list, a formatted date…), else shows it as is. */
export function Tx({ children }: { children?: React.ReactNode }) {
  const { dict } = use(LocaleContext);
  return typeof children === "string" ? translate(dict, children) : children;
}
