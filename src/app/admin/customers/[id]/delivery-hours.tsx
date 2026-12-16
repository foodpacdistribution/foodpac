"use client";

import { Car, Clock, ExternalLink, MapPin, Pencil, RefreshCcw, Search, TriangleAlert } from "lucide-react";
import { useState, useTransition } from "react";
import { checkShopOnGoogle, chooseShopListing, type ListingChoice, saveParkingNote, saveShopHours, searchShopListings } from "@/app/actions/shop-hours";
import { FormError, Modal, Toast, type ToastMessage } from "@/components/client-ui";
import { useT } from "@/components/i18n";
import { btn, Card, CardHeader, cx, Field, inputCls, Spinner } from "@/components/ui";
import { mainSpan, PARKING_LABEL, type HoursPeriod, type HoursSource } from "@/lib/shop-hours";
import { formatMinutesClock, inputToMinutes, minutesToInput } from "@/lib/time";

export type DeliveryHoursValue = {
  hoursSource: HoursSource;
  hours: HoursPeriod[] | null;
  alwaysOpen: boolean;
  hoursCheckedAt: string | null;
  placeName: string | null;
  mapsUrl: string | null;
  businessStatus: string | null;
  parking: string[] | null;
  parkingNote: string | null;
  parkingAt: { lat: number; lng: number } | null;
};

const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

/** "7:00am–3:00pm", several spans joined, or "Closed". */
function dayText(hours: HoursPeriod[], day: number, tr: (s: string) => string) {
  const spans = hours.filter((p) => p.day === day).sort((a, b) => a.open - b.open);
  if (!spans.length) return tr("Closed");
  return spans.map((p) => `${tr(formatMinutesClock(p.open))}–${tr(formatMinutesClock(p.close % 1440))}`).join(", ");
}

/**
 * When the shop can take a delivery and where to park, on the customer page. The route planner
 * makes sure the van arrives in these hours; the driver sees the parking at the stop.
 */
