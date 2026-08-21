import { addDays, toLocalDate } from '../shared/date';
import type { Block, Play, DailyStatus, DoerSnapshot, Move, Pursuit } from '../shared/types';

const USER_ID = '00000000-0000-4000-8000-000000000001';
const iso = new Date().toISOString();
const entityId = (group: number, index: number) => `00000000-0000-4${String(group).padStart(3, '0')}-8000-${String(index).padStart(12, '0')}`;

const pursuitNames = [
  'Build my professional network',
  'Stay ready for interviews',
  'Apply to companies',
  'Read books about business and life',
  'Build things and expand my practical AI use',
  'Stay current on tech and business',
  'Deepen my understanding of Shopify and our technical stack',
  'Level up data, harness, and analysis work',
  'Understand customers deeply',
  'Learn more about marketing and design',
  'Train at the gym',
];

const playSeeds: Array<[number, string, Play['bucket']]> = [
  [0, 'Review my connections list, connect with everyone remaining, and send five messages', 'now'],
  [0, 'Connect with 20 more people', 'later'],
  [1, 'Complete one mock interview question, regardless of category', 'now'],
  [2, 'Update my résumé and keep the positioning mostly IC', 'now'],
  [3, 'Read 10 pages of The Hard Thing About Hard Things', 'now'],
  [3, 'Start Life at the Speed of Play', 'later'],
  [4, 'Choose the next useful thing to build', 'now'],
  [4, 'Sketch the first Doer flow', 'played'],
  [5, 'Read X for 20 minutes', 'now'],
  [5, 'Read Stratechery for 40 minutes', 'now'],
  [6, 'Review Shopify’s latest edition', 'now'],
  [6, 'Analyze how the CradleSloth renderer uses the SDK', 'later'],
  [7, 'Analyze the bundle recommendation A/B test results', 'now'],
  [8, 'Read 30 support conversations', 'now'],
  [10, 'Complete a gym session', 'now'],
];

const blockSeeds: Array<[string, number]> = [
  ['Fast Bundle', 9.5 * 3600],
  ['Gym / Rest / Building', 2 * 3600],
  ['Reading & Stratechery', 1.5 * 3600],
  ['Interview Prep', 3600],
  ['Connections', 30 * 60],
  ['Applications', 30 * 60],
];

function base(id: string) {
  return { id, userId: USER_ID, createdAt: iso, updatedAt: iso, deletedAt: null };
}

export function createSeedData(today = toLocalDate(new Date())): DoerSnapshot {
  const pursuits: Pursuit[] = pursuitNames.map((name, index) => ({
    ...base(entityId(1, index + 1)), name, sortOrder: index, archivedAt: null,
  }));

  const bucketOrders = new Map<string, number>();
  let nowSortOrder = 0;
  const plays: Play[] = playSeeds.map(([pursuitIndex, text, bucket], index) => {
    const orderKey = `${pursuitIndex}:${bucket}`;
    const sortOrder = bucketOrders.get(orderKey) ?? 0;
    bucketOrders.set(orderKey, sortOrder + 1);
    return {
      ...base(entityId(2, index + 1)),
      pursuitId: pursuits[pursuitIndex].id,
      text,
      bucket,
      sortOrder,
      nowSortOrder: bucket === 'now' ? nowSortOrder++ : null,
      recurrence: text === 'Complete a gym session' ? 'daily' : null,
      completedOn: null,
    };
  });

  const blocks: Block[] = blockSeeds.map(([name, allocationSeconds], index) => ({
    ...base(entityId(3, index + 1)), name, allocationSeconds, sortOrder: index,
  }));

  const statuses: DailyStatus[] = [];
  const moves: Move[] = [];
  let statusIndex = 1;
  let moveIndex = 1;

  const addStatus = (pursuitIndex: number, day: string, status: DailyStatus['status']) => {
    statuses.push({
      ...base(entityId(4, statusIndex++)), pursuitId: pursuits[pursuitIndex].id, day, status,
    });
  };
  const addMove = (pursuitIndex: number, day: string, text: string) => {
    moves.push({
      ...base(entityId(5, moveIndex++)), pursuitId: pursuits[pursuitIndex].id, day, text, sortOrder: moveIndex,
    });
  };

  for (let offset = 0; offset < 60; offset += 1) {
    const day = addDays(today, -offset);
    if (offset % 3 === 0) {
      addStatus(3, day, 'moved');
      addMove(3, day, offset % 9 === 0 ? '  READ   10 PAGES  ' : 'Read 10 pages');
    }
    if (offset % 4 === 1) {
      addStatus(5, day, 'moved');
      addMove(5, day, 'Read Stratechery for 40 minutes');
    }
    if (offset % 7 === 2) {
      addStatus(1, day, 'moved');
      addMove(1, day, 'Completed one mock interview question');
    }
    if (offset % 5 === 1) {
      addStatus(8, day, 'moved');
      addMove(8, day, 'Read 30 support conversations');
    }
    if (offset % 2 === 0) {
      addStatus(10, day, 'moved');
      addMove(10, day, 'Gym session');
    }
    if (offset % 6 === 4) {
      addStatus(6, day, 'moved');
      addMove(6, day, 'Reviewed Shopify’s latest edition');
    }
    if (offset % 8 === 3) addStatus(7, day, 'thought');
    if (offset % 9 === 5) addStatus(4, day, 'thought');
    if (offset % 10 === 0) addStatus(0, day, 'thought');
  }

  return {
    demoToday: today,
    minDay: addDays(today, -59),
    pursuits,
    plays,
    moves,
    statuses,
    blocks,
  };
}
