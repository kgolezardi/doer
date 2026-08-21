export function formatMenuBarRemaining(remainingMs: number): string {
  const overtime = remainingMs < 0;
  const absoluteSeconds = overtime
    ? Math.floor(Math.abs(remainingMs) / 1000)
    : Math.ceil(remainingMs / 1000);
  const hours = Math.floor(absoluteSeconds / 3600);
  const minutes = Math.floor((absoluteSeconds % 3600) / 60);
  const seconds = absoluteSeconds % 60;
  const clock = hours > 0
    ? `${hours}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`
    : `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
  return overtime ? `−${clock}` : clock;
}
