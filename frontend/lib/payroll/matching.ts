export type InvoiceClassification = "matched" | "under-billed" | "over-billed";
export function streamedDuringPeriod(deposit: bigint, streamStart: number, streamEnd: number, periodStart: number, periodEnd: number): bigint {
  if (periodEnd <= periodStart || streamEnd <= streamStart || deposit < 0n) throw new RangeError("Invalid invoice or stream period");
  const start=Math.max(streamStart,periodStart), end=Math.min(streamEnd,periodEnd);
  if(end<=start)return 0n;
  const duration=BigInt(streamEnd-streamStart);
  return deposit*BigInt(end-streamStart)/duration-deposit*BigInt(start-streamStart)/duration;
}
export function matchInvoice(invoiceAmount: bigint, streamedAmount: bigint, tolerance=1n) {
  const variance=invoiceAmount-streamedAmount;
  return {variance, variancePercent:streamedAmount===0n?(variance===0n?0:null):Number(variance*10000n/streamedAmount)/100,
    classification:variance>tolerance?"over-billed" as const:variance< -tolerance?"under-billed" as const:"matched" as const};
}
