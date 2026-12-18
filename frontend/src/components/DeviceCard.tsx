"use client";

import Link from "next/link";
import { useId, useState } from "react";
import { call, fmt } from "@/lib/api-client";
import { useBag } from "@/lib/bag";
import { fmtUtcDateFromTimestamp, isFutureStartDate } from "@/lib/dates";
import type { DeviceModelSummary } from "@/lib/loan";
import { categoryIcon, Icon } from "./Icon";
import { errorNotice, Notice, type NoticeValue } from "./Notice";

export const devicePath = (id: string) => `/devices/${encodeURIComponent(id)}`;

/** Initials used if the product image is missing or cannot load. */
export const monogram = (name: string) => name.split(/\s+/).slice(0, 2).map((w) => w[0]?.toUpperCase() ?? "").join("");

/** Emerald when stocked, amber for the last unit, lilac when only the waitlist is open (PRD 5.1). */
export function AvailabilityPill({ item }: { item: DeviceModelSummary }) {
  const tone = item.availableUnits <= 0 ? "out" : item.availableUnits === 1 ? "low" : "in";
  const note = tone === "out" ? " · waitlist" : tone === "low" ? " · last one" : "";
  return (
    <span className={`pill pill-${tone}`}>
      <span className="dot" aria-hidden="true" />
      <span>{item.availableUnits} / {item.totalUnits} available</span>
      {note && <span>{note}</span>}
    </span>
  );
}

export function DevicePreview({ item, large = false }: { item: DeviceModelSummary; large?: boolean }) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const hasImage = Boolean(item.imageUrl && failedUrl !== item.imageUrl);
  return (
    <div className={`${large ? "showcase" : "preview"}${hasImage ? " has-photo" : ""}`}>
      {hasImage ? <img className="product-photo" src={item.imageUrl!} alt={item.imageAlt || item.name} width={960} height={640} loading="lazy" onError={() => setFailedUrl(item.imageUrl!)} /> : <>

      <span className="preview-icon"><Icon name={categoryIcon(item.category)} size={large ? 40 : 24} /></span>
      <span className="mono" aria-hidden="true">{monogram(item.name)}</span>
      </>}
    </div>
  );
}

/** Shared by card, detail and bag reservation controls. */
export function LoanPeriod({ item, days, onChange, disabled = false }: {
  item: DeviceModelSummary; days: number; onChange: (days: number) => void; disabled?: boolean;
}) {
  const id = useId();
  return <label className="loan-period" htmlFor={id}>
    <span>Loan period for {item.name}</span>
    <select id={id} value={days} disabled={disabled} onChange={(e) => onChange(Number(e.target.value))}>
      {Array.from({ length: item.loanDurationDays }, (_, i) => i + 1).map((n) => <option key={n} value={n}>{n} {n === 1 ? "day" : "days"}</option>)}
    </select>
  </label>;
}

export function AddToBag({ item, wide = false, days, startDate }: {
  item: DeviceModelSummary;
  wide?: boolean;
  days?: number;
  startDate?: string;
}) {
  const bag = useBag();
  if (!bag) return null;
  const inBag = bag.has(item.id);
  return (
    <button
      type="button"
      className={`btn${wide ? " wide" : ""}`}
      aria-pressed={inBag}
      onClick={() => (
        inBag
          ? bag.remove(item.id)
          : bag.add(item.id, {
              ...(days !== undefined ? { loanDurationDays: days } : {}),
              ...(startDate ? { startDate } : {}),
            })
      )}
    >
      <Icon name={inBag ? "check" : "bag"} />
      {inBag ? "In loan bag" : "Add to loan bag"}
    </button>
  );
}

/**
 * Reserve/subscribe actions. Counts are never changed optimistically: after every attempt the
 * parent reloads from the API, which stays authoritative.
 */
export type AvailabilityCheckStatus = "checking" | "available" | "unavailable" | "error";

