import { choice, integer, invalid, object, text } from './http.js';

const datetime = { type:'string', format:'date-time' };
export const timingFields = {
  runAt: datetime, title:text(160), validUntil:datetime, paused:{type:'boolean'},
  recurrence:{ oneOf:[
    object({kind:choice('interval'),minutes:integer(1,525600)}),
    object({kind:choice('daily','weekly'),timezone:text(100)}),
  ]},
};

export function checkTiming(runAt, validUntil, recurrence) {
  const now = Date.now(), first = Date.parse(runAt);
  if (!Number.isFinite(first) || first <= now || first > now + 366 * 86400000) throw invalid('runAt must be in the next 366 days');
  if (validUntil && Date.parse(validUntil) < first) throw invalid('Validity must include the first run');
  if (recurrence?.timezone) {
    try { new Intl.DateTimeFormat('en', {timeZone:recurrence.timezone}); }
    catch { throw invalid('Unknown schedule time zone'); }
  }
}

// Skip missed occurrences after a worker outage. Calendar schedules retain their local wall-clock hour at DST changes.
export async function nextOccurrence(tx, scheduled, recurrence, anchor = scheduled) {
  if (!recurrence) return null;
  if (recurrence.kind === 'interval') {
    const step = recurrence.minutes * 60000, first = new Date(scheduled).getTime();
    return new Date(first + Math.max(1, Math.floor((Date.now() - first) / step) + 1) * step);
  }
  const days = recurrence.kind === 'weekly' ? 7 : 1;
  const result = await tx.query(`WITH clock AS (
    SELECT $1::timestamptz AT TIME ZONE $2 AS start, now() AT TIME ZONE $2 AS current
  ), candidate AS (
    SELECT start + GREATEST(0,(current::date-start::date)/$3) * $3 * interval '1 day' AS local_time FROM clock
  ) SELECT CASE WHEN local_time AT TIME ZONE $2 > now() THEN local_time
    ELSE local_time + $3 * interval '1 day' END AT TIME ZONE $2 AS next FROM candidate`,
    [anchor ?? scheduled, recurrence.timezone, days]);
  return result.rows[0].next;
}
