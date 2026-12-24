/**
 * An epoch time as `YYYY-MM-DD`, in UTC. THE UNIT IS SECONDS, because that is what every stored timestamp here is
 * (`connections.last_synced_at`, a Consent's `valid_until`, `rate_limited_at`). It was written five times, three in
 * seconds and two in milliseconds, and a caller that passes the other unit gets a date in January 1970 or the year
 * 50000 with nothing to say so. A caller holding milliseconds divides: `isoDay(Date.now() / 1000)`.
 */
export const isoDay = (epochSeconds: number): string => new Date(epochSeconds * 1000).toISOString().slice(0, 10);
