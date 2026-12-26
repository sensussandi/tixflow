'use client';

import { Check, Lock, X } from 'lucide-react';
import { useMemo } from 'react';
import { formatIdr, formatSeatCode } from '@/lib/format';
import type { SeatView, TicketTier } from '@/lib/types';

export type VisualSeatState = 'AVAILABLE' | 'SELECTED' | 'HELD' | 'SOLD';

export interface SeatMapProps {
  seats: SeatView[];
  tiersById: Map<string, TicketTier>;
  selectedSeatIds: string[];
  onToggleSeat: (seatId: string) => void;
  canSelectMore?: boolean;
  readOnly?: boolean;
}

interface GroupedSection {
  section: string;
  tier: TicketTier | undefined;
  availableCount: number;
  rows: Array<{
    rowLabel: string;
    seats: SeatView[];
  }>;
}

function getSeatAriaStatus(
  visualState: VisualSeatState,
  limitBlocked: boolean,
): string {
  switch (visualState) {
    case 'SELECTED':
      return 'dipilih';
    case 'HELD':
      return 'ditahan pembeli lain';
    case 'SOLD':
      return 'terjual';
    case 'AVAILABLE':
      return limitBlocked ? 'tersedia (batas 4 tiket tercapai)' : 'tersedia';
  }
}

