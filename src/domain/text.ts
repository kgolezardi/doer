export function normalizeEntityText(value: string): string {
  return value.trim().replace(/\s+/g, ' ');
}
