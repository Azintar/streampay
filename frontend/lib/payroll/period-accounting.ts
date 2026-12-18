import { streamedAt } from "@/lib/oracle";
import type { StreamView } from "@/lib/stream-types";

export interface AccountingEvent {
  seq?: number;
  id?: string;
  event_id?: string;
  name?: string;
  eventType?: string;
  ledger: number;
  ledger_closed_at?: string;
  ledgerClosedAt?: string;
  payload?: Record<string, unknown>;
  data?: Record<string, unknown>;
}

export interface PeriodAccounting {
  streamed: bigint;
  withdrawn: bigint;
  clampedStart: number;
  clampedEnd: number;
}

type Segment = { start: bigint; end: bigint; allocation: bigint; basis: bigint };
const int = (v: unknown): bigint | null => {
  if (typeof v === "bigint") return v;
  if (typeof v === "number" && Number.isSafeInteger(v)) return BigInt(v);
  if (typeof v === "string" && /^-?\d+$/.test(v)) return BigInt(v);
  return null;
};
const field = (d: Record<string, unknown>, ...keys: string[]) => {
  for (const k of keys) if (d[k] !== undefined) return d[k];
  return undefined;
};
const eventTime = (e: AccountingEvent): bigint => {
  const parsed = Date.parse(e.ledger_closed_at ?? e.ledgerClosedAt ?? "");
  if (!Number.isFinite(parsed)) throw new Error("Indexer event has no valid ledger timestamp");
  return BigInt(Math.floor(parsed / 1000));
};

/**
 * Replays the contract's event-sourced accounting schedule. It deliberately
 * refuses incomplete histories: an estimate based only on the current
 * cumulative withdrawn snapshot cannot be assigned to an invoice period.
 */
