/**
 * PART 2 - implement this.
 *
 * Return the UK calendar date ("YYYY-MM-DD") on which an order that our
 * prescriber approved at `approvedAt` will be dispatched by the pharmacy.
 *
 * Rules:
 *  - The pharmacy dispatches Monday to Friday only.
 *  - Orders approved BEFORE 12:00 (midday) UK time on a dispatch day go out
 *    the same day. At 12:00 or later, they go out on the next dispatch day.
 *  - `closures` lists extra closed dates ("YYYY-MM-DD", UK dates), e.g. bank
 *    holidays and Christmas. A closed date is never a dispatch day.
 *  - "UK time" means Europe/London, so remember GMT in winter and BST
 *    (GMT+1) in summer. The server itself runs in UTC.
 *
 * You may not add new npm dependencies for this part.
 */
export function nextDispatchDate(
  approvedAt: Date,
  closures: string[] = [],
): string {
  const formatter = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/London",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    hourCycle: "h23",
  });

  const parts = formatter.formatToParts(approvedAt);

  const year = Number(parts.find((p) => p.type === "year")?.value);
  const month = Number(parts.find((p) => p.type === "month")?.value);
  const day = Number(parts.find((p) => p.type === "day")?.value);
  const hour = Number(parts.find((p) => p.type === "hour")?.value);

  const candidate = new Date(Date.UTC(year, month - 1, day));
  const closedDates = new Set(closures);

  // Approvals at midday or later move to the following day.
  if (hour >= 12) {
    candidate.setUTCDate(candidate.getUTCDate() + 1);
  }

  // Move forward until an open weekday is found.
  while (true) {
    const weekday = candidate.getUTCDay();
    const date = candidate.toISOString().slice(0, 10);

    const isWeekend = weekday === 0 || weekday === 6;
    const isClosed = closedDates.has(date);

    if (!isWeekend && !isClosed) {
      return date;
    }

    candidate.setUTCDate(candidate.getUTCDate() + 1);
  }
}