export function DeliveryHours({ customerId, value, canEdit, googleReady, located }: { customerId: string; value: DeliveryHoursValue; canEdit: boolean; googleReady: boolean; located: boolean }) {
  const tr = useT();
  const [modal, setModal] = useState<null | "hours" | "find" | "parking">(null);
  const [toast, setToast] = useState<ToastMessage | null>(null);
  const [pending, start] = useTransition();
  const say = (r: { ok: boolean; message?: string; error?: string }) => setToast((t) => ({ id: (t?.id ?? 0) + 1, text: (r.ok ? r.message : r.error) ?? "Saved", tone: r.ok ? "ok" : "warn" }));
  const v = value;
  const closedForGood = v.businessStatus === "CLOSED_PERMANENTLY";
  const closedForNow = v.businessStatus === "CLOSED_TEMPORARILY";

  const source =
    v.hoursSource === "off"
      ? tr("Not used: deliver any time")
      : v.hoursSource === "manual"
        ? tr("Set by hand")
        : v.placeName
          ? tr("From Google Maps · {name}", { name: v.placeName })
          : v.hoursCheckedAt
            ? tr("Not found on Google Maps")
            : tr("Not looked up yet: done when its orders are planned");

  return (
    <Card>
      <CardHeader
        title={tr("Delivery hours & parking")}
        subtitle={source}
        action={
          canEdit ? (
            <button type="button" className={btn("ghost", "icon")} onClick={() => setModal("hours")} aria-label={tr("Edit delivery hours")}>
              <Pencil className="size-3.5" />
            </button>
          ) : undefined
        }
      />
      <div className="space-y-3 px-4 py-3 text-sm">
        {(closedForGood || closedForNow) && (
          <p className="flex items-start gap-2 rounded-lg bg-red-50 px-3 py-2 text-red-800 ring-1 ring-red-200">
            <TriangleAlert className="mt-0.5 size-4 shrink-0" />
            {tr(closedForGood ? "Google Maps says this shop has closed for good." : "Google Maps says this shop is closed for now.")}
          </p>
        )}
        {v.hoursSource !== "off" &&
          (v.alwaysOpen && v.hoursSource === "google" ? (
            <p className="flex items-center gap-2 text-slate-700">
              <Clock className="size-4 text-slate-400" />
              {tr("Open 24 hours")}
            </p>
          ) : v.hours ? (
            <dl className="grid grid-cols-[3rem_1fr] gap-x-2 gap-y-1">
              {DAYS.map((d, i) => (
                <div key={d} className="contents">
                  <dt className="text-slate-500">{tr(d)}</dt>
                  <dd className={cx("tabular-nums", !v.hours!.some((p) => p.day === i + 1) && "text-slate-400")}>{dayText(v.hours!, i + 1, tr)}</dd>
                </div>
              ))}
            </dl>
          ) : (
            <p className="text-slate-500">{tr("Hours not known: the van can come any time.")}</p>
          ))}
        {v.hoursSource !== "off" && (
          <p className="text-xs text-slate-500">{tr("Routes plan to arrive while it's open and before it closes (see Settings).")}</p>
        )}

        <div className="space-y-1.5 border-t border-line pt-3">
          <p className="flex items-center gap-1.5 text-xs font-medium text-slate-600">
            <Car className="size-3.5" /> {tr("Parking")}
          </p>
          {v.parking?.length ? (
            <p className="flex flex-wrap gap-1.5">
              {v.parking.map((k) => (
                <span key={k} className="rounded-full bg-slate-100 px-2 py-0.5 text-xs text-slate-700">
                  {tr(PARKING_LABEL[k] ?? k)}
                </span>
              ))}
            </p>
          ) : (
            v.placeName && <p className="text-xs text-slate-500">{tr("Google Maps doesn't list parking here.")}</p>
          )}
          {v.parkingNote ? <p className="whitespace-pre-line text-slate-800">{v.parkingNote}</p> : <p className="text-xs text-slate-500">{tr("No parking tip yet. Drivers can add one at the stop.")}</p>}
          {v.parkingAt && (
            <a href={`https://www.google.com/maps/search/?api=1&query=${v.parkingAt.lat},${v.parkingAt.lng}`} target="_blank" rel="noreferrer" className="flex items-center gap-1 text-xs text-blue-700 hover:underline">
              <MapPin className="size-3.5" /> {tr("Parking spot saved: drivers navigate there")}
            </a>
          )}
        </div>

        <div className="flex flex-wrap gap-2 border-t border-line pt-3">
          {v.mapsUrl && (
            <a href={v.mapsUrl} target="_blank" rel="noreferrer" className={btn("secondary", "sm")}>
              <ExternalLink className="size-3.5" /> {tr("Google Maps")}
            </a>
          )}
          {canEdit && googleReady && v.hoursSource !== "off" && (
            <button
              type="button"
              className={btn("secondary", "sm")}
              disabled={pending}
              onClick={() => start(async () => say(await checkShopOnGoogle(customerId)))}
            >
              {pending ? <Spinner className="size-3.5" /> : <RefreshCcw className="size-3.5" />} {tr("Check now")}
            </button>
          )}
          {canEdit && googleReady && (
            <button type="button" className={btn("secondary", "sm")} onClick={() => setModal("find")}>
              <Search className="size-3.5" /> {tr(v.placeName ? "Wrong shop?" : "Find on Google Maps")}
            </button>
          )}
          {canEdit && (
            <button type="button" className={btn("secondary", "sm")} onClick={() => setModal("parking")}>
              <Car className="size-3.5" /> {tr("Parking tip")}
            </button>
          )}
        </div>
        {canEdit && !googleReady && <p className="text-xs text-slate-500">{tr("Google Maps isn't set up, so hours are set by hand.")}</p>}
        {canEdit && !located && <p className="text-xs text-amber-700">{tr("The address hasn't been placed on the map, so Google can't be sure which shop this is.")}</p>}
      </div>

      <Modal open={modal === "hours"} onClose={() => setModal(null)} title={tr("Delivery hours")} stayOpen>
        {modal === "hours" && (
          <HoursForm
            customerId={customerId}
            value={v}
            googleReady={googleReady}
            onSaved={(r) => {
              setModal(null);
              say(r);
            }}
          />
        )}
      </Modal>
      <Modal open={modal === "find"} onClose={() => setModal(null)} title={tr("Which Google Maps listing is this shop?")} wide>
        {modal === "find" && (
          <FindListing
            customerId={customerId}
            onChosen={(r) => {
              setModal(null);
              say(r);
            }}
          />
        )}
      </Modal>
      <Modal open={modal === "parking"} onClose={() => setModal(null)} title={tr("Parking tip")}>
        {modal === "parking" && (
          <ParkingForm
            customerId={customerId}
            value={v}
            onSaved={(r) => {
              setModal(null);
              say(r);
            }}
          />
        )}
      </Modal>
      <Toast toast={toast} onDone={() => setToast(null)} />
    </Card>
  );
}