export function SeatMap({
  seats,
  tiersById,
  selectedSeatIds,
  onToggleSeat,
  canSelectMore = true,
  readOnly = false,
}: SeatMapProps) {
  const selectedSet = useMemo(() => new Set(selectedSeatIds), [selectedSeatIds]);

  const sections = useMemo<GroupedSection[]>(() => {
    const sectionOrder = new Map<string, number>();
    const bySection = new Map<string, SeatView[]>();

    for (const seat of seats) {
      const existing = bySection.get(seat.section) ?? [];
      existing.push(seat);
      bySection.set(seat.section, existing);

      const tier = tiersById.get(seat.tierId);
      const order = tier?.sortOrder ?? 999;
      const current = sectionOrder.get(seat.section);
      if (current === undefined || order < current) {
        sectionOrder.set(seat.section, order);
      }
    }

    const sortedSections = Array.from(bySection.keys()).sort((a, b) => {
      const diff = (sectionOrder.get(a) ?? 999) - (sectionOrder.get(b) ?? 999);
      return diff !== 0 ? diff : a.localeCompare(b);
    });

    return sortedSections.map((section) => {
      const sectionSeats = bySection.get(section)!;
      const byRow = new Map<string, SeatView[]>();
      let availableCount = 0;

      for (const seat of sectionSeats) {
        if (seat.effectiveStatus === 'AVAILABLE') {
          availableCount += 1;
        }
        const rowList = byRow.get(seat.rowLabel) ?? [];
        rowList.push(seat);
        byRow.set(seat.rowLabel, rowList);
      }

      const sortedRows = Array.from(byRow.keys())
        .sort((a, b) => a.localeCompare(b))
        .map((rowLabel) => ({
          rowLabel,
          seats: byRow.get(rowLabel)!.sort((a, b) => a.seatNumber - b.seatNumber),
        }));

      const firstSeat = sectionSeats[0];
      return {
        section,
        tier: firstSeat ? tiersById.get(firstSeat.tierId) : undefined,
        availableCount,
        rows: sortedRows,
      };
    });
  }, [seats, tiersById]);

  if (sections.length === 0) {
    return null;
  }

  return (
    <section
      aria-label="Peta kursi interaktif"
      className="rounded-lg border border-border bg-surface p-4 sm:p-5"
    >
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-display text-lg font-bold text-ink">Peta Kursi</h2>
          <p className="text-sm text-ink-secondary">
            Pilih kursi yang tersedia. Status diperbarui secara langsung.
          </p>
        </div>

        <ul
          aria-label="Legenda status kursi"
          className="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-ink"
        >
          <li className="flex items-center gap-1.5">
            <span
              className="inline-flex h-5 w-5 items-center justify-center rounded border-[1.5px] border-ink bg-surface font-mono text-[10px] font-semibold"
              aria-hidden="true"
            >
              1
            </span>
            <span>Tersedia</span>
          </li>
          <li className="flex items-center gap-1.5">
            <span
              className="inline-flex h-5 w-5 items-center justify-center rounded bg-vermilion text-surface"
              aria-hidden="true"
            >
              <Check className="h-3.5 w-3.5 stroke-[2.5]" />
            </span>
            <span>Dipilih</span>
          </li>
          <li className="flex items-center gap-1.5">
            <span
              className="inline-flex h-5 w-5 items-center justify-center rounded border-[1.5px] border-dashed border-held-border bg-held-bg text-held-ink"
              aria-hidden="true"
            >
              <Lock className="h-3 w-3 stroke-[2.25]" />
            </span>
            <span>Ditahan</span>
          </li>
          <li className="flex items-center gap-1.5">
            <span
              className="inline-flex h-5 w-5 items-center justify-center rounded border border-border bg-sold-bg text-sold-ink"
              aria-hidden="true"
            >
              <X className="h-3 w-3 stroke-[2.25]" />
            </span>
            <span>Terjual</span>
          </li>
        </ul>
      </div>

      <div className="mb-6 flex justify-center">
        <div className="stage-trapezoid w-full max-w-md border-b-4 border-vermilion bg-muted px-6 py-2.5 text-center font-mono text-xs font-semibold uppercase tracking-[0.18em] text-ink">
          STAGE / PANGGUNG
        </div>
      </div>

      <div className="flex flex-col gap-6">
        {sections.map(({ section, tier, availableCount, rows }) => (
          <div
            key={section}
            className="border-t border-border pt-4 first:border-t-0 first:pt-0"
          >
            <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
              <div className="flex items-baseline gap-2.5">
                <h3 className="font-display text-base font-bold text-ink">
                  {tier?.name ?? section}
                </h3>
                <span className="font-mono text-xs font-medium text-ink-secondary tabular-nums">
                  {section}
                </span>
              </div>
              <div className="flex items-baseline gap-3 font-mono text-xs tabular-nums">
                {tier && (
                  <span className="font-semibold text-ink">{formatIdr(tier.priceIdr)}</span>
                )}
                <span className="text-ink-secondary">{availableCount} tersedia</span>
              </div>
            </div>

            <div className="overflow-x-auto pb-2">
              <div className="inline-flex min-w-full flex-col gap-2">
                {rows.map((row) => (
                  <div key={row.rowLabel} className="flex items-center gap-2">
                    <span
                      className="w-6 shrink-0 text-center font-mono text-xs font-bold text-ink-secondary"
                      aria-hidden="true"
                    >
                      {row.rowLabel}
                    </span>
                    <div className="flex items-center gap-1.5">
                      {row.seats.map((seat) => {
                        const isSelected =
                          selectedSet.has(seat.id) && seat.effectiveStatus === 'AVAILABLE';
                        const visualState: VisualSeatState = isSelected
                          ? 'SELECTED'
                          : seat.effectiveStatus;
                        const limitBlocked =
                          visualState === 'AVAILABLE' && !canSelectMore && !readOnly;
                        const isDisabled =
                          readOnly ||
                          visualState === 'HELD' ||
                          visualState === 'SOLD' ||
                          limitBlocked;

                        const seatCode = formatSeatCode(seat.rowLabel, seat.seatNumber);
                        const numLabel = String(seat.seatNumber).padStart(2, '0');
                        const tierLabel = tier?.name ?? section;
                        const priceLabel = tier ? `, ${formatIdr(tier.priceIdr)}` : '';
                        const ariaStatus = getSeatAriaStatus(visualState, limitBlocked);

                        let stateClasses = '';
                        if (visualState === 'AVAILABLE') {
                          stateClasses = limitBlocked
                            ? 'border-[1.5px] border-border bg-surface text-ink-secondary opacity-55'
                            : 'border-[1.5px] border-ink bg-surface text-ink hover:bg-muted active:bg-ink active:text-surface';
                        } else if (visualState === 'SELECTED') {
                          stateClasses =
                            'border-[1.5px] border-vermilion bg-vermilion font-bold text-surface hover:border-vermilion-hover hover:bg-vermilion-hover';
                        } else if (visualState === 'HELD') {
                          stateClasses =
                            'border-[1.5px] border-dashed border-held-border bg-held-bg text-held-ink';
                        } else {
                          stateClasses =
                            'border border-border bg-sold-bg text-sold-ink cursor-not-allowed';
                        }

                        return (
                          <button
                            key={seat.id}
                            type="button"
                            data-seat-status={visualState}
                            aria-label={`Kursi ${seatCode}, ${tierLabel}${priceLabel}, ${ariaStatus}`}
                            aria-pressed={
                              visualState === 'AVAILABLE' || visualState === 'SELECTED'
                                ? isSelected
                                : undefined
                            }
                            disabled={isDisabled}
                            onClick={() => {
                              if (
                                readOnly ||
                                visualState === 'HELD' ||
                                visualState === 'SOLD' ||
                                limitBlocked
                              ) {
                                return;
                              }
                              onToggleSeat(seat.id);
                            }}
                            title={`Kursi ${seatCode} · ${ariaStatus}`}
                            className={`inline-flex h-[38px] min-w-[38px] shrink-0 flex-col items-center justify-center rounded text-[11px] leading-none transition-colors ${stateClasses}`}
                          >
                            {visualState === 'SELECTED' ? (
                              <>
                                <Check className="h-3 w-3 stroke-[2.75]" aria-hidden="true" />
                                <span className="font-mono text-[10px] tabular-nums">
                                  {numLabel}
                                </span>
                              </>
                            ) : visualState === 'HELD' ? (
                              <>
                                <Lock className="h-3 w-3 stroke-[2.25]" aria-hidden="true" />
                                <span className="sr-only">Ditahan</span>
                              </>
                            ) : visualState === 'SOLD' ? (
                              <>
                                <X className="h-3.5 w-3.5 stroke-[2.25]" aria-hidden="true" />
                                <span className="sr-only">Terjual</span>
                              </>
                            ) : (
                              <span className="font-mono text-[11px] font-semibold tabular-nums">
                                {numLabel}
                              </span>
                            )}
                          </button>
                        );
                      })}
                    </div>
                    <span
                      className="w-6 shrink-0 text-center font-mono text-xs font-bold text-ink-secondary"
                      aria-hidden="true"
                    >
                      {row.rowLabel}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}
