// Keep absolute instants in draft snapshots. Only the datetime-local control
// speaks wall time, so a restored draft survives a change of device time zone.
export function scheduleInstant(value: string | null | undefined) {
  return value && Number.isFinite(Date.parse(value))
    ? new Date(value).toISOString()
    : "";
}

export function localScheduleInput(instant: string) {
  const date = new Date(instant);
  if (!Number.isFinite(date.getTime())) return "";
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000)
    .toISOString()
    .slice(0, 16);
}

export function readLocalSchedule(value: string) {
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(value)) return "";
  const instant = scheduleInstant(value);
  // A clock time skipped by a daylight-saving transition must not silently move.
  return localScheduleInput(instant) === value ? instant : "";
}

export function defaultPublicationScan(instant: string) {
  const requested = new Date(instant);
  const scan = new Date(instant);
  scan.setUTCHours(12, 0, 0, 0);
  if (scan < requested) scan.setUTCDate(scan.getUTCDate() + 1);
  return scan.toISOString();
}
