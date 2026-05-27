// Library + Forgetting curve module
// Data is persisted in localStorage so the child's progress survives page reloads.

export type ItemType = 'word' | 'sentence';

export interface LibraryItem {
  id: string;
  type: ItemType;
  english: string;
  chinese: string;
  addedAt: number;
  lastReviewedAt: number;   // 0 = never
  reviewCount: number;
  correctCount: number;
  errorCount: number;
  level: number;            // 0..5 mastery level
  nextReviewAt: number;     // when this item is due for review (timestamp)
}

const STORAGE_KEY = 'ket-game-library-v1';

// Ebbinghaus-inspired intervals in days for each mastery level.
// level 0 -> review tomorrow, level 5 -> review in a month.
const REVIEW_INTERVALS_DAYS = [1, 2, 4, 7, 15, 30];

const DAY_MS = 24 * 60 * 60 * 1000;

function makeId(type: ItemType, english: string): string {
  return `${type}::${english.toLowerCase().trim()}`;
}

function loadAll(): Record<string, LibraryItem> {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    return JSON.parse(raw);
  } catch {
    return {};
  }
}

function saveAll(map: Record<string, LibraryItem>): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(map));
  } catch {
    // ignore quota errors
  }
}

export function getAllItems(): LibraryItem[] {
  const map = loadAll();
  return Object.values(map).sort((a, b) => b.addedAt - a.addedAt);
}

export function getItemById(id: string): LibraryItem | undefined {
  return loadAll()[id];
}

/** Add or update items based on a list of (type, english, chinese) triples. */
export function upsertItems(
  items: { type: ItemType; english: string; chinese: string }[]
): LibraryItem[] {
  const map = loadAll();
  const now = Date.now();
  const out: LibraryItem[] = [];

  for (const it of items) {
    const id = makeId(it.type, it.english);
    const existing = map[id];
    if (existing) {
      // Refresh chinese in case user updated it
      existing.chinese = it.chinese;
      out.push(existing);
    } else {
      const fresh: LibraryItem = {
        id,
        type: it.type,
        english: it.english,
        chinese: it.chinese,
        addedAt: now,
        lastReviewedAt: 0,
        reviewCount: 0,
        correctCount: 0,
        errorCount: 0,
        level: 0,
        nextReviewAt: now,  // due immediately on first add
      };
      map[id] = fresh;
      out.push(fresh);
    }
  }

  saveAll(map);
  return out;
}

/** Update an item's review state after answering. */
export function recordAnswer(
  type: ItemType,
  english: string,
  chinese: string,
  isCorrect: boolean
): void {
  const map = loadAll();
  const id = makeId(type, english);
  let item = map[id];
  const now = Date.now();

  if (!item) {
    // First-time encounter: create it on the fly
    item = {
      id,
      type,
      english,
      chinese,
      addedAt: now,
      lastReviewedAt: 0,
      reviewCount: 0,
      correctCount: 0,
      errorCount: 0,
      level: 0,
      nextReviewAt: now,
    };
  }

  item.reviewCount += 1;
  item.lastReviewedAt = now;

  if (isCorrect) {
    item.correctCount += 1;
    item.level = Math.min(REVIEW_INTERVALS_DAYS.length - 1, item.level + 1);
  } else {
    item.errorCount += 1;
    // Drop one level on mistake (stays >= 0)
    item.level = Math.max(0, item.level - 1);
  }

  const intervalDays = REVIEW_INTERVALS_DAYS[item.level];
  item.nextReviewAt = now + intervalDays * DAY_MS;
  map[id] = item;
  saveAll(map);
}

/** Items currently due for review (nextReviewAt <= now). */
export function getDueItems(): LibraryItem[] {
  const now = Date.now();
  return getAllItems()
    .filter(it => it.nextReviewAt <= now)
    .sort((a, b) => {
      // wrong-heavy items first
      const diff = b.errorCount - a.errorCount;
      return diff !== 0 ? diff : a.nextReviewAt - b.nextReviewAt;
    });
}

/** Items the child has gotten wrong at least once — the "review notebook". */
export function getNotebookItems(): LibraryItem[] {
  return getAllItems().filter(it => it.errorCount > 0);
}

/** Stats summary. */
export function getStats(): {
  total: number;
  due: number;
  notebook: number;
  mastered: number;
} {
  const all = getAllItems();
  const now = Date.now();
  return {
    total: all.length,
    due: all.filter(it => it.nextReviewAt <= now).length,
    notebook: all.filter(it => it.errorCount > 0).length,
    mastered: all.filter(it => it.level >= 4).length,
  };
}

/** Human-readable next review label. */
export function formatNextReview(item: LibraryItem): string {
  const now = Date.now();
  const diff = item.nextReviewAt - now;
  if (diff <= 0) return '今天复习';
  const days = Math.ceil(diff / DAY_MS);
  if (days <= 1) return '明天复习';
  if (days < 7) return `${days} 天后复习`;
  if (days < 30) return `${Math.ceil(days / 7)} 周后复习`;
  return `${Math.ceil(days / 30)} 个月后复习`;
}

export function levelLabel(level: number): string {
  return ['🌱 新学', '🌿 初识', '🌳 熟悉', '🌟 较熟', '🏆 熟练', '👑 精通'][level] ?? '🌱 新学';
}

export function deleteItem(id: string): void {
  const map = loadAll();
  delete map[id];
  saveAll(map);
}

export function clearAll(): void {
  saveAll({});
}
