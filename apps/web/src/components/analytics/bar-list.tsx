/**
 * Horizontal bars for one measure: a single hue (magnitude), thin, rounded at the data end, with the
 * value as text beside each bar so nothing depends on colour or length alone.
 */
export function BarList({
  rows,
  label,
  max,
}: {
  rows: { key: string; label: string; value: number; note?: string }[];
  label: string;
  max?: number;
}) {
  const top = max ?? Math.max(1, ...rows.map((r) => r.value));
  return (
    <ul aria-label={label} className="space-y-2">
      {rows.map((r) => (
        <li
          key={r.key}
          className="grid grid-cols-[minmax(7rem,12rem)_1fr_auto] items-center gap-3 text-sm"
          title={`${r.label}: ${r.value}`}
        >
          <span className="truncate text-slate-700">{r.label}</span>
          <span className="h-2.5 rounded-full bg-slate-100" aria-hidden="true">
            <span
              className="block h-2.5 rounded-full bg-indigo-600"
              style={{ width: `${r.value ? Math.max(2, (r.value / top) * 100) : 0}%` }}
            />
          </span>
          <span className="tabular-nums text-slate-900">
            {r.value}
            {r.note && <span className="ml-1 text-xs text-slate-500">{r.note}</span>}
          </span>
        </li>
      ))}
    </ul>
  );
}

export function Stat({ label, value, hint, tone }: { label: string; value: string; hint?: string; tone?: 'warn' }) {
  return (
    <div className="rounded-lg border border-slate-200 bg-white p-4">
      <div className="text-xs text-slate-500">{label}</div>
      <div className={`mt-1 text-2xl font-semibold tabular-nums ${tone === 'warn' ? 'text-red-700' : 'text-slate-900'}`}>{value}</div>
      {hint && <div className="mt-1 text-xs text-slate-500">{hint}</div>}
    </div>
  );
}
