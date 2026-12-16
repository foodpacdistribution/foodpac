"use client";

import { History, LocateFixed, MapPinOff, Store } from "lucide-react";
import { useActionState, useEffect, useState } from "react";
import { FormError, SubmitButton } from "@/components/client-ui";
import { cx, Field, inputCls, Spinner } from "@/components/ui";
import type { ActionResult } from "@/lib/action";
import { FAILURE_REASONS } from "@/lib/orders";
import { distanceM } from "@/lib/shop-hours";
import { PhotoCapture, SignaturePad } from "./proof-inputs";
import { useBestFix } from "./use-location-sharing";
import { useT } from "@/components/i18n";

type Action<T> = (prev: unknown, form: FormData) => Promise<ActionResult<T>>;

/** The shop and its goods, repeated on the confirm sheet. `at`: the shop and its parking spot. */
export type Handover = { shop: string; address: string; at: { lat: number; lng: number }[]; items: { qty: string; name: string }[] };

/** Further than this (past the GPS error) from the shop and its parking: likely the wrong shop. */
const FAR_FROM_SHOP_M = 250;

/**
 * "Delivered" / "Couldn't deliver" sheet shared by the driver app and Quick route: photo,
 * signature and receiver's name, or what went wrong, plus the phone's location at that moment.
 */