export function ReserveActions({ item, onChanged, wide = false, days, onDaysChange, showPeriod = true, startDate, availabilityStatus }: {
  item: DeviceModelSummary;
  onChanged?: () => void | Promise<void>;
  wide?: boolean;
  days?: number;
  onDaysChange?: (days: number) => void;
  showPeriod?: boolean;
  startDate?: string;
  availabilityStatus?: AvailabilityCheckStatus;
}) {
  const [localDays, setLocalDays] = useState(1);
  const selectedDays = days ?? localDays;
  const setDays = onDaysChange ?? setLocalDays;
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<NoticeValue>(null);
  // A 409 last-unit race means the shown count is stale; offer subscribe straight away.
  const scheduledMode = availabilityStatus !== undefined;
  const subscribe = scheduledMode
    ? availabilityStatus === "unavailable" || notice?.hint === "subscribe"
    : item.availableUnits <= 0 || notice?.hint === "subscribe";
  const reserveDisabled = busy || (scheduledMode && availabilityStatus !== "available");

  async function act(action: "reservations" | "subscriptions") {
    if (busy) return;
    setBusy(true);
    setNotice(null);
    try {
      if (action === "reservations") {
        const r = await call<{ dueAt: string; startAt?: string; reservedAt?: string; unitId: string }>("POST", action, {
          modelId: item.id,
          loanDurationDays: selectedDays,
          ...(startDate ? { startDate } : {}),
        });
        const isScheduled = Boolean(startDate && isFutureStartDate(startDate));
        const scheduleText = isScheduled
          ? `Loan starts ${fmtUtcDateFromTimestamp(r.startAt ?? `${startDate}T00:00:00Z`)}. Due back ${fmtUtcDateFromTimestamp(r.dueAt)}.`
          : `Due back ${fmt(r.dueAt)}.`;
        setNotice({
          kind: "ok",
          text: `Reserved ${item.name} (unit ${r.unitId}). ${scheduleText} Next: collect it at the Resource Center desk; staff will mark it collected.`,
          link: { href: "/reservations", label: "View my reservations" },
        });
      } else {
        await call("POST", action, {
          modelId: item.id,
          ...(startDate ? { startDate, loanDurationDays: selectedDays } : {}),
        });
        setNotice({ kind: "ok", text: `Subscribed. You will be emailed when ${item.name} is available.` });
      }
    } catch (e) {
      setNotice(errorNotice(e, devicePath(item.id)));
    } finally {
      setBusy(false);
      await onChanged?.();
    }
  }

  const cls = wide ? " wide" : "";
  if (scheduledMode) {
    return (
      <>
        <Notice notice={notice} />
        <button type="button" className={`btn primary${cls}`} disabled={reserveDisabled} aria-busy={busy} onClick={() => act("reservations")}>
          <Icon name="calendar" />{busy ? "Reserving…" : "Reserve"}
        </button>
        {subscribe && (
          <button type="button" className={`btn${cls}`} disabled={busy} aria-busy={busy} onClick={() => act("subscriptions")}>
            {busy ? "Subscribing…" : "Notify me when available"}
          </button>
        )}
      </>
    );
  }
  return (
    <>
      {showPeriod && !subscribe && <LoanPeriod item={item} days={selectedDays} onChange={setDays} disabled={busy} />}
      <Notice notice={notice} />
      {subscribe ? (
        <button type="button" className={`btn${cls}`} disabled={busy} aria-busy={busy} onClick={() => act("subscriptions")}>
          {busy ? "Subscribing…" : "Notify me when available"}
        </button>
      ) : (
        <button type="button" className={`btn primary${cls}`} disabled={busy} aria-busy={busy} onClick={() => act("reservations")}>
          <Icon name="calendar" />{busy ? "Reserving…" : "Reserve"}
        </button>
      )}
    </>
  );
}

export function DeviceCard({ item, canAct, onChanged }: {
  item: DeviceModelSummary;
  canAct: boolean;
  onChanged?: () => void | Promise<void>;
}) {
  const bag = useBag();
  const [days, setDays] = useState(1);
  function handleDaysChange(nextDays: number) {
    setDays(nextDays);
    if (bag?.has(item.id)) {
      bag.update(item.id, { loanDurationDays: nextDays });
    }
  }
  return (
    <article className="glass device-card">
      <div className="preview-wrap">
        {/* Duplicate of the title link, so skipped in tab order. */}
        <Link href={devicePath(item.id)} className="block" tabIndex={-1}><DevicePreview item={item} /></Link>
        <div className="pills overlay">
          <AvailabilityPill item={item} />
          <span className="pill pill-plain">{item.category}</span>
        </div>
      </div>
      <div className="device-body">
        <p className="meta">
          <span><Icon name="clock" size={14} /> Max {item.loanDurationDays} days</span>
          <span className="accent"><Icon name="pin" size={14} /> Resource Center desk</span>
        </p>
        <h3><Link href={devicePath(item.id)}>{item.name}</Link></h3>
        <p className="muted">{item.description}</p>
        <span className="tag">{item.id}</span>
      </div>
      <div className="card-foot">
        <div className="small">
          <span className="muted block">Pickup method</span>
          <strong>Desk hand-off</strong>
        </div>
        {canAct && (
          <div className="card-actions">
            <AddToBag item={item} days={days} />
            <ReserveActions item={item} days={days} onDaysChange={handleDaysChange} onChanged={onChanged} />
          </div>
        )}
      </div>
    </article>
  );
}