export function accountStreamPeriod(
  stream: StreamView,
  events: readonly AccountingEvent[],
  periodStart: number,
  periodEnd: number
): PeriodAccounting {
  if (!Number.isSafeInteger(periodStart) || !Number.isSafeInteger(periodEnd) || periodEnd <= periodStart) {
    throw new RangeError("Invoice period must be a valid, increasing UTC interval");
  }
  if (!events.length) throw new Error("Complete indexed stream history is required for period reconciliation");

  const ordered = [...events].sort((a,b) =>
    a.ledger - b.ledger || (a.seq ?? 0) - (b.seq ?? 0) ||
    String(a.event_id ?? a.id ?? "").localeCompare(String(b.event_id ?? b.id ?? ""))
  );
  const seen = new Set<string>();
  let deposit = 0n;
  let start = BigInt(stream.startTime);
  let end = BigInt(stream.endTime);
  let segments: Segment[] = [];
  let pausedAt: bigint | null = null;
  let created = false;
  let withdrawn = 0n;

  const accruedAt = (timestamp: bigint): bigint => {
    const now = pausedAt !== null && timestamp > pausedAt ? pausedAt : timestamp;
    if (!segments.length) {
      const duration = end - start;
      if (duration <= 0n || deposit <= 0n) return 0n;
      return streamedAt(deposit, duration, now <= start ? 0n : now >= end ? duration : now - start);
    }
    return segments.reduce((total, segment) => {
      const elapsed = now <= segment.start ? 0n : now >= segment.end
        ? segment.end - segment.start : now - segment.start;
      return total + streamedAt(segment.allocation, segment.basis > 1n ? segment.basis : 1n, elapsed);
    }, 0n);
  };

  const begin = BigInt(Math.max(periodStart, stream.startTime));
  const finish = BigInt(Math.min(periodEnd, stream.endTime));
  if (finish <= begin) return { streamed: 0n, withdrawn: 0n, clampedStart: Number(begin), clampedEnd: Number(finish) };

  // Events before the invoice start establish the schedule. Events inside
  // the period split the accrual curve at every state transition.
  const startAccruedAt = () => accruedAt(begin);
  let accruedAtStart: bigint | null = null;

  for (const event of ordered) {
    const id = String(event.event_id ?? event.id ?? `${event.ledger}:${event.name ?? event.eventType}`);
    if (seen.has(id)) continue;
    seen.add(id);
    const at = eventTime(event);
    const type = event.name ?? event.eventType ?? "";
    const data = event.payload ?? event.data ?? {};

    if (type === "stream_created" || type === "template_instantiated") {
      created = true;
      deposit = int(data.deposit) ?? deposit;
      start = int(field(data, "start_time", "startTime")) ?? start;
      end = int(field(data, "end_time", "endTime")) ?? end;
    } else if (type === "stream_topped_up") {
      const amount = int(data.amount) ?? 0n;
      const newDeposit = int(field(data, "new_deposit", "newDeposit"));
      const added = newDeposit !== null ? newDeposit - deposit : amount;
      deposit = newDeposit ?? deposit + added;
      const tail = segments[segments.length - 1];
      if (tail) tail.allocation += added;
    } else if (type === "rate_change_accepted") {
      const effective = int(field(data, "effective_from", "effectiveFrom")) ?? at;
      const boundary = effective < start ? start : effective > end ? end : effective;
      const newRate = int(field(data, "new_amount_per_second", "newAmountPerSecond"));
      const reserved = int(field(data, "reserved_at_new_rate", "reservedAtNewRate"));
      const owed = int(field(data, "owed_at_change", "owedAtChange"));
      const newDeposit = int(data.deposit);
      const tailAllocation = reserved ?? (newRate !== null ? newRate * (end - boundary) :
        newDeposit !== null && owed !== null ? newDeposit - owed : null);
      if (tailAllocation === null) throw new Error("Rate-change event is missing its reserved allocation");
      const prior = segments.length ? segments : [{ start, end, allocation: deposit, basis: end - start }];
      segments = prior.filter(s => s.start < boundary).map(s => ({
        ...s, end: s.end < boundary ? s.end : boundary
      })).filter(s => s.end > s.start);
      if (end > boundary) segments.push({ start: boundary, end, allocation: tailAllocation, basis: end - boundary });
      deposit = newDeposit ?? (owed !== null ? owed + tailAllocation : deposit);
    } else if (type === "stream_paused") {
      pausedAt = int(field(data, "paused_at", "pausedAt")) ?? at;
    } else if (type === "stream_resumed") {
      const newEnd = int(field(data, "new_end_time", "newEndTime"));
      let shift = 0n;
      if (newEnd !== null && newEnd > end) shift = newEnd - end;
      else if (pausedAt !== null && pausedAt < end) {
        const from = pausedAt > start ? pausedAt : start;
        if (at > from) shift = at - from;
      }
      if (shift > 0n) {
        start += shift; end += shift;
        segments = segments.map(s => ({ ...s, start: s.start + shift, end: s.end + shift }));
      }
      if (newEnd !== null) end = newEnd;
      pausedAt = null;
    }

    // Withdrawals are assigned by their ledger-closed timestamp, not by
    // subtracting today's cumulative withdrawn snapshot.
    if (at >= begin && at < finish) {
      if (type === "withdrawn" || type === "sponsor_claim") {
        withdrawn += int(data.amount) ?? 0n;
      } else if (type === "batch_withdraw_summary" && Array.isArray(data.settled)) {
        for (const item of data.settled) {
          if (item && typeof item === "object" &&
              String((item as Record<string, unknown>).stream_id ?? (item as Record<string, unknown>).streamId) === stream.id) {
            withdrawn += int((item as Record<string, unknown>).amount) ?? 0n;
          }
        }
      }
    }

    if (!created && at >= begin) {
      throw new Error("Indexer history does not contain the stream creation event");
    }
    if (accruedAtStart === null && at >= begin) accruedAtStart = startAccruedAt();
  }

  if (!created) throw new Error("Indexer history is missing the stream creation event");
  if (accruedAtStart === null) accruedAtStart = startAccruedAt();
  const streamed = accruedAt(finish) - accruedAtStart;
  if (streamed < 0n) throw new Error("Replayed accrual schedule is inconsistent");
  return { streamed, withdrawn, clampedStart: Number(begin), clampedEnd: Number(finish) };
}
