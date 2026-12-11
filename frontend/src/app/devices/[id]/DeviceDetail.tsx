"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { AddToBag, AvailabilityPill, DevicePreview, LoanPeriod, ReserveActions, type AvailabilityCheckStatus } from "@/components/DeviceCard";
import { Icon, type IconName } from "@/components/Icon";
import type { DeviceModelSummary, WindowAvailability } from "@/lib/loan";

const WEEKDAYS = ["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"];
const MAX_SCHEDULE_DAYS = 90;

const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
const addDays = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
const fmtDay = (d: Date) => d.toLocaleDateString("en-GB", { day: "numeric", month: "short" });
const toIsoDate = (d: Date) => {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
};
const parseIsoDate = (iso: string) => {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(y, m - 1, d);
};

interface AvailabilityState {
  status: AvailabilityCheckStatus;
  availableUnits?: number;
  totalBookableUnits?: number;
}

/**
 * Interactive month calendar allowing borrowers to pick today or a future start date
 * (up to 90 days ahead) for a 1–2 day loan window, with live database availability feedback.
 */
function LoanCalendar({
  startDate,
  days,
  onSelectDate,
  availability,
}: {
  startDate: string;
  days: number;
  onSelectDate: (iso: string) => void;
  availability: AvailabilityState;
}) {
  const today = startOfDay(new Date());
  const maxDate = addDays(today, MAX_SCHEDULE_DAYS);
  const selectedStart = parseIsoDate(startDate);
  const due = addDays(selectedStart, days);
  const [offset, setOffset] = useState(0);
  const first = new Date(today.getFullYear(), today.getMonth() + offset, 1);
  const lead = (first.getDay() + 6) % 7;
  const monthDays = new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate();
  const cells = Array.from({ length: Math.ceil((lead + monthDays) / 7) * 7 }, (_, i) => addDays(first, i - lead));

  return (
    <div className="calendar">
      <div className="row">
        <strong className="small">{first.toLocaleDateString("en-GB", { month: "long", year: "numeric" })}</strong>
        <span className="row-start">
          <button type="button" className="icon-btn sm" disabled={offset === 0} onClick={() => setOffset(offset - 1)} aria-label="Previous month"><Icon name="chevronLeft" size={16} /></button>
          <button type="button" className="icon-btn sm" disabled={offset >= 3} onClick={() => setOffset(offset + 1)} aria-label="Next month"><Icon name="chevronRight" size={16} /></button>
        </span>
      </div>
      <div className="cal-grid" role="grid" aria-label="Select reservation start date">
        {WEEKDAYS.map((w) => <span key={w} className="cal-head">{w}</span>)}
        {cells.map((d) => {
          const t = d.getTime();
          const iso = toIsoDate(d);
          const disabled = t < today.getTime() || t > maxDate.getTime();
          const cls = [
            "cal-day",
            d.getMonth() !== first.getMonth() && "cal-out",
            disabled && "cal-past",
            t === selectedStart.getTime() && "cal-start",
            t === due.getTime() && "cal-end",
            t > selectedStart.getTime() && t < due.getTime() && "cal-span",
          ].filter(Boolean).join(" ");
          return (
            <button
              key={t}
              type="button"
              className={cls}
              disabled={disabled}
              aria-pressed={t === selectedStart.getTime()}
              aria-label={`Select ${fmtDay(d)}`}
              onClick={() => onSelectDate(iso)}
            >
              {d.getDate()}
            </button>
          );
        })}
      </div>
      <p className="cal-summary">
        <span><span className="dot accent-dot" aria-hidden="true" /> {fmtDay(selectedStart)} – {fmtDay(due)}</span>
        <span className="muted small">Select a start date (up to 2 days max).</span>
      </p>
      <div
        data-testid="cal-availability-status"
        aria-live="polite"
        className={`cal-status ${
          availability.status === "checking"
            ? "cal-status-loading"
            : availability.status === "available"
              ? "cal-status-ok"
              : "cal-status-err"
        }`}
      >
        {availability.status === "checking" && (
          <>
            <span className="cal-spinner" aria-hidden="true" />
            <span>Checking stock for {fmtDay(selectedStart)} – {fmtDay(due)}…</span>
          </>
        )}
        {availability.status === "available" && (
          <>
            <Icon name="check" size={15} />
            <span>
              Available for {fmtDay(selectedStart)} – {fmtDay(due)} ({availability.availableUnits ?? 1}{" "}
              {(availability.availableUnits ?? 1) === 1 ? "unit" : "units"} free)
            </span>
          </>
        )}
        {availability.status === "unavailable" && (
          <>
            <Icon name="warning" size={15} />
            <span>No stock available for {fmtDay(selectedStart)} – {fmtDay(due)}. Please check other dates or subscribe for email alerts.</span>
          </>
        )}
        {availability.status === "error" && (
          <>
            <Icon name="warning" size={15} />
            <span>Could not verify stock right now. Please try selecting dates again.</span>
          </>
        )}
      </div>
    </div>
  );
}

