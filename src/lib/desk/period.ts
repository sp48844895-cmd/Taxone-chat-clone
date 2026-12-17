/** The dates a books question is about: "11 dec", "1-15 dec", "16-31", "1 dec se 15 dec", "aaj", "pichle hafte", "nov". */

import { indiaDate } from "./nlu";

export type Period = { from: string; to: string; label: string };

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const MONTH_NAMES = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const MONTH_WORD = "(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)(?:uary|ruary|ch|il|e|y|ust|t|tember|ober|ember)?\\.?";

function iso(year: number, month: number, day: number): string {
  if (month < 1 || month > 12 || day < 1 || day > 31) return "";
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCMonth() !== month - 1) return "";
  return date.toISOString().slice(0, 10);
}

function lastDay(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function shiftDays(date: string, days: number): string {
  const value = new Date(date + "T00:00:00Z");
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

function fullYear(written: string | undefined, fallback: number): number {
  if (!written) return fallback;
  const value = Number(written);
  return value < 100 ? 2000 + value : value;
}

/** "11 Dec 2026". */
export function periodDate(date: string): string {
  const [year, month, day] = date.split("-");
  return day && month && year ? day + " " + (MONTH_NAMES[Number(month) - 1] ?? "").slice(0, 3) + " " + year : date;
}

function span(from: string, to: string, label = ""): Period {
  const [a, b] = from <= to ? [from, to] : [to, from];
  return { from: a, to: b, label: label || (a === b ? periodDate(a) : periodDate(a) + " se " + periodDate(b)) };
}

function monthPeriod(year: number, month: number): Period {
  return span(iso(year, month, 1), iso(year, month, lastDay(year, month)), MONTH_NAMES[month - 1] + " " + year);
}

/** A month named without a year is the latest one that has started. */
function monthYear(month: number, now: Date, written?: string): number {
  const [year, current] = indiaDate(now).split("-").map(Number) as [number, number];
  if (written) return fullYear(written, year);
  return month > current ? year - 1 : year;
}

/** A day without a year is the latest such day that is not in the future. */
function dayYear(month: number, day: number, now: Date, written?: string): number {
  const today = indiaDate(now);
  const year = Number(today.slice(0, 4));
  if (written) return fullYear(written, year);
  const candidate = iso(year, month, day);
  return candidate && candidate > today ? year - 1 : year;
}

/** Dates written in the text, in the order they appear. */
export function datesIn(text: string, now: Date): string[] {
  const found: { at: number; date: string }[] = [];
  for (const match of text.matchAll(/\b(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{2,4})\b/g)) {
    const date = iso(fullYear(match[3], 0), Number(match[2]), Number(match[1]));
    if (date) found.push({ at: match.index ?? 0, date });
  }
  for (const match of text.matchAll(new RegExp("\\b(\\d{1,2})(?:st|nd|rd|th)?\\s*(?:of\\s+)?" + MONTH_WORD + "(?:\\s*,?\\s*(20\\d{2}))?\\b", "gi"))) {
    const month = MONTHS.indexOf(match[2]!.toLowerCase()) + 1;
    const day = Number(match[1]);
    const date = iso(dayYear(month, day, now, match[3]), month, day);
    if (date) found.push({ at: match.index ?? 0, date });
  }
  for (const match of text.matchAll(new RegExp("\\b" + MONTH_WORD + "\\s+(\\d{1,2})(?:st|nd|rd|th)?\\b(?![\\-\\/.]?\\d)(?:\\s*,?\\s*(20\\d{2}))?", "gi"))) {
    const month = MONTHS.indexOf(match[1]!.toLowerCase()) + 1;
    const day = Number(match[2]);
    const date = iso(dayYear(month, day, now, match[3]), month, day);
    if (date && !found.some((item) => Math.abs(item.at - (match.index ?? 0)) < 8)) found.push({ at: match.index ?? 0, date });
  }
  return found.sort((a, b) => a.at - b.at).map((item) => item.date);
}

/**
 * Days of one month: "1-15 dec", "1 se 15 december", "16 to 31 tak", "16-31".
 * Without a month name the second day must be above 12, else "11-12" is read as 11 December.
 */
export function daySpan(text: string, now: Date): Period | null {
  const pattern = new RegExp(
    "(?:^|[^\\d\\/.\\-])(\\d{1,2})(?:st|nd|rd|th)?\\s*(?:-|–|—|to|se|till|until)\\s*(\\d{1,2})(?:st|nd|rd|th)?(?![\\d\\/.]|-\\d)(?:\\s*(?:tak|tk|tarikh|tareekh|date))?(?:\\s*(?:of\\s+)?" + MONTH_WORD + "(?:\\s*,?\\s*(20\\d{2}))?)?",
    "i",
  );
  const match = text.match(pattern);
  if (!match) return null;
  const first = Number(match[1]);
  const second = Number(match[2]);
  const monthWord = match[3]?.toLowerCase();
  const dayWords = /\b(tarikh|tareekh|date|tak|tk)\b/i.test(match[0]);
  if (!(first >= 1 && second <= 31 && first < second)) return null;
  if (!monthWord && second <= 12 && !dayWords) return null;
  const today = indiaDate(now);
  const [year, current] = today.split("-").map(Number) as [number, number];
  const month = monthWord ? MONTHS.indexOf(monthWord) + 1 : current;
  const y = monthWord ? monthYear(month, now, match[4]) : year;
  const end = Math.min(second, lastDay(y, month));
  const from = iso(y, month, first);
  const to = iso(y, month, end);
  return from && to ? span(from, to) : null;
}

/** The period the text asks about, or null when it names none. */
export function readPeriod(text: string, now: Date): Period | null {
  const lower = " " + text.toLowerCase() + " ";
  const today = indiaDate(now);
  const days = daySpan(text, now);
  if (days) return days;
  const dates = datesIn(text, now);
  if (dates.length >= 2) return span(dates[0]!, dates[1]!);
  if (dates.length === 1) {
    if (/\b(se|from|since)\b/.test(lower) && !/\b(tak|till|until|to)\b/.test(lower)) return span(dates[0]!, today);
    if (/\b(tak|till|until|upto|up to)\b/.test(lower) && !/\b(se|from|since)\b/.test(lower)) return span("2000-01-01", dates[0]!, periodDate(dates[0]!) + " tak");
    return span(dates[0]!, dates[0]!);
  }
  if (/\b(aaj|today|aj)\b/.test(lower)) return span(today, today, "Aaj (" + periodDate(today) + ")");
  if (/\b(parso|parson)\b/.test(lower)) {
    const day = shiftDays(today, -2);
    return span(day, day, "Parso (" + periodDate(day) + ")");
  }
  if (/\b(kal|yesterday)\b/.test(lower)) {
    const day = shiftDays(today, -1);
    return span(day, day, "Kal (" + periodDate(day) + ")");
  }
  const lastDays = lower.match(/\b(?:last|pichle|pichhle)\s+(\d{1,3})\s*(?:days|din)\b/);
  if (lastDays) {
    const count = Math.max(1, Math.min(366, Number(lastDays[1])));
    return span(shiftDays(today, -(count - 1)), today, "Pichle " + count + " din");
  }
  const weekday = (new Date(today + "T00:00:00Z").getUTCDay() + 6) % 7;
  if (/\b(last week|pichle hafte|pichhle hafte|pichla hafta|pichhla hafta|previous week)\b/.test(lower)) {
    const start = shiftDays(today, -weekday - 7);
    return span(start, shiftDays(start, 6), "Pichla hafta (" + periodDate(start) + " se " + periodDate(shiftDays(start, 6)) + ")");
  }
  if (/\b(this week|is hafte|iss hafte|is week|ye hafta|yeh hafta)\b/.test(lower)) {
    const start = shiftDays(today, -weekday);
    return span(start, today, "Is hafte (" + periodDate(start) + " se " + periodDate(today) + ")");
  }
  const [year, month] = today.split("-").map(Number) as [number, number];
  if (/\b(last month|pichle mahine|pichhle mahine|pichla mahina|pichhla mahina|previous month)\b/.test(lower)) {
    return month === 1 ? monthPeriod(year - 1, 12) : monthPeriod(year, month - 1);
  }
  if (/\b(this month|is mahine|iss mahine|is month|ye mahina|yeh mahina)\b/.test(lower)) return monthPeriod(year, month);
  const named = lower.match(new RegExp("\\b" + MONTH_WORD + "(?:\\s*,?\\s*(20\\d{2}))?\\b"));
  // "may" alone is also a Hindi word ("main" / "me"), so it needs a year.
  if (named && (named[1] !== "may" || named[2] || /\bmay\s+(?:month|mahine|mahina)\b/.test(lower))) {
    const m = MONTHS.indexOf(named[1]!) + 1;
    return monthPeriod(monthYear(m, now, named[2]), m);
  }
  return null;
}

export function inPeriod(date: string, period: Period | null): boolean {
  return !period || (date >= period.from && date <= period.to);
}
