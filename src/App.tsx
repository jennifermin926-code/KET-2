import React, { useState, useCallback, useRef, useEffect, useMemo } from 'react';
import './App.css';
import {
  upsertItems,
  recordAnswer,
  getAllItems,
  getDueItems,
  getNotebookItems,
  getStats,
  formatNextReview,
  levelLabel,
  deleteItem,
  clearAll,
  type LibraryItem,
} from './library';

// ─── Data Types ───────────────────────────────────────────────
interface WordPair {
  type: 'word';
  english: string;
  chinese: string;
}

interface SentencePair {
  type: 'sentence';
  english: string;   // full English sentence
  chinese: string;   // Chinese translation / cue
}

type ContentItem = WordPair | SentencePair;

type GameMode = 'cn2en' | 'en2cn' | 'mixed';
type Direction = 'cn2en' | 'en2cn';

interface QuestionItem {
  item: ContentItem;
  direction: Direction;
}

interface AnswerRecord {
  label: string;      // english text used as key
  correct: boolean;
  direction: Direction;
  type: 'word' | 'sentence';
}

interface GameState {
  questions: QuestionItem[];
  currentIndex: number;
  score: number;
  streak: number;
  answers: AnswerRecord[];
  gameOver: boolean;
  mode: GameMode;
}

type Screen = 'welcome' | 'input' | 'mode-select' | 'playing' | 'notebook' | 'library';
type InputTab = 'words' | 'sentences' | 'pick';

// ─── Parsing ──────────────────────────────────────────────────
function parseWords(input: string): WordPair[] {
  const lines = input.trim().split('\n');
  const pairs: WordPair[] = [];
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;

    let english = '', chinese = '';

    // PRIMARY rule: split at the first Chinese character.
    // This correctly handles meanings that contain commas, e.g.
    //   amazing 惊奇的，吃惊的
    // → english = "amazing", chinese = "惊奇的，吃惊的"
    const cnMatch = trimmed.match(/[\u4e00-\u9fff\u3400-\u4dbf]/);
    if (cnMatch && cnMatch.index !== undefined && cnMatch.index > 0) {
      english = trimmed.slice(0, cnMatch.index);
      chinese = trimmed.slice(cnMatch.index).trim();
      // strip trailing junk on the english side: spaces / commas / dashes / tabs
      english = english.replace(/[\s,，\-–—\t]+$/u, '').trim();
    } else {
      // FALLBACK: line is purely ASCII (no Chinese char).
      // Try explicit separators, then first-space split.
      const separators = ['\t', ' - ', ' — ', '–'];
      for (const sep of separators) {
        const idx = trimmed.indexOf(sep);
        if (idx !== -1) {
          english = trimmed.slice(0, idx).trim();
          chinese = trimmed.slice(idx + sep.length).trim();
          break;
        }
      }
      if (!english || !chinese) {
        const parts = trimmed.split(/\s+/);
        if (parts.length === 2) { english = parts[0]; chinese = parts[1]; }
      }
    }

    if (english && chinese) {
      pairs.push({ type: 'word', english: english.toLowerCase().trim(), chinese: chinese.trim() });
    }
  }
  return pairs;
}

function parseSentences(input: string): SentencePair[] {
  const lines = input.trim().split('\n');
  const pairs: SentencePair[] = [];
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    // Format: English sentence | Chinese translation
    // Supports: | or ｜ or —— or //
    const separators = ['|', '｜', '//', '——', ' -- '];
    let english = '', chinese = '';
    for (const sep of separators) {
      const idx = trimmed.indexOf(sep);
      if (idx !== -1) {
        english = trimmed.slice(0, idx).trim();
        chinese = trimmed.slice(idx + sep.length).trim();
        break;
      }
    }
    if (english && chinese) {
      pairs.push({ type: 'sentence', english: english.trim(), chinese: chinese.trim() });
    }
  }
  return pairs;
}