type Row = { closed: boolean; open: string; close: string };

function HoursForm({ customerId, value, googleReady, onSaved }: { customerId: string; value: DeliveryHoursValue; googleReady: boolean; onSaved: (r: { ok: boolean; message?: string }) => void }) {
  const tr = useT();
  const [source, setSource] = useState<HoursSource>(value.hoursSource);
  // One span a day to type in: the one the van aims for.
  const [rows, setRows] = useState<Row[]>(() =>
    DAYS.map((_, i) => {
      const span = mainSpan((value.hours ?? []).filter((p) => p.day === i + 1));
      return span ? { closed: false, open: minutesToInput(span.open), close: minutesToInput(span.close) } : { closed: !!value.hours, open: "", close: "" };
    }),
  );
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const set = (i: number, r: Partial<Row>) => setRows(rows.map((x, k) => (k === i ? { ...x, ...r } : x)));
  const save = () =>
    start(async () => {
      setError(null);
      const periods: HoursPeriod[] = [];
      if (source === "manual") {
        for (const [i, r] of rows.entries()) {
          if (r.closed) continue;
          const open = inputToMinutes(r.open);
          const close = inputToMinutes(r.close);
          if (open === null || close === null) return setError(tr("Give {day} an opening and closing time, or tick Closed.", { day: tr(DAYS[i]) }));
          periods.push({ day: i + 1, open, close });
        }
      }
      const r = await saveShopHours(customerId, source, periods);
      if (r.ok) onSaved(r);
      else setError(r.error);
    });
  const choices: { key: HoursSource; label: string; hint: string }[] = [
    { key: "google", label: "Google Maps", hint: googleReady ? "Its opening hours, kept up to date (holidays too)." : "Google Maps isn't set up yet." },
    { key: "manual", label: "Set by hand", hint: "When they can take a delivery, e.g. staff are in before opening." },
    { key: "off", label: "Any time", hint: "Don't use hours for this shop." },
  ];
  return (
    <div className="space-y-4">
      <fieldset className="space-y-2">
        {choices.map((c) => (
          <label key={c.key} className="flex items-start gap-2 rounded-lg border border-line px-3 py-2 text-sm has-[:checked]:border-blue-400 has-[:checked]:bg-blue-50">
            <input type="radio" name="source" className="mt-1" checked={source === c.key} onChange={() => setSource(c.key)} disabled={c.key === "google" && !googleReady && value.hoursSource !== "google"} />
            <span>
              <span className="block font-medium">{tr(c.label)}</span>
              <span className="block text-xs text-slate-500">{tr(c.hint)}</span>
            </span>
          </label>
        ))}
      </fieldset>
      {source === "manual" && (
        <div className="space-y-1.5">
          {DAYS.map((d, i) => (
            <div key={d} className="grid grid-cols-[3rem_1fr_1fr_auto] items-center gap-2 text-sm">
              <span className="text-slate-600">{tr(d)}</span>
              <input type="time" value={rows[i].open} disabled={rows[i].closed} onChange={(e) => set(i, { open: e.target.value })} className={cx(inputCls, "h-9")} aria-label={tr("{day} opens", { day: tr(d) })} />
              <input type="time" value={rows[i].close} disabled={rows[i].closed} onChange={(e) => set(i, { close: e.target.value })} className={cx(inputCls, "h-9")} aria-label={tr("{day} closes", { day: tr(d) })} />
              <label className="flex items-center gap-1 text-xs text-slate-600">
                <input type="checkbox" checked={rows[i].closed} onChange={(e) => set(i, { closed: e.target.checked })} /> {tr("Closed")}
              </label>
            </div>
          ))}
          <button
            type="button"
            className="text-xs text-blue-700 hover:underline"
            onClick={() => setRows(rows.map((r) => (r.closed ? r : { ...r, open: rows.find((x) => !x.closed && x.open)?.open ?? r.open, close: rows.find((x) => !x.closed && x.close)?.close ?? r.close })))}
          >
            {tr("Same times every open day")}
          </button>
        </div>
      )}
      <FormError message={error} />
      <button type="button" className={btn("primary", "lg", "w-full")} disabled={pending} onClick={save}>
        {pending ? <Spinner className="size-4" /> : null} {tr("Save")}
      </button>
    </div>
  );
}

