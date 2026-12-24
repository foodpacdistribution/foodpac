import { ArrowLeft } from "lucide-react";
import { translatedTitle } from "@/lib/i18n/server";
import Link from "@/components/link";
import { Suspense } from "react";
import { Logo } from "@/components/brand";
import { LanguageSwitch } from "@/components/language-switch";
import { databaseUrl } from "@/lib/db/url";
import { LoginBody, LoginBodyFromUrl } from "./login-body";
import { LoginPhotos, LoginPhotosPlaceholder } from "./login-photos";
import { T } from "@/components/i18n";

// A sign-in form has nothing to show in search results.
export const generateMetadata = translatedTitle("Sign in", { robots: { index: false, follow: true } });

/**
 * The form, and on wide screens a panel beside it in the look of the home page's opening: light,
 * with real products. Written for customers, who are most of the people signing in here.
 */
export default function LoginPage() {
  const demo = !databaseUrl();

  return (
    <main className="shop grid min-h-dvh bg-cream text-leaf-950 lg:grid-cols-[1.05fr_1fr]">
      <section className="hidden border-r border-leaf-950/10 bg-white p-12 lg:flex lg:flex-col">
        <Link href="/" className="self-start" aria-label="Foodpac Distribution home">
          <Logo className="h-12" priority />
        </Link>
        <div className="mx-auto flex w-full max-w-[29rem] flex-1 flex-col justify-center py-10">
          <h2 className="font-display text-4xl leading-[1.08] font-semibold tracking-[-0.025em] text-balance">
            <T>{"Your prices and your orders, in one place."}</T>
          </h2>
          <p className="mt-4 mb-9 leading-relaxed text-leaf-900/70">
            <T>{"Order at your account prices, buy your usual again, and find your invoices whenever you need them."}</T>
          </p>
          {/* Sent after the form, which never waits for them. */}
          <Suspense fallback={<LoginPhotosPlaceholder />}>
            <LoginPhotos />
          </Suspense>
        </div>
      </section>

      <section className="flex flex-col px-4 py-6 sm:px-10">
        <div className="flex items-center justify-between">
          <Link href="/" className="inline-flex items-center gap-1.5 text-sm text-leaf-900/60 hover:text-leaf-900">
            <ArrowLeft className="size-4" /> {" "}<T>{"Back to the shop"}</T></Link>
          <LanguageSwitch />
        </div>
        <div className="mx-auto flex w-full max-w-sm flex-1 flex-col justify-center py-10">
          <Link href="/" className="mb-8 self-start lg:hidden" aria-label="Foodpac Distribution home">
            <Logo className="h-11" />
          </Link>
          <h1 className="font-display text-3xl font-semibold tracking-tight"><T>{"Welcome back"}</T></h1>
          <Suspense fallback={<LoginBody demo={demo} />}>
            <LoginBodyFromUrl demo={demo} />
          </Suspense>
        </div>
        <p className="text-center text-xs text-leaf-900/55"><T>{"Staff and drivers use the login they were given by Foodpac."}</T></p>
      </section>
    </main>
  );
}
