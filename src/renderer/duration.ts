export interface HourMinuteDuration {
  hours: number;
  minutes: number;
}

export function splitAllocation(allocationSeconds: number): HourMinuteDuration {
  const totalMinutes = Math.max(1, Math.round(allocationSeconds / 60));
  return { hours: Math.floor(totalMinutes / 60), minutes: totalMinutes % 60 };
}

export function allocationSecondsFromParts(hours: number, minutes: number): number {
  const totalMinutes = Math.max(1, Math.round(Math.max(0, hours) * 60 + Math.max(0, minutes)));
  return totalMinutes * 60;
}

export function formatAllocation(allocationSeconds: number): string {
  const { hours, minutes } = splitAllocation(allocationSeconds);
  if (!hours) return `${minutes}m`;
  return minutes ? `${hours}h ${minutes}m` : `${hours}h`;
}