function Fact({ icon, label, value, tone }: { icon: IconName; label: string; value: string; tone?: string }) {
  return (
    <div>
      <dt><Icon name={icon} size={16} /> {label}</dt>
      <dd className={tone}>{value}</dd>
    </div>
  );
}

export function DeviceDetail({ item, canAct, signInHref }: { item: DeviceModelSummary; canAct: boolean; signInHref: string | null }) {
  const router = useRouter();
  const available = item.availableUnits > 0;
  const [days, setDays] = useState(1);
  const [startDate, setStartDate] = useState(() => toIsoDate(startOfDay(new Date())));
  const [checkSeq, setCheckSeq] = useState(0);
  const [availability, setAvailability] = useState<AvailabilityState>({ status: "checking" });

  useEffect(() => {
    const controller = new AbortController();
    setAvailability({ status: "checking" });
    fetch(
      `/api/loan/catalogue/${encodeURIComponent(item.id)}/availability?startDate=${encodeURIComponent(startDate)}&days=${days}`,
      { cache: "no-store", signal: controller.signal },
    )
      .then(async (res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return (await res.json()) as WindowAvailability;
      })
      .then((data) => {
        if (controller.signal.aborted) return;
        setAvailability({
          status: data.available ? "available" : "unavailable",
          availableUnits: data.availableUnits,
          totalBookableUnits: data.totalBookableUnits,
        });
      })
      .catch((err) => {
        if (controller.signal.aborted || (err instanceof DOMException && err.name === "AbortError")) return;
        setAvailability({ status: "error" });
      });
    return () => controller.abort();
  }, [item.id, startDate, days, checkSeq]);

  return (
    <>
      <nav aria-label="Breadcrumbs" className="crumbs">
        <ol>
          <li><Link href="/"><Icon name="home" size={14} /> Catalog</Link></li>
          <li><Link href={`/?category=${encodeURIComponent(item.category)}`} className="cap">{item.category}</Link></li>
          <li><Link href={`/devices/${encodeURIComponent(item.id)}`} aria-current="page">{item.name}</Link></li>
        </ol>
      </nav>

      <div className="detail-layout">
        <div className="detail-main">
          <article className="glass panel-lg">
            <div className="row row-wrap">
              <span className={`status-pill ${available ? "status-ok" : "status-wait"}`}>
                <span className="pulse" aria-hidden="true" />
                {available ? "Available for immediate reservation" : "Fully reserved: join the waitlist"}
              </span>
              <span className="tag">MODEL {item.id}</span>
            </div>
            <h1>{item.name}</h1>
            <p className="muted">{item.description}</p>
            <DevicePreview item={item} large />
            <div className="pills"><AvailabilityPill item={item} /><span className="pill pill-plain">{item.category}</span></div>
          </article>

          <section className="glass panel-lg" aria-labelledby="facts-h">
            <div className="row">
              <h2 id="facts-h"><Icon name="chip" /> Device facts</h2>
              <span className="pill pill-accent">Item specifications</span>
            </div>
            {(item.specifications?.length ?? 0) > 0 ? <dl className="facts">
              {item.specifications!.map((spec) => <Fact key={spec.label} icon="chip" label={spec.label} value={spec.value} />)}
            </dl> : <p className="muted">Specifications have not been added for this item.</p>}
          </section>

          <section className="glass panel-lg" aria-labelledby="loan-facts-h">
            <h2 id="loan-facts-h"><Icon name="clock" /> Loan details</h2>
            <dl className="facts">
              <Fact icon="box" label="Category" value={item.category} />
              <Fact icon="clock" label="Maximum loan" value={`${item.loanDurationDays} days`} />
              <Fact icon="check" label="Available now" value={`${item.availableUnits} units`} tone={available ? "good-text" : "warn-text"} />
              <Fact icon="grid" label="Fleet size" value={`${item.totalUnits} units`} />
              <Fact icon="pin" label="Collection" value="Resource Center desk" />
              <Fact icon="shield" label="Hand-over" value="Recorded by staff" />
            </dl>
          </section>

          <section className="glass panel-lg rules" aria-labelledby="rules-h">
            <h2 id="rules-h"><Icon name="shield" /> Eligibility &amp; loan rules</h2>
            <ul>
              <li><span className="rule-icon"><Icon name="user" /></span><div><strong>Who can borrow</strong><span className="muted">Signed-in students and staff.</span></div></li>
              <li><span className="rule-icon"><Icon name="clock" /></span><div><strong>Maximum loan</strong><span className="muted">Choose 1–{item.loanDurationDays} days from reservation.</span></div></li>
              <li><span className="rule-icon"><Icon name="bag" /></span><div><strong>Waitlist</strong><span className="muted">Subscribe when fully reserved; you are emailed on return.</span></div></li>
            </ul>
          </section>
        </div>

        <aside className="glass panel-lg reserve-panel" aria-labelledby="reserve-h">
          <div className="row">
            <div>
              <span className="eyebrow">Instant loan</span>
              <h2 id="reserve-h">Configure reservation</h2>
            </div>
            <span className="accent"><Icon name="calendar" size={26} /></span>
          </div>
          <div className="row">
            <span className="field-label"><Icon name="calendar" size={16} /> Loan window</span>
            <span className="pill pill-accent">Up to {item.loanDurationDays} days</span>
          </div>
          <LoanPeriod item={item} days={days} onChange={setDays} />
          <LoanCalendar startDate={startDate} days={days} onSelectDate={setStartDate} availability={availability} />
          <div>
            <span className="field-label"><Icon name="pin" size={16} /> Pickup &amp; return hub</span>
            <div className="pickup">
              <div className="row">
                <strong>Resource Center desk</strong>
                <span className="pill pill-in">Staffed</span>
              </div>
              <span className="muted small">Show your campus account; staff mark the device collected and returned.</span>
            </div>
          </div>
          <div className="reserve-actions">
            {canAct ? (
              <>
                <AddToBag item={item} wide />
                <ReserveActions
                  item={item}
                  wide
                  days={days}
                  onDaysChange={setDays}
                  showPeriod={false}
                  startDate={startDate}
                  availabilityStatus={availability.status}
                  onChanged={() => {
                    setCheckSeq((n) => n + 1);
                    router.refresh();
                  }}
                />
              </>
            ) : signInHref ? (
              <a className="btn primary wide" href={signInHref}>Sign in to reserve or subscribe</a>
            ) : (
              <p className="muted small">Reserving needs a student or staff account.</p>
            )}
          </div>
          <p className="muted small policy"><Icon name="warning" size={14} /> Return the device by its due time; overdue loans are flagged to desk staff.</p>
        </aside>
      </div>
    </>
  );
}
