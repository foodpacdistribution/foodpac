"use client";

import { useState } from "react";
import { useT } from "@/components/i18n";
import { NO_ADS_COOKIE } from "@/lib/google-ads";

/** The privacy page's switch: Google Ads measuring on or off for this browser (the no-ads cookie). */
export function AdsSwitch({ off: wasOff }: { off: boolean }) {
  const tr = useT();
  const [off, setOff] = useState(wasOff);
  const toggle = () => {
    const next = !off;
    document.cookie = next ? `${NO_ADS_COOKIE}=1; max-age=${365 * 86400}; path=/; SameSite=Lax; Secure` : `${NO_ADS_COOKIE}=; max-age=0; path=/; SameSite=Lax; Secure`;
    setOff(next);
    // A tag already running stops only with a fresh page.
    if (next) window.location.reload();
  };
  return (
    <div className="mt-4 flex flex-wrap items-center gap-3 rounded-lg bg-white p-4 ring-1 ring-leaf-950/10">
      <p className="flex-1 text-sm text-leaf-900/80">{off ? tr("Google Ads measuring is off in this browser.") : tr("Google Ads measuring is on in this browser.")}</p>
      <button type="button" onClick={toggle} className="h-10 rounded-md bg-leaf-800 px-4 text-sm font-semibold text-white hover:bg-leaf-900">
        {off ? tr("Turn it back on") : tr("Turn it off")}
      </button>
    </div>
  );
}