export function OutcomeForm<T>({
  kind,
  action,
  fields,
  onDone,
  requirePhoto = false,
  requireSignature = false,
  proofRequired = false,
  reference = "",
  save,
  late = false,
  handover,
}: {
  kind: "delivered" | "failed";
  /** Sends the result now (Quick route). Not used with `save`. */
  action?: Action<T>;
  /** Hidden values identifying the stop. */
  fields: Record<string, string>;
  onDone: (data: T | undefined) => void;
  requirePhoto?: boolean;
  requireSignature?: boolean;
  /** A photo or a signature must come with every delivery. */
  proofRequired?: boolean;
  reference?: string;
  /**
   * Keep the result on the phone instead of sending it now (it uploads by itself once there's
   * signal). Used by the driver app, so a customer never has to sign twice.
   */
  save?: (form: FormData) => Promise<void>;
  /**
   * Entered after the delivery (the day after, or by the office): the signature comes from the
   * album, and the phone's location isn't recorded, as it says nothing about the delivery.
   */
  late?: boolean;
  /**
   * Who the goods are for, shown again before confirming so the right goods go to the right shop.
   * With the phone's location clearly elsewhere, the driver has to say they're at the right shop.
   */
  handover?: Handover;
}) {
  const tr = useT();
  const [state, submit] = useActionState<ActionResult<T> | undefined, FormData>(
    save
      ? async (_prev, fd) => {
          try {
            await save(fd);
            return { ok: true };
          } catch {
            return { ok: false, error: "Couldn't save it on this phone. Try again." };
          }
        }
      : action!,
    undefined,
  );
  const [photo, setPhoto] = useState<File | null>(null);
  const [signature, setSignature] = useState<File | null>(null);
  const [recipient, setRecipient] = useState("");
  const [reason, setReason] = useState("");
  const fix = useBestFix(!late);
  const [rightShop, setRightShop] = useState(false);
  // How far the phone is from the shop (or its parking spot), once the location is good enough to say.
  const away =
    handover && fix && fix.accuracy <= 150 && handover.at.length
      ? Math.min(...handover.at.map((p) => distanceM(p, fix))) - fix.accuracy
      : null;
  const farAway = kind === "delivered" && !late && away !== null && away > FAR_FROM_SHOP_M;
  useEffect(() => {
    if (state?.ok) onDone(state.data);
  }, [state, onDone]);

  // What still stops the driver confirming, said next to the button instead of a silent grey one.
  const missing =
    kind === "delivered"
      ? farAway && !rightShop
        ? "Tick that you're at the right shop."
        : requirePhoto && !photo
        ? "Take a delivery photo."
        : requireSignature && !signature
          ? "Get the customer's signature."
          : (proofRequired || late) && !photo && !signature
            ? late
              ? "Add the signature photo or a delivery photo."
              : "Take a photo or get a signature to confirm the delivery."
            : null
      : !reason
        ? "Choose what happened."
        : null;

  return (
    <form
      action={(fd) => {
        // Images live in component state (resized / drawn), so attach them here.
        if (photo) fd.set("photo", photo);
        if (signature) fd.set("signature", signature);
        if (fix) {
          fd.set("lat", String(fix.lat));
          fd.set("lng", String(fix.lng));
          fd.set("accuracy", String(fix.accuracy));
        }
        return submit(fd);
      }}
      className="space-y-4"
    >
      {Object.entries(fields).map(([name, value]) => (
        <input key={name} type="hidden" name={name} value={value} />
      ))}
      {kind === "delivered" && handover && (
        <div className="rounded-xl bg-slate-900 px-3.5 py-3 text-white">
          <p className="text-[11px] font-medium uppercase tracking-wider text-slate-400">{tr("Handing over to")}</p>
          <p className="mt-0.5 flex items-center gap-1.5 text-lg font-semibold leading-snug">
            <Store className="size-4 shrink-0 text-slate-400" />
            {handover.shop}
          </p>
          <p className="text-xs text-slate-300">{handover.address}</p>
          {handover.items.length > 0 && (
            <ul className="mt-2 space-y-0.5 border-t border-white/15 pt-2 text-sm">
              {handover.items.slice(0, 8).map((i, k) => (
                <li key={k} className="flex gap-2">
                  <span className="w-16 shrink-0 text-right font-semibold tabular-nums">{i.qty}</span>
                  <span className="min-w-0 text-slate-100">{i.name}</span>
                </li>
              ))}
              {handover.items.length > 8 && <li className="pl-[4.5rem] text-xs text-slate-400">{tr("and {n} more", { n: handover.items.length - 8 })}</li>}
            </ul>
          )}
        </div>
      )}
      {farAway && (
        <div className="space-y-2 rounded-xl bg-red-50 px-3.5 py-3 text-sm text-red-900 ring-1 ring-red-200">
          <p className="flex items-start gap-2 font-medium">
            <MapPinOff className="mt-0.5 size-4 shrink-0" />
            {tr("Your phone is {d} from {shop}. Check you're at the right shop before handing over.", {
              d: away! >= 1000 ? `${(away! / 1000).toFixed(1)} km` : `${Math.round(away! / 10) * 10} m`,
              shop: handover!.shop,
            })}
          </p>
          <label className="flex items-center gap-2">
            <input type="checkbox" className="size-5 accent-red-600" checked={rightShop} onChange={(e) => setRightShop(e.target.checked)} /> {tr("I'm at the right shop")}
          </label>
        </div>
      )}
      {kind === "delivered" ? (
        <>
          <PhotoCapture value={photo} onChange={setPhoto} required={requirePhoto} />
          {/* The signature is enough; a name is only kept if the driver chooses to add one. */}
          <Field label={tr("Received by (optional)")}>
            <input
              name="recipient"
              value={recipient}
              onChange={(e) => setRecipient(e.target.value)}
              autoComplete="off"
              className={cx(inputCls, "h-11 text-base")}
            />
          </Field>
          <SignaturePad
            onChange={setSignature}
            albumOnly={late}
            required={requireSignature}
            signer={recipient}
            reference={reference}
            accuracyM={fix ? fix.accuracy : null}
          />
        </>
      ) : (
        <>
          <fieldset className="grid grid-cols-2 gap-2">
            <legend className="mb-1.5 text-xs font-medium text-slate-600">{tr("What happened?")} *</legend>
            {FAILURE_REASONS.map((r) => (
              <label key={r} className="flex items-center gap-2 rounded-lg border border-line px-3 py-2.5 text-sm has-[:checked]:border-red-400 has-[:checked]:bg-red-50">
                <input type="radio" name="reason" value={r} required checked={reason === r} onChange={() => setReason(r)} />
                {tr(r)}
              </label>
            ))}
          </fieldset>
          <PhotoCapture value={photo} onChange={setPhoto} />
        </>
      )}
      <Field label={tr(reason === "Other" ? "Note *" : "Note (optional)")}>
        <textarea
          name="note"
          rows={2}
          required={kind === "failed" && reason === "Other"}
          placeholder={kind === "failed" && reason === "Other" ? tr("What happened?") : undefined}
          className={cx(inputCls, "h-auto py-2 text-base")}
        />
      </Field>
      {late ? (
        <p className="flex items-start gap-1.5 rounded-lg bg-blue-50 px-3 py-2 text-xs text-blue-900">
          <History className="mt-px size-3.5 shrink-0" />
          {tr("Confirming after the delivery: add the customer's signature photo (or a delivery photo). The location isn't recorded.")}
        </p>
      ) : (
        <p className={cx("flex items-center gap-1.5 text-xs", fix && fix.accuracy <= 30 ? "text-emerald-700" : "text-slate-500")}>
          {fix ? <LocateFixed className="size-3.5" /> : <Spinner className="size-3" />}
          {fix ? tr("Location recorded with this delivery · ±{m} m", { m: Math.round(fix.accuracy) }) : tr("Getting your exact location…")}
        </p>
      )}
      <FormError message={state && !state.ok ? state.error : null} />
      {missing && <p className="text-center text-xs font-medium text-amber-700">{tr(missing)}</p>}
      <SubmitButton disabled={!!missing} variant={kind === "delivered" ? "success" : "primary"} size="lg" className="w-full rounded-xl" pendingText={tr(save ? "Saving…" : "Uploading…")}>
        {kind === "delivered" ? tr("Confirm delivered") : tr("Report problem")}
      </SubmitButton>
    </form>
  );
}
