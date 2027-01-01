export const pageSize = 25;
export const maxPages = 400;
export const sampleSize = 8;
export const rangeMinutes = { "15m": 15, "1h": 60, "24h": 1440 };
export const ranges = Object.keys(rangeMinutes) as (keyof typeof rangeMinutes)[];
