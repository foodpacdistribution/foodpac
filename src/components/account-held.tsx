import { Lock } from "lucide-react";
import { T } from "@/components/i18n";
import { HELD_MESSAGE } from "@/lib/holds";

/** For a customer whose account the office has locked, under the header of the shop and My account. */
export function AccountHeld({ phone, className = "max-w-5xl" }: { phone?: string | null; className?: string }) {
  return (
    <div role="status" className="no-print border-b border-red-200 bg-red-50">
      <p className={`mx-auto flex items-center gap-2 px-4 py-2.5 text-sm text-red-900 ${className}`}>
        <Lock className="size-4 shrink-0" />
        <span>
          <T>{HELD_MESSAGE}</T>{" "}
          {phone && (
            <a href={`tel:${phone.replace(/\s+/g, "")}`} className="font-semibold underline underline-offset-2">
              {phone}
            </a>
          )}
        </span>
      </p>
    </div>
  );
}
