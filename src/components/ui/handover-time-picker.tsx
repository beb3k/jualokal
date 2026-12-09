import { format } from "date-fns";
import { CalendarDays, Clock, Moon, X } from "@/components/ui/animated-icons";
import { useEffect, useMemo, useState } from "react";

import { Calendar } from "@/components/ui/calendar";
import { ScrollArea } from "@/components/ui/scroll-area";
import {
  computeWindowEndTime,
  formatWibDate,
  HANDOVER_COMPLETION_ALLOWANCE_MS,
  HANDOVER_MAX_PROPOSED_WINDOWS,
  HANDOVER_MIN_PROPOSED_WINDOWS,
  HANDOVER_WINDOW_DURATION_MS,
  HANDOVER_WINDOW_START_SLOTS,
  windowRequiresWellLitPublicPoint,
  type HandoverWindowInput,
} from "@/handover-schedule";
import { cn } from "@/lib/utils";

function wibDateStrToLocalDate(dateStr: string): Date {
  const [y, m, d] = dateStr.split("-").map(Number);
  return new Date(y, (m || 1) - 1, d || 1, 12, 0, 0, 0);
}

function localDateToWibDateStr(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function formatCompactChipDate(dateStr: string): string {
  try {
    return format(wibDateStrToLocalDate(dateStr), "EEE, d MMM");
  } catch {
    return dateStr;
  }
}

function formatSlotRange(startTime: string): string {
  const endTime = computeWindowEndTime(startTime);
  return endTime ? `${startTime}–${endTime}` : startTime;
}

function windowId(win: HandoverWindowInput): string {
  return `${win.date}_${win.startTime}`;
}

function compareWindows(a: HandoverWindowInput, b: HandoverWindowInput): number {
  if (a.date !== b.date) return a.date.localeCompare(b.date);
  return a.startTime.localeCompare(b.startTime);
}

type BasePickerProps = {
  checkoutMs: number;
  maxDeadlineMs?: number;
  nowMs?: number;
  forbidEvening?: boolean;
  disabledWindowIds?: ReadonlySet<string>;
  className?: string;
  ariaLabel?: string;
};

type SinglePickerProps = BasePickerProps & {
  mode: "single";
  value: HandoverWindowInput | null;
  onChange: (next: HandoverWindowInput) => void;
};

type MultiPickerProps = BasePickerProps & {
  mode: "multiple";
  values: HandoverWindowInput[];
  onChange: (next: HandoverWindowInput[]) => void;
  minWindows?: number;
  maxWindows?: number;
};

export type HandoverTimePickerProps = SinglePickerProps | MultiPickerProps;

export function HandoverTimePicker(props: HandoverTimePickerProps) {
  const {
    checkoutMs,
    maxDeadlineMs,
    nowMs: nowMsProp,
    forbidEvening = false,
    disabledWindowIds,
    className,
    ariaLabel = "Handover date and time picker",
  } = props;

  const nowMs = nowMsProp ?? Date.now();
  const effectiveMaxDeadlineMs =
    maxDeadlineMs ?? checkoutMs + HANDOVER_COMPLETION_ALLOWANCE_MS;

  const minWibDateStr = useMemo(() => formatWibDate(nowMs), [nowMs]);
  const maxWibDateStr = useMemo(
    () => formatWibDate(effectiveMaxDeadlineMs),
    [effectiveMaxDeadlineMs],
  );

  const minLocalDate = useMemo(() => {
    const d = wibDateStrToLocalDate(minWibDateStr);
    d.setHours(0, 0, 0, 0);
    return d;
  }, [minWibDateStr]);

  const maxLocalDate = useMemo(() => {
    const d = wibDateStrToLocalDate(maxWibDateStr);
    d.setHours(23, 59, 59, 999);
    return d;
  }, [maxWibDateStr]);

  const initialDateStr = useMemo(() => {
    if (props.mode === "single" && props.value?.date) {
      return props.value.date;
    }
    if (props.mode === "multiple" && props.values[0]?.date) {
      return props.values[0].date;
    }
    const tomorrow = formatWibDate(nowMs + 24 * 60 * 60 * 1000);
    return tomorrow <= maxWibDateStr ? tomorrow : minWibDateStr;
  }, [
    props.mode,
    props.mode === "single" ? props.value?.date : props.values[0]?.date,
    nowMs,
    maxWibDateStr,
    minWibDateStr,
  ]);

  const [activeDateStr, setActiveDateStr] = useState<string>(initialDateStr);

  useEffect(() => {
    if (activeDateStr < minWibDateStr) {
      setActiveDateStr(minWibDateStr);
    } else if (activeDateStr > maxWibDateStr) {
      setActiveDateStr(maxWibDateStr);
    }
  }, [activeDateStr, minWibDateStr, maxWibDateStr]);

  // Sync active date if single-mode value changes externally (e.g., opening a different order).
  useEffect(() => {
    if (props.mode === "single" && props.value?.date) {
      setActiveDateStr(props.value.date);
    }
  }, [props.mode, props.mode === "single" ? props.value?.date : undefined]);

  const activeLocalDate = useMemo(
    () => wibDateStrToLocalDate(activeDateStr),
    [activeDateStr],
  );

  const selectedWindowIdSet = useMemo(() => {
    if (props.mode === "single") {
      return new Set(props.value ? [windowId(props.value)] : []);
    }
    return new Set(props.values.map(windowId));
  }, [props.mode, props.mode === "single" ? props.value : props.values]);

  const datesWithSelections = useMemo(() => {
    if (props.mode !== "multiple") return [];
    const unique = new Set(props.values.map((v) => v.date));
    return Array.from(unique, wibDateStrToLocalDate);
  }, [props.mode, props.mode === "multiple" ? props.values : null]);

  const slotsForActiveDate = useMemo(() => {
    return HANDOVER_WINDOW_START_SLOTS.map((startTime) => {
      const endTime = computeWindowEndTime(startTime) ?? startTime;
      const startMs = Date.parse(`${activeDateStr}T${startTime}:00+07:00`);
      const endMs = startMs + HANDOVER_WINDOW_DURATION_MS;
      const id = `${activeDateStr}_${startTime}`;
      const isEvening = windowRequiresWellLitPublicPoint({ startTime, endTime });

      let unavailableReason: string | null = null;
      if (!Number.isFinite(startMs) || startMs <= nowMs) {
        unavailableReason = "Past time";
      } else if (endMs > effectiveMaxDeadlineMs) {
        unavailableReason = "Past 7-day allowance";
      } else if (forbidEvening && isEvening) {
        unavailableReason = "Pre-18:00 WIB only";
      } else if (disabledWindowIds?.has(id)) {
        unavailableReason = "Unavailable";
      }

      const isSelected = selectedWindowIdSet.has(id);
      return {
        id,
        startTime,
        endTime,
        label: formatSlotRange(startTime),
        isEvening,
        available: unavailableReason === null,
        unavailableReason,
        isSelected,
      };
    });
  }, [
    activeDateStr,
    nowMs,
    effectiveMaxDeadlineMs,
    forbidEvening,
    disabledWindowIds,
    selectedWindowIdSet,
  ]);

  const minWindows =
    props.mode === "multiple"
      ? (props.minWindows ?? HANDOVER_MIN_PROPOSED_WINDOWS)
      : 1;
  const maxWindows =
    props.mode === "multiple"
      ? (props.maxWindows ?? HANDOVER_MAX_PROPOSED_WINDOWS)
      : 1;

  function handleSlotClick(startTime: string) {
    const candidate: HandoverWindowInput = { date: activeDateStr, startTime };
    const id = windowId(candidate);
    if (props.mode === "single") {
      props.onChange(candidate);
      return;
    }

    const exists = props.values.some((w) => windowId(w) === id);
    if (exists) {
      props.onChange(props.values.filter((w) => windowId(w) !== id));
      return;
    }
    if (props.values.length >= maxWindows) return;
    props.onChange([...props.values, candidate].sort(compareWindows));
  }

  function handleRemoveWindow(target: HandoverWindowInput) {
    if (props.mode !== "multiple") return;
    const targetId = windowId(target);
    props.onChange(props.values.filter((w) => windowId(w) !== targetId));
  }

  const dayHeading = useMemo(() => {
    try {
      return format(activeLocalDate, "EEEE, d MMM");
    } catch {
      return activeDateStr;
    }
  }, [activeLocalDate, activeDateStr]);

  const atMaxMultiple =
    props.mode === "multiple" && props.values.length >= maxWindows;

  return (
    <div
      aria-label={ariaLabel}
      className={cn("handover-time-picker", className)}
      role="group"
    >
      <div className="handover-time-picker-frame">
        <div className="handover-time-picker-calendar-pane">
          <Calendar
            mode="single"
            month={activeLocalDate}
            onMonthChange={(nextMonth) => {
              const clamped =
                nextMonth < minLocalDate
                  ? minLocalDate
                  : nextMonth > maxLocalDate
                    ? maxLocalDate
                    : nextMonth;
              setActiveDateStr(localDateToWibDateStr(clamped));
            }}
            selected={activeLocalDate}
            onSelect={(nextDate) => {
              if (!nextDate) return;
              setActiveDateStr(localDateToWibDateStr(nextDate));
            }}
            disabled={[{ before: minLocalDate }, { after: maxLocalDate }]}
            modifiers={
              props.mode === "multiple"
                ? { hasWindow: datesWithSelections }
                : undefined
            }
            modifiersClassNames={
              props.mode === "multiple"
                ? { hasWindow: "handover-cal-has-window" }
                : undefined
            }
            className="p-2.5 sm:pe-4"
          />
        </div>

        <div className="handover-time-picker-slots-pane">
          <div className="handover-time-picker-slots-head">
            <span className="handover-time-picker-day-title">{dayHeading}</span>
            <span className="handover-time-picker-tz">WIB (30 min)</span>
          </div>

          <ScrollArea className="handover-time-picker-scroll">
            <div className="handover-time-picker-slots-grid" role="group" aria-label={`30-minute WIB slots for ${dayHeading}`}>
              {slotsForActiveDate.map((slot) => {
                const blockedByMax = atMaxMultiple && !slot.isSelected;
                const isDisabled = !slot.available || blockedByMax;
                return (
                  <button
                    key={slot.id}
                    aria-label={`${dayHeading}, ${slot.label} WIB${slot.isEvening ? " (evening)" : ""}`}
                    aria-pressed={slot.isSelected}
                    className={cn(
                      "handover-slot-btn",
                      slot.isSelected && "is-selected",
                      slot.isEvening && "is-evening",
                    )}
                    data-slot-date={activeDateStr}
                    data-slot-time={slot.startTime}
                    disabled={isDisabled}
                    onClick={() => handleSlotClick(slot.startTime)}
                    title={
                      slot.unavailableReason ??
                      (blockedByMax
                        ? `Maximum ${maxWindows} windows reached`
                        : slot.isEvening
                          ? `${slot.label} WIB · Evening (requires public, well-lit point)`
                          : `${slot.label} WIB`)
                    }
                    type="button"
                  >
                    <span>{slot.label}</span>
                    {slot.isEvening ? (
                      <Moon
                        aria-hidden="true"
                        className="handover-slot-evening-icon"
                      />
                    ) : null}
                  </button>
                );
              })}
            </div>
          </ScrollArea>
        </div>
      </div>

      {props.mode === "multiple" ? (
        <div className="handover-time-picker-tray">
          <div className="handover-time-picker-tray-head">
            <span className="handover-time-picker-tray-label">
              <CalendarDays aria-hidden="true" className="size-3.5" />
              Selected windows
            </span>
            <span
              className={cn(
                "handover-time-picker-count",
                props.values.length >= minWindows ? "is-ready" : "is-needed",
              )}
            >
              {props.values.length} / {maxWindows} (min {minWindows})
            </span>
          </div>

          {props.values.length === 0 ? (
            <p className="handover-time-picker-empty">
              Select at least {minWindows} 30-minute WIB slots from the calendar and time list.
            </p>
          ) : (
            <ul className="handover-time-picker-chips" aria-label="Selected handover windows">
              {props.values.map((win) => {
                const id = windowId(win);
                const endTime = computeWindowEndTime(win.startTime) ?? win.startTime;
                const evening = windowRequiresWellLitPublicPoint({
                  startTime: win.startTime,
                  endTime,
                });
                return (
                  <li key={id} className="handover-time-chip">
                    <button
                      className="handover-time-chip-focus"
                      onClick={() => setActiveDateStr(win.date)}
                      title="Jump to this date"
                      type="button"
                    >
                      <Clock aria-hidden="true" className="size-3" />
                      <span>
                        {formatCompactChipDate(win.date)} · {win.startTime}–{endTime} WIB
                      </span>
                      {evening ? (
                        <Moon aria-hidden="true" className="size-3 opacity-75" />
                      ) : null}
                    </button>
                    <button
                      aria-label={`Remove window ${win.date} ${win.startTime}–${endTime} WIB`}
                      className="handover-time-chip-remove"
                      onClick={() => handleRemoveWindow(win)}
                      type="button"
                    >
                      <X aria-hidden="true" className="size-3" />
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      ) : (
        <div className="handover-time-picker-single-summary" role="status">
          <Clock aria-hidden="true" className="size-3.5 shrink-0" />
          {props.value ? (
            <span>
              Selected:{" "}
              <strong>
                {formatCompactChipDate(props.value.date)} ·{" "}
                {formatSlotRange(props.value.startTime)} WIB
              </strong>
            </span>
          ) : (
            <span>Choose a date and 30-minute WIB slot above.</span>
          )}
        </div>
      )}
    </div>
  );
}
