import { ChartColumn, Table2 } from 'lucide-react';
import { motion } from 'motion/react';
import { useState } from 'react';
import type { DayPoint } from '../lib/types';
import { Button } from './ui';

const SERIES = [
  { key: 'requests', label: 'Join requests', color: 'var(--series-1)' },
  { key: 'sent', label: 'Messages sent', color: 'var(--series-2)' },
] as const;

const dayLabel = (day: string) => new Date(`${day}T12:00:00`).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });

/** Picks a round axis maximum that splits into four whole steps. */
function niceMax(value: number) {
  const step = Math.max(1, value / 4);
  const power = 10 ** Math.floor(Math.log10(step));
  const nice = [1, 2, 5, 10].find((n) => n * power >= step)!;
  return nice * power * 4;
}

export function ActivityChart({ data }: { data: DayPoint[] }) {
  const [table, setTable] = useState(false);
  const [active, setActive] = useState<number | null>(null);
  const max = niceMax(Math.max(...data.map((d) => Math.max(d.requests, d.sent))));
  const ticks = [4, 3, 2, 1, 0].map((i) => (max / 4) * i);
  const empty = data.every((d) => !d.requests && !d.sent && !d.failed);
  const point = active === null ? null : data[active];

  return (
    <section className="card p-5">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-semibold">Activity</h2>
          <p className="text-xs text-muted">Last {data.length} days</p>
        </div>
        <div className="flex items-center gap-4">
          {SERIES.map((s) => (
            <span key={s.key} className="flex items-center gap-1.5 text-xs text-muted">
              <span className="size-2.5 rounded-sm" style={{ background: s.color }} />
              {s.label}
            </span>
          ))}
          <Button variant="ghost" size="sm" icon={table ? ChartColumn : Table2} onClick={() => setTable(!table)}>
            {table ? 'Chart' : 'Table'}
          </Button>
        </div>
      </div>

      {table ? (
        <div className="max-h-64 overflow-auto">
          <table className="w-full text-sm tabular-nums">
            <thead className="sticky top-0 bg-surface text-left text-xs text-muted">
              <tr>
                <th className="py-2 font-medium">Day</th>
                <th className="font-medium">Join requests</th>
                <th className="font-medium">Sent</th>
                <th className="font-medium">Failed</th>
              </tr>
            </thead>
            <tbody>
              {[...data].reverse().map((d) => (
                <tr key={d.day} className="border-t border-line">
                  <td className="py-2">{dayLabel(d.day)}</td>
                  <td>{d.requests}</td>
                  <td>{d.sent}</td>
                  <td>{d.failed}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="flex gap-2">
          <div className="flex h-56 flex-col justify-between text-right text-[11px] text-muted tabular-nums">
            {ticks.map((t) => (
              <span key={t} className="h-0 -translate-y-2">
                {t}
              </span>
            ))}
          </div>
          <div className="min-w-0 flex-1">
            <div className="relative h-56" onMouseLeave={() => setActive(null)}>
              {ticks.map((t) => (
                <div key={t} className="absolute inset-x-0 border-t border-line" style={{ bottom: `${(t / max) * 100}%` }} />
              ))}
              {empty && <p className="absolute inset-0 grid place-items-center text-sm text-muted">No activity yet</p>}
              <div className="absolute inset-0 flex">
                {data.map((d, i) => (
                  <div
                    key={d.day}
                    tabIndex={0}
                    aria-label={`${dayLabel(d.day)}: ${d.requests} join requests, ${d.sent} sent, ${d.failed} failed`}
                    onMouseEnter={() => setActive(i)}
                    onFocus={() => setActive(i)}
                    onBlur={() => setActive(null)}
                    className="flex h-full flex-1 items-end justify-center gap-0.5 rounded-md px-px transition-colors hover:bg-subtle/60"
                  >
                    {SERIES.map((s) => (
                      <motion.div
                        key={s.key}
                        className="w-full max-w-3 rounded-t-[4px]"
                        style={{ background: s.color }}
                        initial={{ height: 0 }}
                        animate={{ height: `${(d[s.key] / max) * 100}%` }}
                        transition={{ duration: 0.6, delay: i * 0.025, ease: 'easeOut' }}
                      />
                    ))}
                  </div>
                ))}
              </div>
              {point && (
                <div
                  className="pointer-events-none absolute top-1 z-10 w-40 rounded-xl border border-line bg-surface p-3 text-xs shadow-lg"
                  style={active! < data.length / 2 ? { left: `${((active! + 1) / data.length) * 100}%` } : { right: `${((data.length - active!) / data.length) * 100}%` }}
                >
                  <p className="mb-1.5 font-semibold">{dayLabel(point.day)}</p>
                  {SERIES.map((s) => (
                    <p key={s.key} className="flex items-center gap-1.5 text-muted">
                      <span className="size-2 rounded-sm" style={{ background: s.color }} />
                      {s.label}
                      <b className="ml-auto text-ink">{point[s.key]}</b>
                    </p>
                  ))}
                  <p className="mt-1 flex justify-between border-t border-line pt-1 text-muted">
                    Failed <b className="text-ink">{point.failed}</b>
                  </p>
                </div>
              )}
            </div>
            <div className="mt-2 flex justify-between text-[11px] text-muted">
              <span>{dayLabel(data[0].day)}</span>
              <span>{dayLabel(data[Math.floor(data.length / 2)].day)}</span>
              <span>{dayLabel(data.at(-1)!.day)}</span>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
