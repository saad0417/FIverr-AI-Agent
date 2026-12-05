import { parse } from "csv-parse/sync";
import { metricInput, stableId, type Metric } from "./domain.ts";

export function readMetricCsv(csv: string): Metric[] {
  const rows = parse(csv, { columns: true, skip_empty_lines: true, bom: true, trim: true, max_record_size: 4096 }) as Record<string, string>[];
  if (!rows.length || rows.length > 1000) throw new Error("Import between 1 and 1,000 metric rows.");
  const numeric = (value: string | undefined) => value === undefined ? NaN : value === "" ? null : /^\d+$/.test(value) ? Number(value) : NaN;
  const normalized = rows.map((row) => {
    const value = metricInput.parse({ ...row, impressions: numeric(row.impressions), clicks: numeric(row.clicks), orders: numeric(row.orders) });
    return { ...value, _id: stableId([value.gig, value.source, value.start, value.end]), capturedAt: new Date().toISOString() };
  });
  return [...new Map(normalized.map((item) => [item._id, item])).values()];
}

const rate = (numerator: number | null, denominator: number | null) =>
  numerator === null || denominator === null || denominator === 0 ? null : numerator / denominator;
const duration = (metric: Metric) => Date.parse(metric.end) - Date.parse(metric.start);

export function analyzeMetrics(metrics: Metric[]) {
  return metrics.map((current) => {
    const previous = metrics.filter((item) =>
      item.gig === current.gig && item.source === current.source && item.end < current.start &&
      duration(item) === duration(current),
    ).sort((a, b) => b.end.localeCompare(a.end))[0];
    const ctr = rate(current.clicks, current.impressions);
    const conversion = rate(current.orders, current.impressions);
    const priorCtr = previous ? rate(previous.clicks, previous.impressions) : null;
    const change = (value: number | null, baseline: number | null) => value === null || baseline === null ? null : value - baseline;
    let recommendation = "Collect another comparable window before attributing changes.";
    if (current.impressions === 0) recommendation = "Check that the gig is published and its category and tags match the requested service.";
    else if (current.impressions !== null && current.impressions >= 30 && ctr !== null && (ctr === 0 || (priorCtr !== null && ctr < priorCtr))) {
      recommendation = "Test a clearer gig card and thumbnail, then compare click-through rate.";
    } else if (current.clicks !== null && current.clicks >= 10 && current.orders === 0) {
      recommendation = "Review the first package's scope, price, and proof. Track qualified buyer questions.";
    }
    return { ...current, ctr, conversion, deltaCtr: change(ctr, priorCtr), baselineEnd: previous?.end ?? null, recommendation };
  });
}