function FindListing({ customerId, onChosen }: { customerId: string; onChosen: (r: { ok: boolean; message?: string }) => void }) {
  const tr = useT();
  const [q, setQ] = useState("");
  const [list, setList] = useState<ListingChoice[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const search = () =>
    start(async () => {
      setError(null);
      const r = await searchShopListings(customerId, q);
      if (r.ok) setList(r.data ?? []);
      else setError(r.error);
    });
  const choose = (id: string) =>
    start(async () => {
      const r = await chooseShopListing(customerId, id);
      if (r.ok) onChosen(r);
      else setError(r.error);
    });
  return (
    <div className="space-y-3">
      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          search();
        }}
      >
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder={tr("Shop name and suburb, as on Google Maps")} className={cx(inputCls, "flex-1")} autoFocus />
        <button type="submit" className={btn("primary", "md")} disabled={pending}>
          {pending ? <Spinner className="size-4" /> : <Search className="size-4" />} {tr("Search")}
        </button>
      </form>
      <FormError message={error} />
      {list && !list.length && <p className="text-sm text-slate-500">{tr("Nothing found. Try the name as it's written on the shop.")}</p>}
      {list && list.length > 0 && (
        <ul className="divide-y divide-line rounded-lg border border-line">
          {list.map((p) => (
            <li key={p.id} className="flex items-center justify-between gap-3 px-3 py-2.5">
              <div className="min-w-0 text-sm">
                <p className="font-medium text-slate-900">{p.name}</p>
                <p className="truncate text-xs text-slate-500">
                  {p.address}
                  {p.distanceM !== null && (
                    <span className={cx("ml-1.5", p.distanceM > 300 && "text-amber-700")}>
                      · {p.distanceM < 1000 ? tr("{m} m from the address", { m: p.distanceM }) : tr("{km} km from the address", { km: (p.distanceM / 1000).toFixed(1) })}
                    </span>
                  )}
                </p>
              </div>
              <button type="button" className={btn("secondary", "sm")} disabled={pending} onClick={() => choose(p.id)}>
                {tr("This one")}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function ParkingForm({ customerId, value, onSaved }: { customerId: string; value: DeliveryHoursValue; onSaved: (r: { ok: boolean; message?: string }) => void }) {
  const tr = useT();
  const [note, setNote] = useState(value.parkingNote ?? "");
  const [clearSpot, setClearSpot] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  return (
    <div className="space-y-3">
      <Field label={tr("Where to park and how to get the goods in")}>
        <textarea value={note} onChange={(e) => setNote(e.target.value)} rows={3} maxLength={300} placeholder={tr("e.g. Loading zone on Smith St behind the shop; ring the back door bell")} className={cx(inputCls, "h-auto py-2")} />
      </Field>
      {value.parkingAt && (
        <label className="flex items-center gap-2 text-sm text-slate-700">
          <input type="checkbox" checked={clearSpot} onChange={(e) => setClearSpot(e.target.checked)} /> {tr("Forget the saved parking spot (drivers navigate to the shop again)")}
        </label>
      )}
      <FormError message={error} />
      <button
        type="button"
        className={btn("primary", "lg", "w-full")}
        disabled={pending}
        onClick={() =>
          start(async () => {
            const r = await saveParkingNote(customerId, note, clearSpot);
            if (r.ok) onSaved(r);
            else setError(r.error);
          })
        }
      >
        {tr("Save")}
      </button>
    </div>
  );
}
