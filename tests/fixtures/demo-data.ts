import fixture from './demo.backup.json';
import { addDays } from '../../src/shared/date';
import { parseBackup } from '../../src/shared/backup';
import type { DoerBackupV1, DomainState, LocalDate } from '../../src/shared/types';

const parsedFixture = parseBackup(fixture);

function dayDifference(from: LocalDate, to: LocalDate): number {
  const fromTime = new Date(`${from}T12:00:00`).getTime();
  const toTime = new Date(`${to}T12:00:00`).getTime();
  return Math.round((toTime - fromTime) / 86_400_000);
}

function earliestRecordedDay(backup: DoerBackupV1, today: LocalDate): LocalDate {
  const days = [
    ...backup.data.moves.map((move) => move.day),
    ...backup.data.statuses.map((status) => status.day),
    ...backup.data.plays.flatMap((play) => play.completedOn ? [play.completedOn] : []),
  ];
  return days.length > 0 ? days.sort()[0] : today;
}

export function loadDemoFixture(today: LocalDate): { backup: DoerBackupV1; data: DomainState } {
  const backup = structuredClone(parsedFixture);
  const offset = dayDifference(backup.timer.day, today);
  const shift = (day: LocalDate) => addDays(day, offset);

  backup.data.moves.forEach((move) => { move.day = shift(move.day); });
  backup.data.statuses.forEach((status) => { status.day = shift(status.day); });
  backup.data.plays.forEach((play) => {
    if (play.completedOn) play.completedOn = shift(play.completedOn);
  });
  backup.timer.day = today;

  return {
    backup,
    data: {
      revision: 0,
      today,
      earliestRecordedDay: earliestRecordedDay(backup, today),
      ...backup.data,
    },
  };
}

export function loadDemoData(today: LocalDate): DomainState {
  return loadDemoFixture(today).data;
}
