import type { LocalDate } from './types';

const DAY_MS = 86_400_000;

export function toLocalDate(date: Date): LocalDate {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function fromLocalDate(day: LocalDate): Date {
  const [year, month, date] = day.split('-').map(Number);
  return new Date(year, month - 1, date, 12, 0, 0, 0);
}

export function addDays(day: LocalDate, amount: number): LocalDate {
  const date = fromLocalDate(day);
  date.setDate(date.getDate() + amount);
  return toLocalDate(date);
}

export function compareDays(a: LocalDate, b: LocalDate): number {
  return a.localeCompare(b);
}

export function daysBetween(start: LocalDate, end: LocalDate): LocalDate[] {
  const result: LocalDate[] = [];
  for (let day = start; compareDays(day, end) <= 0; day = addDays(day, 1)) {
    result.push(day);
  }
  return result;
}

export function startOfWeek(day: LocalDate): LocalDate {
  const date = fromLocalDate(day);
  const weekday = date.getDay();
  const delta = weekday === 0 ? -6 : 1 - weekday;
  return addDays(day, delta);
}

export function endOfWeek(day: LocalDate): LocalDate {
  return addDays(startOfWeek(day), 6);
}

export function startOfMonth(day: LocalDate): LocalDate {
  const date = fromLocalDate(day);
  return toLocalDate(new Date(date.getFullYear(), date.getMonth(), 1, 12));
}

export function endOfMonth(day: LocalDate): LocalDate {
  const date = fromLocalDate(day);
  return toLocalDate(new Date(date.getFullYear(), date.getMonth() + 1, 0, 12));
}

export function formatDay(day: LocalDate, options?: Intl.DateTimeFormatOptions): string {
  return new Intl.DateTimeFormat('en-CA', options ?? {
    weekday: 'short', month: 'short', day: 'numeric',
  }).format(fromLocalDate(day));
}

export function formatPeriod(start: LocalDate, end: LocalDate): string {
  const first = fromLocalDate(start);
  const last = fromLocalDate(end);
  const sameMonth = first.getMonth() === last.getMonth() && first.getFullYear() === last.getFullYear();
  if (sameMonth) {
    return `${first.toLocaleDateString('en-CA', { month: 'long' })} ${first.getDate()}–${last.getDate()}, ${last.getFullYear()}`;
  }
  return `${first.toLocaleDateString('en-CA', { month: 'short', day: 'numeric' })} – ${last.toLocaleDateString('en-CA', { month: 'short', day: 'numeric', year: 'numeric' })}`;
}

export function nowMs(): number {
  return Date.now();
}

export { DAY_MS };