// ─── Helpers ──────────────────────────────────────────────────
function shuffleArray<T>(array: T[]): T[] {
  const a = [...array];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function buildQuestions(items: ContentItem[], mode: GameMode): QuestionItem[] {
  const shuffled = shuffleArray(items);
  if (mode === 'cn2en') return shuffled.map(item => ({ item, direction: 'cn2en' as const }));
  if (mode === 'en2cn') return shuffled.map(item => ({ item, direction: 'en2cn' as const }));
  // mixed: each item appears twice with different directions
  return shuffleArray(shuffled.flatMap(item => [
    { item, direction: 'cn2en' as const },
    { item, direction: 'en2cn' as const },
  ]));
}

function normalizeAnswer(s: string) {
  return s.trim().toLowerCase().replace(/[.,!?;:'"]/g, '').replace(/\s+/g, ' ');
}

function checkAnswer(userRaw: string, q: QuestionItem): boolean {
  const user = normalizeAnswer(userRaw);
  if (q.direction === 'cn2en') {
    if (q.item.type === 'word') return user === q.item.english;
    // sentence: require normalised match
    return user === normalizeAnswer(q.item.english);
  } else {
    // en→cn: exact or contained
    const correct = q.item.chinese.trim();
    return user === correct || (correct.includes(user) && user.length >= 2);
  }
}

function getStarRating(correct: number, total: number): number {
  const r = correct / total;
  if (r >= 0.9) return 3;
  if (r >= 0.6) return 2;
  if (r > 0) return 1;
  return 0;
}

// ─── Constants ────────────────────────────────────────────────
const MODE_INFO: Record<GameMode, { label: string; emoji: string; desc: string; color: string }> = {
  cn2en: { label: '中文 → 英文', emoji: '🇨🇳➡️🇬🇧', desc: '看中文，写英文', color: '#00b4d8' },
  en2cn: { label: '英文 → 中文', emoji: '🇬🇧➡️🇨🇳', desc: '看英文，写中文', color: '#e67e22' },
  mixed: { label: '混合模式',   emoji: '🔀',           desc: '中英文随机出题，双倍挑战！', color: '#9b59b6' },
};

// ─── Component ────────────────────────────────────────────────
export default function App() {
  const [screen, setScreen] = useState<Screen>('welcome');
  const [inputTab, setInputTab] = useState<InputTab>('words');
  const [wordText, setWordText] = useState('');
  const [sentenceText, setSentenceText] = useState('');
  const [allItems, setAllItems] = useState<ContentItem[]>([]);
  const [gameState, setGameState] = useState<GameState | null>(null);
  const [userAnswer, setUserAnswer] = useState('');
  const [feedback, setFeedback] = useState<'idle' | 'correct' | 'wrong'>('idle');
  const [showHint, setShowHint] = useState(false);

  // Library state
  const [libraryItems, setLibraryItems] = useState<LibraryItem[]>([]);
  const [pickedIds, setPickedIds] = useState<Set<string>>(new Set());
  const [librarySearch, setLibrarySearch] = useState('');
  const [libraryFilter, setLibraryFilter] = useState<'all' | 'word' | 'sentence' | 'due' | 'notebook'>('all');
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [stats, setStats] = useState(() => getStats());

  const refreshLibrary = useCallback(() => {
    setLibraryItems(getAllItems());
    setStats(getStats());
  }, []);

  useEffect(() => {
    refreshLibrary();
  }, [refreshLibrary]);

  const inputRef = useRef<HTMLInputElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  const isSentenceQ = gameState?.questions[gameState.currentIndex]?.item.type === 'sentence';

  useEffect(() => {
    if (screen === 'playing' && feedback === 'idle') {
      setTimeout(() => {
        if (isSentenceQ) textareaRef.current?.focus();
        else inputRef.current?.focus();
      }, 100);
    }
  }, [screen, gameState?.currentIndex, feedback, isSentenceQ]);

  // ── Input → Mode Select ──
  const handleGoToModeSelect = useCallback(() => {
    const words = parseWords(wordText);
    const sentences = parseSentences(sentenceText);
    // Pull picked library items
    const picked: ContentItem[] = libraryItems
      .filter(it => pickedIds.has(it.id))
      .map(it => ({ type: it.type, english: it.english, chinese: it.chinese } as ContentItem));

    // Combine and de-duplicate by english key (picked + typed)
    const combinedRaw: ContentItem[] = [...words, ...sentences, ...picked];
    const seen = new Set<string>();
    const combined: ContentItem[] = [];
    for (const it of combinedRaw) {
      const key = `${it.type}::${it.english.toLowerCase()}`;
      if (!seen.has(key)) { seen.add(key); combined.push(it); }
    }

    if (combined.length === 0) {
      alert('没有识别到内容哦！\n\n单词格式：apple 苹果\n句子格式：I like cats. | 我喜欢猫。\n或者从词库中勾选已有内容。');
      return;
    }
    // Persist newly typed items into the library
    upsertItems(combined.map(it => ({ type: it.type, english: it.english, chinese: it.chinese })));
    refreshLibrary();
    setAllItems(combined);
    setScreen('mode-select');
  }, [wordText, sentenceText, libraryItems, pickedIds, refreshLibrary]);

  // ── Start Game ──
  const handleStartGame = useCallback((mode: GameMode) => {
    const questions = buildQuestions(allItems, mode);
    setGameState({ questions, currentIndex: 0, score: 0, streak: 0, answers: [], gameOver: false, mode });
    setUserAnswer('');
    setFeedback('idle');
    setShowHint(false);
    setScreen('playing');
  }, [allItems]);

  // ── Submit Answer ──
  const handleSubmitAnswer = useCallback(() => {
    if (!gameState) return;
    const current = gameState.questions[gameState.currentIndex];
    const isCorrect = checkAnswer(userAnswer, current);
    const label = current.item.english;

    // Persist to library / forgetting curve
    recordAnswer(current.item.type, current.item.english, current.item.chinese, isCorrect);

    if (isCorrect) {
      setFeedback('correct');
      const newStreak = gameState.streak + 1;
      const bonus = newStreak >= 3 ? 2 : 1;
      const points = current.item.type === 'sentence' ? 20 * bonus : 10 * bonus;
      setGameState((prev: GameState | null) => ({
        ...prev!,
        score: prev!.score + points,
        streak: newStreak,
        answers: [...prev!.answers, { label, correct: true, direction: current.direction, type: current.item.type }],
      }));
    } else {
      setFeedback('wrong');
      setGameState((prev: GameState | null) => ({
        ...prev!,
        streak: 0,
        answers: [...prev!.answers, { label, correct: false, direction: current.direction, type: current.item.type }],
      }));
    }

    setTimeout(() => {
      setGameState((prev: GameState | null) => {
        if (!prev) return prev;
        const nextIndex = prev.currentIndex + 1;
        return nextIndex >= prev.questions.length
          ? { ...prev, currentIndex: nextIndex, gameOver: true }
          : { ...prev, currentIndex: nextIndex };
      });
      setUserAnswer('');
      setFeedback('idle');
      setShowHint(false);
    }, 1600);
  }, [gameState, userAnswer]);

  // Refresh library after game ends so notebook & stats update
  useEffect(() => {
    if (gameState?.gameOver) refreshLibrary();
  }, [gameState?.gameOver, refreshLibrary]);

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter' && !e.shiftKey && feedback === 'idle') {
      e.preventDefault();
      handleSubmitAnswer();
    }
  };

  const handlePlayAgain = () => {
    if (!gameState) return;
    const questions = buildQuestions(allItems, gameState.mode);
    setGameState({ questions, currentIndex: 0, score: 0, streak: 0, answers: [], gameOver: false, mode: gameState.mode });
    setUserAnswer(''); setFeedback('idle'); setShowHint(false);
  };

  // ── Derived ──
  const current = gameState?.questions[gameState.currentIndex];
  const progress = gameState && gameState.questions.length > 0
    ? (gameState.currentIndex / gameState.questions.length) * 100 : 0;
  const correctCount = gameState?.answers.filter(a => a.correct).length ?? 0;
  const stars = gameState ? getStarRating(correctCount, gameState.questions.length) : 0;
  const modeColor = gameState ? MODE_INFO[gameState.mode].color : '#00b4d8';

  const isCn2En = current?.direction === 'cn2en';
  const promptText = isCn2En ? current?.item.chinese : current?.item.english;
  const correctAnswer = isCn2En ? current?.item.english : current?.item.chinese;
  const isSentence = current?.item.type === 'sentence';
  const cardLabel = isSentence
    ? (isCn2En ? '📖 看中文，写英文句子：' : '📖 看英文，写中文翻译：')
    : (isCn2En ? '🔤 看中文，写英文单词：' : '🔤 看英文，写中文意思：');

  // hint
  let hintText = '';
  if (current && showHint) {
    if (isCn2En) {
      if (isSentence) {
        const words = current.item.english.split(' ');
        hintText = `提示：${words[0]} ... （共 ${words.length} 个单词）`;
      } else {
        const e = current.item.english;
        hintText = `提示：${e[0]}${'_ '.repeat(e.length - 1).trim()} （${e.length} 个字母）`;
      }
    } else {
      const c = current.item.chinese;
      hintText = isSentence
        ? `提示：${c.slice(0, 2)}... （共 ${c.length} 个字）`
        : `提示：${c[0]}${'＿'.repeat(c.length - 1)} （${c.length} 个字）`;
    }
  }

  const wordCount = parseWords(wordText).length;
  const sentenceCount = parseSentences(sentenceText).length;

  // ── Library helpers ──
  const togglePicked = (id: string) => {
    setPickedIds(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  };

  const filteredLibrary = useMemo(() => {
    const now = Date.now();
    const term = librarySearch.trim().toLowerCase();
    return libraryItems.filter(it => {
      if (libraryFilter === 'word' && it.type !== 'word') return false;
      if (libraryFilter === 'sentence' && it.type !== 'sentence') return false;
      if (libraryFilter === 'due' && it.nextReviewAt > now) return false;
      if (libraryFilter === 'notebook' && it.errorCount === 0) return false;
      if (term && !it.english.toLowerCase().includes(term) && !it.chinese.toLowerCase().includes(term)) return false;
      return true;
    });
  }, [libraryItems, libraryFilter, librarySearch]);

  // Start review session directly from notebook / due items
  const startReviewSession = (items: LibraryItem[]) => {
    if (items.length === 0) {
      alert('没有需要复习的内容哦～');
      return;
    }
    const content: ContentItem[] = items.map(it =>
      it.type === 'sentence'
        ? { type: 'sentence', english: it.english, chinese: it.chinese }
        : { type: 'word', english: it.english, chinese: it.chinese }
    );
    setAllItems(content);
    setScreen('mode-select');
  };

  return (
    <div className="app">

      {/* ══ WELCOME ══ */}
      {screen === 'welcome' && (
        <div className="welcome-screen">
          <div className="mascot">📚</div>
          <h1>KET 单词大冒险</h1>
          <p className="subtitle">每天背单词、背句子，英语顶呱呱！</p>

          {stats.total > 0 && (
            <div className="home-stats">
              <div className="home-stat">
                <span className="home-stat-num">{stats.total}</span>
                <span className="home-stat-label">词库总数</span>
              </div>
              <div
                className={`home-stat ${stats.due > 0 ? 'home-stat-due' : ''}`}
                onClick={() => stats.due > 0 && startReviewSession(getDueItems())}
              >
                <span className="home-stat-num">{stats.due}</span>
                <span className="home-stat-label">今日待复习</span>
              </div>
              <div className="home-stat">
                <span className="home-stat-num">{stats.mastered}</span>
                <span className="home-stat-label">已掌握</span>
              </div>
            </div>
          )}

          <div className="button-group">
            <button className="btn btn-primary" onClick={() => setScreen('input')}>
              📝 输入今日内容
            </button>
            {stats.due > 0 && (
              <button className="btn btn-due" onClick={() => startReviewSession(getDueItems())}>
                ⏰ 一键复习 ({stats.due})
              </button>
            )}
          </div>
          <div className="button-group">
            <button className="btn btn-secondary" onClick={() => { refreshLibrary(); setScreen('notebook'); }}>
              📖 复习本{stats.notebook > 0 && <span className="inline-badge">{stats.notebook}</span>}
            </button>
            <button className="btn btn-back" onClick={() => { refreshLibrary(); setScreen('library'); }}>
              🗄️ 我的词库
            </button>
          </div>
        </div>
      )}

      {/* ══ INPUT ══ */}
      {screen === 'input' && (
        <div className="input-screen">
          <h2>输入今日学习内容</h2>

          {/* Tabs */}
          <div className="input-tabs">
            <button
              className={`tab-btn ${inputTab === 'words' ? 'active' : ''}`}
              onClick={() => setInputTab('words')}
            >
              🔤 单词 {wordCount > 0 && <span className="tab-count">{wordCount}</span>}
            </button>
            <button
              className={`tab-btn ${inputTab === 'sentences' ? 'active' : ''}`}
              onClick={() => setInputTab('sentences')}
            >
              📖 句子 {sentenceCount > 0 && <span className="tab-count">{sentenceCount}</span>}
            </button>
            <button
              className={`tab-btn ${inputTab === 'pick' ? 'active' : ''}`}
              onClick={() => setInputTab('pick')}
            >
              🗄️ 从库选 {pickedIds.size > 0 && <span className="tab-count">{pickedIds.size}</span>}
            </button>
          </div>

          {inputTab === 'words' && (
            <div className="tab-panel">
              <p className="hint-text">
                每行一个单词，格式：<code>英文 空格 中文</code><br />
                例如：<code>apple 苹果</code>
              </p>
              <textarea
                className="word-input"
                value={wordText}
                onChange={e => setWordText(e.target.value)}
                placeholder={'apple 苹果\nbanana 香蕉\nhappy 快乐的\n...'}
                rows={10}
              />
            </div>
          )}

          {inputTab === 'sentences' && (
            <div className="tab-panel">
              <p className="hint-text">
                每行一个句子，用 <code>|</code> 分隔英文和中文<br />
                例如：<code>I like cats. | 我喜欢猫。</code>
              </p>
              <textarea
                className="word-input"
                value={sentenceText}
                onChange={e => setSentenceText(e.target.value)}
                placeholder={'I like cats. | 我喜欢猫。\nShe is happy. | 她很开心。\nWe go to school. | 我们去上学。\n...'}
                rows={10}
              />
            </div>
          )}

          {inputTab === 'pick' && (
            <div className="tab-panel">
              <p className="hint-text">从已有词库中勾选今天要练习的内容。</p>
              {libraryItems.length === 0 ? (
                <div className="empty-state">词库还是空的～先去“单词”或“句子”页面输入一些内容吧！</div>
              ) : (
                <>
                  <div className="pick-toolbar">
                    <input
                      type="text"
                      className="pick-search"
                      placeholder="🔍 搜索词库..."
                      value={librarySearch}
                      onChange={e => setLibrarySearch(e.target.value)}
                    />
                    <select
                      className="pick-filter"
                      value={libraryFilter}
                      onChange={e => setLibraryFilter(e.target.value as typeof libraryFilter)}
                    >
                      <option value="all">全部</option>
                      <option value="word">仅单词</option>
                      <option value="sentence">仅句子</option>
                      <option value="due">今日待复习</option>
                      <option value="notebook">复习本（错过）</option>
                    </select>
                  </div>

                  <div className="pick-quick-actions">
                    <button className="chip-btn" onClick={() => setPickedIds(new Set(filteredLibrary.map(it => it.id)))}>
                      全选当前 ({filteredLibrary.length})
                    </button>
                    <button className="chip-btn" onClick={() => setPickedIds(new Set())}>
                      清空勾选
                    </button>
                  </div>

                  <div className="pick-list">
                    {filteredLibrary.length === 0 ? (
                      <div className="empty-state">没有匹配的内容</div>
                    ) : filteredLibrary.map(item => (
                      <label key={item.id} className={`pick-item ${pickedIds.has(item.id) ? 'picked' : ''}`}>
                        <input
                          type="checkbox"
                          checked={pickedIds.has(item.id)}
                          onChange={() => togglePicked(item.id)}
                        />
                        <div className="pick-content">
                          <div className="pick-row">
                            <span className="pick-type">{item.type === 'sentence' ? '📖' : '🔤'}</span>
                            <span className="pick-en">{item.english}</span>
                          </div>
                          <div className="pick-cn">{item.chinese}</div>
                          <div className="pick-meta">
                            <span>{levelLabel(item.level)}</span>
                            <span>· 对 {item.correctCount} / 错 {item.errorCount}</span>
                            <span>· {formatNextReview(item)}</span>
                          </div>
                        </div>
                      </label>
                    ))}
                  </div>
                </>
              )}
            </div>
          )}

          <div className="input-summary">
            已选：
            {wordCount > 0 && <span className="badge badge-word">🔤 {wordCount} 个输入单词</span>}
            {sentenceCount > 0 && <span className="badge badge-sentence">📖 {sentenceCount} 个输入句子</span>}
            {pickedIds.size > 0 && <span className="badge badge-pick">🗄️ 词库勾选 {pickedIds.size}</span>}
            {wordCount === 0 && sentenceCount === 0 && pickedIds.size === 0 && <span className="badge-empty">暂无内容</span>}
          </div>

          <div className="button-group">
            <button className="btn btn-primary" onClick={handleGoToModeSelect}
              disabled={wordCount + sentenceCount + pickedIds.size === 0}>
              下一步：选择模式
            </button>
            <button className="btn btn-back" onClick={() => setScreen('welcome')}>返回</button>
          </div>
        </div>
      )}

      {/* ══ NOTEBOOK ══ */}
      {screen === 'notebook' && (
        <div className="library-screen">
          <h2>📖 复习本</h2>
          <p className="hint-text">所有错过的单词 / 句子都会出现在这里，按遗忘曲线提醒复习。</p>

          {(() => {
            const notebook = getNotebookItems();
            const due = getDueItems().filter(it => it.errorCount > 0);
            if (notebook.length === 0) {
              return <div className="empty-state">还没有错误记录哦，宝贝表现太棒了！🎉</div>;
            }
            return (
              <>
                <div className="notebook-summary">
                  <div className="home-stat">
                    <span className="home-stat-num">{notebook.length}</span>
                    <span className="home-stat-label">总错题</span>
                  </div>
                  <div className="home-stat home-stat-due">
                    <span className="home-stat-num">{due.length}</span>
                    <span className="home-stat-label">今日待复习</span>
                  </div>
                </div>
                <div className="button-group">
                  <button className="btn btn-primary" onClick={() => startReviewSession(due)}
                    disabled={due.length === 0}>
                    ⏰ 复习今日到期 ({due.length})
                  </button>
                  <button className="btn btn-secondary" onClick={() => startReviewSession(notebook)}>
                    🔄 复习全部错题 ({notebook.length})
                  </button>
                </div>
                <div className="pick-list">
                  {notebook.map(item => (
                    <div key={item.id} className={`notebook-item ${item.nextReviewAt <= Date.now() ? 'is-due' : ''}`}>
                      <div className="pick-content">
                        <div className="pick-row">
                          <span className="pick-type">{item.type === 'sentence' ? '📖' : '🔤'}</span>
                          <span className="pick-en">{item.english}</span>
                        </div>
                        <div className="pick-cn">{item.chinese}</div>
                        <div className="pick-meta">
                          <span>{levelLabel(item.level)}</span>
                          <span>· 错 {item.errorCount} / 对 {item.correctCount}</span>
                          <span>· {formatNextReview(item)}</span>
                        </div>
                      </div>
                      <button
                        className="icon-btn"
                        title="从词库中删除"
                        onClick={() => {
                          if (confirm(`确定删除 "${item.english}" 吗？\n删除后不会再提醒复习。`)) {
                            deleteItem(item.id);
                            refreshLibrary();
                          }
                        }}
                      >
                        🗑️
                      </button>
                    </div>
                  ))}
                </div>
              </>
            );
          })()}

          <div className="button-group" style={{ marginTop: 20 }}>
            <button className="btn btn-back" onClick={() => setScreen('welcome')}>返回首页</button>
          </div>
        </div>
      )}

      {/* ══ LIBRARY ══ */}
      {screen === 'library' && (
        <div className="library-screen">
          <h2>🗄️ 我的词库</h2>
          <p className="hint-text">所有背过的内容都会保存在这里。</p>

          <div className="home-stats">
            <div className="home-stat">
              <span className="home-stat-num">{stats.total}</span>
              <span className="home-stat-label">总数</span>
            </div>
            <div className="home-stat">
              <span className="home-stat-num">{stats.due}</span>
              <span className="home-stat-label">待复习</span>
            </div>
            <div className="home-stat">
              <span className="home-stat-num">{stats.mastered}</span>
              <span className="home-stat-label">已掌握</span>
            </div>
          </div>

          {libraryItems.length === 0 ? (
            <div className="empty-state">词库还是空的哦～去输入一些内容开始学习吧！</div>
          ) : (
            <>
              <div className="pick-toolbar">
                <input
                  type="text"
                  className="pick-search"
                  placeholder="🔍 搜索..."
                  value={librarySearch}
                  onChange={e => setLibrarySearch(e.target.value)}
                />
                <select
                  className="pick-filter"
                  value={libraryFilter}
                  onChange={e => setLibraryFilter(e.target.value as typeof libraryFilter)}
                >
                  <option value="all">全部</option>
                  <option value="word">仅单词</option>
                  <option value="sentence">仅句子</option>
                  <option value="due">今日待复习</option>
                  <option value="notebook">复习本</option>
                </select>
              </div>

              <div className="pick-quick-actions">
                <button
                  className="chip-btn"
                  onClick={() => setSelectedIds(new Set(filteredLibrary.map(it => it.id)))}
                  disabled={filteredLibrary.length === 0}
                >
                  ☑️ 全选当前 ({filteredLibrary.length})
                </button>
                <button
                  className="chip-btn"
                  onClick={() => setSelectedIds(new Set())}
                  disabled={selectedIds.size === 0}
                >
                  取消选择
                </button>
                <button
                  className="chip-btn chip-btn-danger"
                  disabled={selectedIds.size === 0}
                  onClick={() => {
                    if (selectedIds.size === 0) return;
                    if (confirm(`确定删除已选中的 ${selectedIds.size} 项吗？\n删除后不会再提醒复习。`)) {
                      selectedIds.forEach(id => deleteItem(id));
                      setSelectedIds(new Set());
                      refreshLibrary();
                    }
                  }}
                >
                  🗑️ 删除选中 ({selectedIds.size})
                </button>
                <button
                  className="chip-btn chip-btn-danger"
                  onClick={() => {
                    if (confirm(`确定清空整个词库吗？\n将删除全部 ${stats.total} 项，此操作不可恢复！`)) {
                      clearAll();
                      setSelectedIds(new Set());
                      setPickedIds(new Set());
                      refreshLibrary();
                    }
                  }}
                >
                  💥 清空词库
                </button>
              </div>

              <div className="pick-list">
                {filteredLibrary.map(item => (
                  <label key={item.id} className={`library-item ${selectedIds.has(item.id) ? 'picked' : ''}`}>
                    <input
                      type="checkbox"
                      checked={selectedIds.has(item.id)}
                      onChange={() => {
                        setSelectedIds(prev => {
                          const next = new Set(prev);
                          if (next.has(item.id)) next.delete(item.id); else next.add(item.id);
                          return next;
                        });
                      }}
                    />
                    <div className="pick-content">
                      <div className="pick-row">
                        <span className="pick-type">{item.type === 'sentence' ? '📖' : '🔤'}</span>
                        <span className="pick-en">{item.english}</span>
                      </div>
                      <div className="pick-cn">{item.chinese}</div>
                      <div className="pick-meta">
                        <span>{levelLabel(item.level)}</span>
                        <span>· 对 {item.correctCount} / 错 {item.errorCount}</span>
                        <span>· {formatNextReview(item)}</span>
                      </div>
                    </div>
                    <button
                      className="icon-btn"
                      title="删除该项"
                      onClick={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        if (confirm(`确定删除 "${item.english}" 吗？`)) {
                          deleteItem(item.id);
                          setSelectedIds(prev => { const n = new Set(prev); n.delete(item.id); return n; });
                          refreshLibrary();
                        }
                      }}
                    >
                      🗑️
                    </button>
                  </label>
                ))}
              </div>
            </>
          )}

          <div className="button-group" style={{ marginTop: 20 }}>
            <button className="btn btn-back" onClick={() => setScreen('welcome')}>返回首页</button>
          </div>
        </div>
      )}

      {/* ══ MODE SELECT ══ */}
      {screen === 'mode-select' && (
        <div className="mode-select-screen">
          <h2>选择游戏模式</h2>
          <p className="hint-text">今天要怎么练习？</p>
          <div className="mode-cards">
            {(Object.entries(MODE_INFO) as [GameMode, typeof MODE_INFO[GameMode]][]).map(([mode, info]) => (
              <button key={mode} className="mode-card" style={{ borderColor: info.color }}
                onClick={() => handleStartGame(mode)}>
                <div className="mode-emoji">{info.emoji}</div>
                <div className="mode-label" style={{ color: info.color }}>{info.label}</div>
                <div className="mode-desc">{info.desc}</div>
              </button>
            ))}
          </div>
          <div className="button-group" style={{ marginTop: 20 }}>
            <button className="btn btn-back" onClick={() => setScreen('input')}>返回修改内容</button>
          </div>
        </div>
      )}

      {/* ══ PLAYING ══ */}
      {screen === 'playing' && current && !gameState?.gameOver && (
        <div className="game-screen">
          <div className="game-header">
            <div className="mode-badge" style={{ background: modeColor }}>
              {MODE_INFO[gameState!.mode].emoji} {MODE_INFO[gameState!.mode].label}
            </div>
            <div className="progress-bar">
              <div className="progress-fill" style={{ width: `${progress}%`, background: modeColor }} />
            </div>
            <div className="stats">
              <span>🔥 {gameState?.streak || 0}</span>
              <span>⭐ {gameState?.score || 0} 分</span>
              <span>{(gameState?.currentIndex ?? 0) + 1} / {gameState?.questions.length || 0}</span>
            </div>
          </div>

          <div className={`word-card ${feedback === 'correct' ? 'correct' : feedback === 'wrong' ? 'wrong' : ''} ${isSentence ? 'sentence-card' : ''}`}>
            {/* Score badge for sentences */}
            {isSentence && (
              <div className="sentence-bonus-badge">💎 答对得 20 分</div>
            )}
            <div className="card-label">{cardLabel}</div>

            <div className={`prompt-word ${isCn2En ? 'chinese-word' : 'english-word'} ${isSentence ? 'sentence-prompt' : ''}`}>
              {promptText}
            </div>

            {showHint && <div className="hint">{hintText}</div>}

            {/* Sentence uses textarea, word uses input */}
            {isSentence ? (
              <textarea
                ref={textareaRef}
                className={`answer-textarea ${feedback === 'correct' ? 'input-correct' : feedback === 'wrong' ? 'input-wrong' : ''}`}
                value={userAnswer}
                onChange={e => setUserAnswer(e.target.value)}
                onKeyDown={handleKeyDown}
                placeholder={isCn2En ? '在这里输入英文句子... (Enter 提交)' : '在这里输入中文翻译... (Enter 提交)'}
                disabled={feedback !== 'idle'}
                rows={3}
              />
            ) : (
              <input
                ref={inputRef}
                type="text"
                className={`answer-input ${feedback === 'correct' ? 'input-correct' : feedback === 'wrong' ? 'input-wrong' : ''}`}
                value={userAnswer}
                onChange={e => setUserAnswer(e.target.value)}
                onKeyDown={handleKeyDown}
                placeholder={isCn2En ? '在这里输入英文单词...' : '在这里输入中文意思...'}
                disabled={feedback !== 'idle'}
              />
            )}

            {feedback === 'correct' && (
              <div className="feedback correct-feedback">答对啦！太棒了！🎉</div>
            )}
            {feedback === 'wrong' && (
              <div className="feedback wrong-feedback">
                答案是：<strong className={isSentence ? 'sentence-answer' : ''}>{correctAnswer}</strong>，加油！💪
              </div>
            )}

            <div className="game-actions">
              <button className="btn btn-hint" onClick={() => setShowHint(true)}
                disabled={showHint || feedback !== 'idle'}>
                💡 提示
              </button>
              <button className="btn btn-submit" onClick={handleSubmitAnswer}
                disabled={feedback !== 'idle' || !userAnswer.trim()}>
                {feedback === 'idle' ? '提交答案' : '...'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ══ RESULT ══ */}
      {screen === 'playing' && gameState?.gameOver && (
        <div className="result-screen">
          <div className="result-content">
            <h2>{stars === 3 ? '太厉害了！' : stars === 2 ? '做得不错！' : stars === 1 ? '继续加油！' : '别灰心！'}</h2>
            <div className="stars">
              {[1, 2, 3].map(i => (
                <span key={i} className={`star ${i <= stars ? 'filled' : ''}`}>⭐</span>
              ))}
            </div>
            <div className="result-stats">
              <p>模式：<strong style={{ color: modeColor }}>{MODE_INFO[gameState.mode].label}</strong></p>
              <p>总分：<strong>{gameState.score}</strong> 分</p>
              <p>答对：<strong>{correctCount}</strong> / {gameState.questions.length} 题</p>
              <p>正确率：<strong>{Math.round((correctCount / gameState.questions.length) * 100)}%</strong></p>
            </div>

            <div className="review-list">
              <h3>错题回顾</h3>
              {gameState.answers.filter(a => !a.correct).length === 0 ? (
                <p className="perfect">全对！完美！🏆</p>
              ) : (
                <ul>
                  {gameState.questions
                    .filter((_, i) => !gameState.answers[i]?.correct)
                    .map((q, i) => (
                      <li key={i} className={q.item.type === 'sentence' ? 'review-sentence-item' : ''}>
                        <span className="review-direction">
                          {q.item.type === 'sentence' ? '📖' : '🔤'}
                          {q.direction === 'cn2en' ? ' 🇨🇳→🇬🇧' : ' 🇬🇧→🇨🇳'}
                        </span>
                        <div className="review-pair">
                          <span className="review-en">{q.item.english}</span>
                          <span className="review-cn">{q.item.chinese}</span>
                        </div>
                      </li>
                    ))}
                </ul>
              )}
            </div>

            <div className="button-group">
              <button className="btn btn-primary" onClick={handlePlayAgain}>再玩一次</button>
              <button className="btn btn-secondary" onClick={() => setScreen('mode-select')}>换个模式</button>
              <button className="btn btn-back" onClick={() => { setScreen('input'); }}>修改内容</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
