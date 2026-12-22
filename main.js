const { app, BrowserWindow, ipcMain, screen, nativeTheme } = require('electron');
const path = require('path');
const fs = require('fs');
const axios = require('axios');
const { sendGA4Event } = require('./ga4-mp');

// ── 창 크기/위치 기억 (userData JSON, 디바운스 저장) ──
const WINDOW_STATE_FILE = 'window-state.json';
const WINDOW_SAVE_DEBOUNCE_MS = 1000;
const DEFAULT_WIN_WIDTH = 240;
const DEFAULT_WIN_HEIGHT = 350;
const MIN_WIN_WIDTH = 130;
const MIN_WIN_HEIGHT = 180;

let windowStateSaveTimer = null;

function windowStatePath() {
  return path.join(app.getPath('userData'), WINDOW_STATE_FILE);
}

function loadWindowStateRaw() {
  try {
    const p = windowStatePath();
    if (!fs.existsSync(p)) return null;
    const data = JSON.parse(fs.readFileSync(p, 'utf8'));
    if (!data || typeof data !== 'object') return null;
    return data;
  } catch (e) {
    console.warn('[window-state] 로드 실패', e.message);
    return null;
  }
}

/** 저장값 검증·보정. 무효면 null → 기본 크기·중앙 배치 */
function validateWindowBounds(state) {
  if (
    typeof state.width !== 'number' ||
    typeof state.height !== 'number' ||
    !Number.isFinite(state.width) ||
    !Number.isFinite(state.height)
  ) {
    return null;
  }

  const primary = screen.getPrimaryDisplay();
  const pwa = primary.workArea;
  // 요구사항: 저장된 크기가 화면(작업 영역)보다 크면 무효
  if (state.width > pwa.width || state.height > pwa.height) {
    return null;
  }

  let w = Math.max(MIN_WIN_WIDTH, Math.min(state.width, pwa.width));
  let h = Math.max(MIN_WIN_HEIGHT, Math.min(state.height, pwa.height));

  const hasPos = typeof state.x === 'number' && typeof state.y === 'number'
    && Number.isFinite(state.x) && Number.isFinite(state.y);
  if (!hasPos) {
    return { width: w, height: h, center: true };
  }

  let x = state.x;
  let y = state.y;
  const d = screen.getDisplayNearestPoint({ x: x + w / 2, y: y + h / 2 });
  const wa = d.workArea;
  if (w > wa.width || h > wa.height) {
    w = Math.max(MIN_WIN_WIDTH, Math.min(w, wa.width));
    h = Math.max(MIN_WIN_HEIGHT, Math.min(h, wa.height));
  }
  const margin = 48;
  const minX = wa.x - w + margin;
  const maxX = wa.x + wa.width - margin;
  const minY = wa.y - h + margin;
  const maxY = wa.y + wa.height - margin;
  x = Math.min(Math.max(x, minX), maxX);
  y = Math.min(Math.max(y, minY), maxY);

  return { x, y, width: w, height: h, center: false };
}

function writeWindowStateFile(bounds) {
  const payload = {
    x: bounds.x,
    y: bounds.y,
    width: bounds.width,
    height: bounds.height
  };
  fs.writeFile(windowStatePath(), JSON.stringify(payload), 'utf8', (err) => {
    if (err) console.warn('[window-state] 저장 실패', err.message);
  });
}

function scheduleWindowStateSave(win) {
  if (windowStateSaveTimer) clearTimeout(windowStateSaveTimer);
  windowStateSaveTimer = setTimeout(() => {
    windowStateSaveTimer = null;
    if (!win || win.isDestroyed()) return;
    writeWindowStateFile(win.getBounds());
  }, WINDOW_SAVE_DEBOUNCE_MS);
}

function flushWindowStateSave(win) {
  if (windowStateSaveTimer) {
    clearTimeout(windowStateSaveTimer);
    windowStateSaveTimer = null;
  }
  if (!win || win.isDestroyed()) return;
  writeWindowStateFile(win.getBounds());
}

function attachWindowStatePersistence(win) {
  const bump = () => scheduleWindowStateSave(win);
  win.on('resize', bump);
  win.on('move', bump);
  win.on('close', () => flushWindowStateSave(win));
}

// ── 축구 리그 메타데이터 ──
const SOCCER_LEAGUES = {
  'eng.1':          { name: 'EPL',       shortName: 'EPL',  emoji: '🏴󠁧󠁢󠁥󠁮󠁧󠁿' },
  'esp.1':          { name: 'La Liga',   shortName: 'LAL',  emoji: '🇪🇸' },
  'ger.1':          { name: 'Bundesliga',shortName: 'BUN',  emoji: '🇩🇪' },
  'ita.1':          { name: 'Serie A',   shortName: 'SRA',  emoji: '🇮🇹' },
  'uefa.champions': { name: 'UCL',       shortName: 'UCL',  emoji: '⭐' },
  'uefa.europa':    { name: 'UEL',       shortName: 'UEL',  emoji: '🟠' },
  'eng.fa':         { name: 'FA Cup',    shortName: 'FA',   emoji: '🏴󠁧󠁢󠁥󠁮󠁧󠁿' },
  'fifa.world':     { name: 'FIFA World Cup', shortName: 'WC', emoji: '🏆' }
};

/** ESPN 축구 리그 id — IPC에서 sport: worldcup 과 매핑 */
const WC_LEAGUE_ID = 'fifa.world';
const WC_CALENDAR_START = '2026-06-01';
const WC_CALENDAR_END = '2026-07-25';
/** 월드컵 기능 노출 스위치 (renderer.js 와 동일하게) — 꺼지면 달력에 WC 경기 자동 포함 안 함 */
const WORLD_CUP_ENABLED = false;

function calendarRangeOverlapsWorldCup(startKey, endKey) {
  return WORLD_CUP_ENABLED && startKey <= WC_CALENDAR_END && endKey >= WC_CALENDAR_START;
}

function worldCupFetchBounds(startKey, endKey) {
  const fetchStart = startKey > WC_CALENDAR_START ? startKey : WC_CALENDAR_START;
  const fetchEnd = endKey < WC_CALENDAR_END ? endKey : WC_CALENDAR_END;
  return fetchStart <= fetchEnd ? { fetchStart, fetchEnd } : null;
}

// 리그별 UEFA/강등 존 (inclusive rank ranges)
const SOCCER_ZONES = {
  'eng.1':          { ucl:[1,4],  uel:[5,6],   playoff:null,   rel:[18,20] },
  'esp.1':          { ucl:[1,4],  uel:[5,6],   playoff:null,   rel:[18,20] },
  'ger.1':          { ucl:[1,4],  uel:[5,6],   playoff:null,   rel:[16,18] },
  'ita.1':          { ucl:[1,4],  uel:[5,6],   playoff:null,   rel:[18,20] },
  'uefa.champions': { ucl:[1,8],  uel:null,    playoff:[9,24], rel:[25,36] },
  'uefa.europa':    { ucl:[1,8],  uel:null,    playoff:[9,24], rel:[25,36] },
  'eng.fa':         { ucl:null,   uel:null,    playoff:null,   rel:null }
};

function getSoccerUrls(leagueId, type = 'scoreboard') {
  const bust = `_=${Date.now()}`;
  const path = type === 'standings'
    ? `https://site.api.espn.com/apis/v2/sports/soccer/${leagueId}/standings?${bust}`
    : `https://site.api.espn.com/apis/site/v2/sports/soccer/${leagueId}/scoreboard`;
  const pathWeb = type === 'standings'
    ? `https://site.web.api.espn.com/apis/v2/sports/soccer/${leagueId}/standings?${bust}`
    : `https://site.web.api.espn.com/apis/site/v2/sports/soccer/${leagueId}/scoreboard`;
  return [path, pathWeb];
}

// ── 종목별 API 엔드포인트 설정 ──
const SPORT_CONFIG = {
  nba: {
    // 기본(레거시) — fetchStandings에서 seasontype 지정 시 getNbaStandingsUrls 사용
    standingsUrls: [
      'https://site.api.espn.com/apis/v2/sports/basketball/nba/standings',
      'https://site.web.api.espn.com/apis/v2/sports/basketball/nba/standings'
    ],
    scoreboardUrls: [
      'https://site.api.espn.com/apis/site/v2/sports/basketball/nba/scoreboard',
      'https://site.web.api.espn.com/apis/site/v2/sports/basketball/nba/scoreboard'
    ],
    scheduleBase: 'https://site.api.espn.com/apis/site/v2/sports/basketball/nba/teams',
    confNames: ['eastern', 'western'],
    confLabels: ['Eastern', 'Western']
  },
  mlb: {
    // 시즌 연도는 KST 달력 연도(예: 2026)만 사용. 호출마다 getStandingsUrls()로 season·캐시 버스트 갱신.
    getStandingsUrls() {
      const y = yearKST();
      const bust = Date.now();
      return [
        `https://site.api.espn.com/apis/v2/sports/baseball/mlb/standings?season=${y}&_=${bust}`,
        `https://site.web.api.espn.com/apis/v2/sports/baseball/mlb/standings?season=${y}&_=${bust}`
      ];
    },
    scoreboardUrls: [
      'https://site.api.espn.com/apis/site/v2/sports/baseball/mlb/scoreboard',
      'https://site.web.api.espn.com/apis/site/v2/sports/baseball/mlb/scoreboard'
    ],
    scheduleBase: 'https://site.api.espn.com/apis/site/v2/sports/baseball/mlb/teams',
    confNames: ['american', 'national'],
    confLabels: ['American', 'National']
  },
  // soccer는 leagueId로 동적 생성 — SOCCER_LEAGUES 참고
  soccer: {
    confNames: [],
    confLabels: []
  }
};

// ── 축구 팀 목록은 순위 API에서 동적으로 파싱 ──
// fetchSoccerStandings(leagueId) 가 teams 배열도 함께 반환함

// KST 기준 오늘 날짜 문자열 반환 (YYYY-MM-DD)
function todayKST() {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Seoul',
    year: 'numeric', month: '2-digit', day: '2-digit'
  }).format(new Date());
}

function isTodayKST(isoDateStr) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Seoul',
    year: 'numeric', month: '2-digit', day: '2-digit'
  }).format(new Date(isoDateStr)) === todayKST();
}

/**
 * NBA/MLB: ESPN scoreboard의 day.date(슬레이트)와 kickoff의 KST 날짜가 하루 어긋날 수 있음(심야·플레이인 등).
 * 이벤트 KST가 오늘이면 포함, 아니어도 슬레이트 일이 KST 오늘이면 같은 응답의 경기는 모두 포함.
 */
function eventMatchesScoreboardSlate(ev, scoreboardData, sport) {
  if (!ev?.date) return false;
  if (isTodayKST(ev.date)) return true;
  if (sport !== 'nba' && sport !== 'mlb') return false;
  const slateDay = scoreboardData?.day?.date;
  if (slateDay && slateDay === todayKST()) return true;
  return false;
}

/** scoreboard leagues[0].season 등 — 플레이인·플옵 구분 표시용 */
function extractScoreboardSeasonPhase(data, sport) {
  if (sport !== 'nba' && sport !== 'mlb') return null;
  const league = data?.leagues?.[0];
  const s = league?.season || data?.season;
  if (!s || typeof s !== 'object') return null;
  const type = s.type;
  const name = s.name || s.slug;
  if (type == null && name == null && s.slug == null) return null;
  return {
    type,
    name: name || '',
    slug: s.slug || '',
    abbr: s.abbreviation || '',
    year: s.year
  };
}

/** KST 기준 달력 연도 (MLB season=YYYY 등에 사용) */
function yearKST() {
  return Number(todayKST().slice(0, 4));
}

/** ESPN NBA season=종료연도. 10월 개막 시즌은 달력연도+1 (2026-27 → 2027) */
function nbaSeasonYearKST() {
  const key = todayKST();
  const y = Number(key.slice(0, 4));
  const m = Number(key.slice(5, 7));
  return m >= 10 ? y + 1 : y;
}

const HTTP_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
  Accept: 'application/json,text/plain,*/*',
  'Cache-Control': 'no-store',
  Pragma: 'no-cache'
};

function getStat(entry, statName) {
  const stat = (entry.stats || []).find((item) => item.name === statName);
  return stat ? String(stat.displayValue ?? stat.value ?? '').trim() : '';
}

function toNumber(value, fallback = Number.POSITIVE_INFINITY) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

/** 승률 표기: 야구·농구 관례대로 앞의 0 생략 (.875, 1.000) */
function formatPct(value) {
  if (!value) return '-';
  if (value.startsWith('0.')) return value.slice(1);
  return value;
}

/** ESPN stat 원시 value (MLB 정렬용) */
function getEspnStatValue(entry, statName) {
  const stat = (entry.stats || []).find((item) => item.name === statName);
  if (!stat) return null;
  if (typeof stat.value === 'number' && Number.isFinite(stat.value)) return stat.value;
  return null;
}

/**
 * NBA: playoffSeed → 승수 순 (기존)
 * MLB 지구 내: 승률 내림차순 → 동률 시 팀 풀네임 알파벳 순 A-Z (en)
 */
function mapConferenceRows(entries, sport = 'nba') {
  const rows = (entries || []).map((entry) => {
    const team = entry.team?.displayName || entry.team?.shortDisplayName || '-';
    const short = entry.team?.shortDisplayName || '';
    const teamId = String(entry.team?.id || entry.team?.uid || team);
    const wins = getStat(entry, 'wins');
    const losses = getStat(entry, 'losses');
    const pct = formatPct(getStat(entry, 'winPercent'));
    const seed = toNumber(getStat(entry, 'playoffSeed'));
    const gb = getStat(entry, 'gamesBehind') || '-';
    const logo = entry.team?.logos?.[0]?.href || entry.team?.logo || '';
    const abbr = entry.team?.abbreviation || entry.team?.shortDisplayName || team.slice(0, 3).toUpperCase();
    // 'x'=포스트시즌 확정, 'y'=지구 우승, 'z'=1번 시드, 'p'=순위 확정, 'e'=탈락
    const clincher = getStat(entry, 'clincher') || '';

    const winsNum = toNumber(wins, -1);
    let pctSort = -1;
    if (sport === 'mlb') {
      pctSort = getEspnStatValue(entry, 'winPercent');
      if (pctSort === null) {
        const raw = String(getStat(entry, 'winPercent') || '').trim();
        const pf = parseFloat(raw.startsWith('.') ? `0${raw}` : raw);
        pctSort = Number.isFinite(pf) ? pf : -1;
      }
    }

    return {
      teamId,
      team,
      short,
      abbr,
      logo,
      w: wins || '-',
      l: losses || '-',
      wl: wins && losses ? `${wins}-${losses}` : '-',
      pct,
      gb,
      clincher,
      seed,
      winsNum,
      pctSort
    };
  });

  if (sport === 'mlb') {
    rows.sort((a, b) => {
      const dp = (b.pctSort ?? -1) - (a.pctSort ?? -1);
      if (dp !== 0) return dp;
      return String(a.team).localeCompare(String(b.team), 'en', { sensitivity: 'base' });
    });
  } else {
    rows.sort((a, b) => {
      if (a.seed !== b.seed) return a.seed - b.seed;
      return b.winsNum - a.winsNum;
    });
  }

  return rows.map((row, index) => {
    const common = {
      teamId: row.teamId,
      team: row.team,
      short: row.short,
      abbr: row.abbr,
      logo: row.logo,
      w: row.w,
      l: row.l,
      wl: row.wl,
      pct: row.pct,
      gb: row.gb,
      clincher: row.clincher
    };
    if (sport === 'mlb') {
      return {
        ...common,
        rank: index + 1,
        pctSort: row.pctSort,
        playoffSeed:
          Number.isFinite(row.seed) && row.seed !== Number.POSITIVE_INFINITY ? row.seed : null
      };
    }
    return {
      ...common,
      rank: Number.isFinite(row.seed) ? row.seed : index + 1
    };
  });
}

// MLB는 컨퍼런스 하위에 디비전이 있어 한 단계 더 flatten 필요
function getConferenceEntries(conf) {
  if (conf?.standings?.entries?.length) return conf.standings.entries;
  return (conf?.children || []).flatMap((div) => div.standings?.entries || []);
}

function mlbDivisionSortKey(name) {
  const n = String(name || '').toLowerCase();
  if (n.includes('east')) return 0;
  if (n.includes('central')) return 1;
  if (n.includes('west')) return 2;
  return 9;
}

function formatMlbDivisionLabel(divName) {
  const n = String(divName || '').toLowerCase();
  if (n.includes('east')) return 'East';
  if (n.includes('central')) return 'Central';
  if (n.includes('west')) return 'West';
  const s = String(divName || '').trim();
  return s.replace(/^american\s+league\s+/i, '').replace(/^national\s+league\s+/i, '').trim() || 'Division';
}

/** ESPN 팀 id → 지구 키 (site.api ESPN v2 MLB는 리그에 children 없이 entries 15개만 주는 경우가 많음) */
const MLB_AMERICAN_DIVISION_BY_TEAM_ID = {
  1: 'east',
  2: 'east',
  10: 'east',
  30: 'east',
  14: 'east',
  4: 'central',
  5: 'central',
  6: 'central',
  7: 'central',
  9: 'central',
  3: 'west',
  11: 'west',
  12: 'west',
  13: 'west',
  18: 'west'
};

const MLB_NATIONAL_DIVISION_BY_TEAM_ID = {
  15: 'east',
  28: 'east',
  21: 'east',
  22: 'east',
  20: 'east',
  16: 'central',
  17: 'central',
  8: 'central',
  23: 'central',
  26: 'central',
  24: 'west',
  27: 'west',
  19: 'west',
  29: 'west',
  25: 'west'
};

const MLB_DIVISION_ORDER = ['east', 'central', 'west'];

function mlbDivisionKeyFromApiName(divName) {
  const n = String(divName || '').toLowerCase();
  if (n.includes('east')) return 'east';
  if (n.includes('central')) return 'central';
  if (n.includes('west')) return 'west';
  return null;
}

function mlbDivisionBlockFromChild(div) {
  const key = mlbDivisionKeyFromApiName(div.name);
  const rows = mapConferenceRows(div.standings.entries, 'mlb');
  if (key) return { division: key, rows };
  return { division: null, label: formatMlbDivisionLabel(div.name), rows };
}

/** 리그 단일 entries(최대 15)를 지구별로 나눔 */
function partitionMlbFlatEntriesByTeamId(entries, leagueKey) {
  const idMap =
    leagueKey === 'american' ? MLB_AMERICAN_DIVISION_BY_TEAM_ID : MLB_NATIONAL_DIVISION_BY_TEAM_ID;
  const buckets = { east: [], central: [], west: [], other: [] };
  for (const e of entries || []) {
    const tid = String(e.team?.id || '');
    const div = idMap[Number(tid)] || idMap[tid] || 'other';
    (buckets[div] || buckets.other).push(e);
  }
  const out = [];
  for (const d of MLB_DIVISION_ORDER) {
    if (buckets[d].length) out.push({ division: d, rows: mapConferenceRows(buckets[d], 'mlb') });
  }
  if (buckets.other.length) {
    out.push({ division: 'other', rows: mapConferenceRows(buckets.other, 'mlb') });
  }
  return out;
}

/**
 * AL/NL 각각 [{ division, rows } | { division:null, label, rows }, ...]
 * — API에 division children가 있으면 사용, 없으면 팀 id로 강제 분할
 */
/** AL/NL 리그 전체 순위(승률·이름) — 지구 순서와 무관 */
function buildMlbLeagueOverallRows(rows) {
  if (!Array.isArray(rows) || !rows.length) return [];
  const sorted = [...rows].sort((a, b) => {
    const pa = Number.isFinite(a.pctSort) ? a.pctSort : -1;
    const pb = Number.isFinite(b.pctSort) ? b.pctSort : -1;
    if (pb !== pa) return pb - pa;
    return String(a.team).localeCompare(String(b.team), 'en', { sensitivity: 'base' });
  });
  return sorted.map((r, i) => ({ ...r, rank: i + 1 }));
}

function mapMlbConferenceToDivisions(conf, leagueKey) {
  if (!conf) return [];
  const rawChildren = conf.children || [];
  const withEntries = rawChildren.filter((d) => d.standings?.entries?.length);

  if (withEntries.length >= 2) {
    return [...withEntries]
      .sort((a, b) => mlbDivisionSortKey(a.name) - mlbDivisionSortKey(b.name))
      .map((div) => mlbDivisionBlockFromChild(div));
  }

  if (withEntries.length === 1) {
    return [mlbDivisionBlockFromChild(withEntries[0])];
  }

  const leagueEntries = conf?.standings?.entries?.length ? conf.standings.entries : [];
  if (leagueEntries.length) {
    return partitionMlbFlatEntriesByTeamId(leagueEntries, leagueKey);
  }

  const fallbackEntries = getConferenceEntries(conf);
  if (fallbackEntries.length) {
    return partitionMlbFlatEntriesByTeamId(fallbackEntries, leagueKey);
  }

  return [];
}

function parseEspnStandingsPayload(payload, sport = 'nba') {
  const config = SPORT_CONFIG[sport] || SPORT_CONFIG.nba;
  const children = payload?.children || [];

  const confA = children.find((c) =>
    String(c.name || '').toLowerCase().includes(config.confNames[0])
  );
  const confB = children.find((c) =>
    String(c.name || '').toLowerCase().includes(config.confNames[1])
  );

  if (sport === 'mlb') {
    const americanDivisions = mapMlbConferenceToDivisions(confA, 'american');
    const nationalDivisions = mapMlbConferenceToDivisions(confB, 'national');
    const flatAmerican = americanDivisions.flatMap((d) => d.rows);
    const flatNational = nationalDivisions.flatMap((d) => d.rows);
    if (!flatAmerican.length && !flatNational.length) return null;
    const standingsSeasonType =
      confA?.standings?.seasonType
      ?? confB?.standings?.seasonType
      ?? payload?.children?.[0]?.standings?.seasonType;
    const mlbOverallAmerican = buildMlbLeagueOverallRows(flatAmerican);
    const mlbOverallNational = buildMlbLeagueOverallRows(flatNational);
    return {
      eastern: flatAmerican.map((row) => ({ ...row, conference: 'American' })),
      western: flatNational.map((row) => ({ ...row, conference: 'National' })),
      mlbByDivision: { american: americanDivisions, national: nationalDivisions },
      mlbOverallByLeague: { american: mlbOverallAmerican, national: mlbOverallNational },
      sport,
      fetchedAt: new Date().toISOString(),
      standingsSeasonType: standingsSeasonType != null ? Number(standingsSeasonType) : null
    };
  }

  const eastern = mapConferenceRows(getConferenceEntries(confA));
  const western = mapConferenceRows(getConferenceEntries(confB));

  if (!eastern.length && !western.length) {
    // 양쪽 모두 비어있으면 이 URL은 유효하지 않은 데이터 → 다음 URL 시도
    return null;
  }

  const standingsSeasonType =
    confA?.standings?.seasonType
    ?? confB?.standings?.seasonType
    ?? payload?.children?.[0]?.standings?.seasonType;

  return {
    eastern: eastern.map((row) => ({ ...row, conference: config.confLabels[0] })),
    western: western.map((row) => ({ ...row, conference: config.confLabels[1] })),
    sport,
    fetchedAt: new Date().toISOString(),
    standingsSeasonType: standingsSeasonType != null ? Number(standingsSeasonType) : null
  };
}

// ── EPL 순위 파싱 (단일 리그 구조) ──
// ── EPL 전용 순위 파서 (축구: rank/ties/points 기준) ──
function mapSoccerRows(entries, leagueId = 'eng.1') {
  return (entries || []).map((entry) => {
    const tm     = entry.team || {};
    const teamId = String(tm.id || '');
    const team   = tm.displayName || tm.shortDisplayName || '-';
    const short  = tm.shortDisplayName || '';
    const abbr   = tm.abbreviation || tm.shortDisplayName || team.slice(0, 3).toUpperCase();
    const logo   = tm.logos?.[0]?.href || `https://a.espncdn.com/i/teamlogos/soccer/500/${teamId}.png`;

    const gs = (name) => {
      const s = (entry.stats || []).find((x) => x.name === name);
      return s ? String(s.displayValue ?? s.value ?? '') : '';
    };

    const rank   = toNumber(gs('rank'), 99);
    const wins   = gs('wins')   || '0';
    const draws  = gs('ties')   || '0';   // ESPN은 무승부를 'ties'로 제공
    const losses = gs('losses') || '0';
    const pts    = gs('points') || '-';

    return {
      teamId, team, short, abbr, logo, rank, leagueId,
      w: wins, d: draws, l: losses, pts,
      gb: '-', pct: '-', wl: `${wins}-${draws}-${losses}`,
      clincher: '', conference: leagueId
    };
  }).sort((a, b) => a.rank - b.rank);
}

// 모든 축구 리그에 사용 가능한 범용 순위 조회
async function fetchSoccerStandings(leagueId = 'eng.1') {
  const urls = getSoccerUrls(leagueId, 'standings');
  for (const url of urls) {
    try {
      const response = await axios.get(url, { timeout: 15000, headers: HTTP_HEADERS });
      const payload  = response.data;

      // FIFA World Cup: 조별(children) — 단일 standings.entries 가 아님
      // FA Cup: ESPN standings는 리그형 테이블이 없음(토너먼트) — 빈 결과로 UI에서 안내
      if (leagueId === 'eng.fa') {
        return {
          table: [],
          teams: [],
          leagueId,
          faCupNoLeagueTable: true,
          fetchedAt: new Date().toISOString()
        };
      }

      if (leagueId === WC_LEAGUE_ID) {
        const children = payload?.children;
        if (!Array.isArray(children) || !children.length) {
          throw new Error('[fifa.world] children 없음');
        }
        const worldCupGroups = [];
        const teamIdSeen = new Set();
        const allTable = [];
        for (const ch of children) {
          const entries = ch?.standings?.entries;
          if (!Array.isArray(entries) || !entries.length) continue;
          const gName = ch.name || ch.displayName || ch.abbreviation || 'Group';
          const gId = String(ch.id ?? ch.uid ?? gName);
          const table = mapSoccerRows(entries, leagueId).map((row) => ({
            ...row,
            conference: gName,
            groupName: gName,
            groupId: gId
          }));
          worldCupGroups.push({ groupId: gId, groupName: gName, table });
          for (const row of table) {
            if (teamIdSeen.has(row.teamId)) continue;
            teamIdSeen.add(row.teamId);
            allTable.push(row);
          }
        }
        if (!worldCupGroups.length) throw new Error('[fifa.world] 조별 순위 없음');
        const teams = allTable.map((r) => ({
          id: r.teamId, name: r.team, abbr: r.abbr, logo: r.logo
        }));
        return {
          table: allTable,
          teams,
          worldCupGroups,
          leagueId,
          fetchedAt: new Date().toISOString()
        };
      }

      const entries =
        payload?.children?.[0]?.standings?.entries ||
        payload?.standings?.[0]?.entries ||
        payload?.children?.[0]?.children?.[0]?.standings?.entries ||
        [];

      if (!entries.length) throw new Error(`[${leagueId}] 순위 엔트리 없음`);

      const table = mapSoccerRows(entries, leagueId);
      const teams = table.map((r) => ({
        id: r.teamId, name: r.team, abbr: r.abbr, logo: r.logo
      }));

      return { table, teams, leagueId, fetchedAt: new Date().toISOString() };
    } catch (error) {
      console.error(`[standings:soccer:${leagueId}] 실패`, { url, message: error.message });
    }
  }
  throw new Error(`[soccer:${leagueId}] 모든 순위 소스 실패`);
}

/** ESPN: seasontype 2=정규, 3=포스트시즌(플레이오프) */
function getNbaStandingsUrls(seasonType = 2) {
  const y = nbaSeasonYearKST();
  const bust = Date.now();
  const q = `season=${y}&seasontype=${seasonType}&_=${bust}`;
  return [
    `https://site.api.espn.com/apis/v2/sports/basketball/nba/standings?${q}`,
    `https://site.web.api.espn.com/apis/v2/sports/basketball/nba/standings?${q}`
  ];
}

async function fetchStandings(sport = 'nba', options = {}) {
  const config = SPORT_CONFIG[sport] || SPORT_CONFIG.nba;
  let urls;
  if (sport === 'nba') {
    const st =
      options.nbaSeasonType != null ? Number(options.nbaSeasonType) : 2;
    urls = getNbaStandingsUrls(st);
  } else if (typeof config.getStandingsUrls === 'function') {
    urls = config.getStandingsUrls();
  } else {
    urls = config.standingsUrls;
  }

  for (const url of urls) {
    try {
      const response = await axios.get(url, { timeout: 15000, headers: HTTP_HEADERS });
      const result = parseEspnStandingsPayload(response.data, sport);
      if (result) {
        if (sport === 'nba') {
          const st =
            options.nbaSeasonType != null ? Number(options.nbaSeasonType) : 2;
          result.nbaRequestedView = st === 3 ? 'playoff' : 'regular';
        }
        return result;
      }
    } catch (error) {
      console.warn(`[standings:${sport}] URL 실패, 다음 소스 시도`, {
        url,
        status: error.response?.status,
        msg: error.message
      });
    }
  }

  throw new Error(`[${sport}] 유효한 순위 데이터를 가져오지 못했습니다`);
}

// ── NBA 플레이오프 대진 (postseason scoreboard → 시리즈별 집계) ──
function nbaTeamBriefFromCompetitor(c) {
  const tm = c?.team || {};
  const raw = (x) => (x != null && /^[0-9a-fA-F]{6}$/.test(String(x).trim()) ? `#${String(x).trim().toLowerCase()}` : null);
  return {
    id: String(tm.id ?? ''),
    abbr: tm.abbreviation || tm.shortDisplayName || '—',
    name: tm.shortDisplayName || tm.displayName || '',
    logo: (tm.logo || tm.logos?.[0]?.href || '').trim(),
    color: raw(tm.color),
    altColor: raw(tm.alternateColor)
  };
}

function nbaMatchupPairKey(m) {
  return [m.home.id, m.away.id].sort().join('-');
}

function nbaRoundSortFromName(roundRaw) {
  const n = String(roundRaw || '').toLowerCase();
  if (n.includes('1st round')) return 10;
  if (n.includes('semifinal') || (n.includes('conf') && n.includes('sem'))) return 20;
  if (n.includes('conference') && n.includes('final') && !n.includes('1st')) return 30;
  return 15;
}

function classifyNbaPlayoffHeadline(headline) {
  if (!headline || typeof headline !== 'string') return null;
  if (headline.startsWith('NBA Play-In')) {
    return {
      section: 'playin',
      sort: 0,
      groupKey: headline,
      displayTitle: headline.replace(/^NBA Play-In\s*-\s*/i, '').trim()
    };
  }
  if (headline.startsWith('NBA Finals')) {
    return { section: 'finals', sort: 100, groupKey: 'NBA Finals', displayTitle: 'NBA Finals' };
  }
  let m = headline.match(/^(East|West)\s+(.+?)\s*-\s*Game/i);
  if (!m) {
    m = headline.match(/^(Eastern|Western)\s+(.+?)\s*-\s*Game/i);
    if (!m) return null;
    const confLong = m[1];
    const conference = confLong.startsWith('East') ? 'East' : 'West';
    const roundRaw = m[2].trim();
    const base = nbaRoundSortFromName(roundRaw);
    const confBias = conference === 'West' ? 0 : 1;
    return {
      section: 'conf',
      sort: base + confBias,
      groupKey: `${conference}|${roundRaw}`,
      conference,
      roundRaw,
      displayTitle: `${confLong} ${roundRaw}`
    };
  }
  const conference = m[1];
  const roundRaw = m[2].trim();
  const base = nbaRoundSortFromName(roundRaw);
  const confBias = conference === 'West' ? 0 : 1;
  return {
    section: 'conf',
    sort: base + confBias,
    groupKey: `${conference}|${roundRaw}`,
    conference,
    roundRaw,
    displayTitle: `${conference} ${roundRaw}`
  };
}

/** 동·서 같은 단계 라운드를 한 페이지로 묶기 위한 키 */
function nbaPlayoffMergeBucketKey(meta) {
  if (!meta) return 'misc';
  if (meta.section === 'playin') return 'playin';
  if (meta.section === 'finals') return 'finals';
  if (meta.section === 'conf') {
    const rn = String(meta.roundRaw || '').toLowerCase();
    if (rn.includes('1st round')) return 'r1';
    if (rn.includes('semifinal') || (rn.includes('conf') && rn.includes('sem'))) return 'r2';
    if (rn.includes('conference') && rn.includes('final') && !rn.includes('1st')) return 'r3';
  }
  return meta.groupKey || 'misc';
}

/** ESPN이 세미/컨퍼런스 파이널을 아직 안 올린 경우 r1·파이널만 있어 네비가 건너뛰는 것처럼 보임 → 빈 슬롯 삽입 */
function injectMissingNbaPlayoffRounds(sections) {
  const canonical = ['playin', 'r1', 'r2', 'r3', 'finals'];
  const byRound = new Map();
  const misc = [];
  for (const s of sections) {
    if (s.roundId && canonical.includes(s.roundId)) {
      byRound.set(s.roundId, s);
    } else {
      misc.push(s);
    }
  }
  const hasR1 = byRound.has('r1');
  const hasFinals = byRound.has('finals');
  const out = [];
  for (const id of canonical) {
    if (byRound.has(id)) {
      out.push(byRound.get(id));
      continue;
    }
    if ((id === 'r2' || id === 'r3') && hasR1 && hasFinals) {
      out.push({
        sort: id === 'r2' ? 20 : 30,
        roundId: id,
        displayTitle: id,
        groupKey: id,
        matchups: [],
        roundPlaceholder: true
      });
    }
  }
  return [...out, ...misc].sort((a, b) => {
    if (a.sort !== b.sort) return a.sort - b.sort;
    return String(a.groupKey).localeCompare(String(b.groupKey));
  });
}

function nbaPlayoffSortForMergeKey(mergeKey, meta) {
  if (mergeKey === 'playin') return 0;
  if (mergeKey === 'r1') return 10;
  if (mergeKey === 'r2') return 20;
  if (mergeKey === 'r3') return 30;
  if (mergeKey === 'finals') return 100;
  return meta?.sort ?? 50;
}

function mergeNbaRicherMatchup(a, b) {
  const score = (m) => {
    let s = (m.winsHome || 0) + (m.winsAway || 0);
    if (m.home.abbr && m.home.abbr !== 'TBD') s += 5;
    if (m.away.abbr && m.away.abbr !== 'TBD') s += 5;
    if (m.summary && !/^Series starts/i.test(m.summary)) s += 2;
    return s;
  };
  return score(b) > score(a) ? b : a;
}

function extractNbaPlayoffSeriesMatchup(comp) {
  const series = comp.series;
  if (!series || series.type !== 'playoff') return null;
  const competitors = comp.competitors || [];
  const home = competitors.find((c) => c.homeAway === 'home');
  const away = competitors.find((c) => c.homeAway === 'away');
  if (!home?.team || !away?.team) return null;

  const hid = String(home.team.id);
  const aid = String(away.team.id);
  let wh = 0;
  let wa = 0;
  for (const row of series.competitors || []) {
    const rid = String(row.id);
    if (rid === hid) wh = Number(row.wins) || 0;
    if (rid === aid) wa = Number(row.wins) || 0;
  }
  if ((hid === '-1' || hid === '-2') && (aid === '-1' || aid === '-2')) {
    const s0 = series.competitors?.[0];
    const s1 = series.competitors?.[1];
    if (s0 && s1) {
      wh = Number(s0.wins) || 0;
      wa = Number(s1.wins) || 0;
    }
  }

  return {
    home: nbaTeamBriefFromCompetitor(home),
    away: nbaTeamBriefFromCompetitor(away),
    winsHome: wh,
    winsAway: wa,
    summary: series.summary || '',
    seriesMode: true,
    tbdSlot:
      String(home?.team?.abbreviation || '').toUpperCase() === 'TBD' &&
      String(away?.team?.abbreviation || '').toUpperCase() === 'TBD'
  };
}

function extractNbaPlayinSingleGameMatchup(comp) {
  const competitors = comp.competitors || [];
  const home = competitors.find((c) => c.homeAway === 'home');
  const away = competitors.find((c) => c.homeAway === 'away');
  if (!home?.team?.id || !away?.team?.id) return null;
  const hs = parseInt(String(home.score ?? ''), 10);
  const as = parseInt(String(away.score ?? ''), 10);
  const done = !!comp.status?.type?.completed;
  return {
    home: nbaTeamBriefFromCompetitor(home),
    away: nbaTeamBriefFromCompetitor(away),
    winsHome: done && hs > as ? 1 : 0,
    winsAway: done && as > hs ? 1 : 0,
    summary: comp.status?.type?.shortDetail || comp.status?.type?.detail || '',
    seriesMode: false,
    homePts: Number.isFinite(hs) ? hs : null,
    awayPts: Number.isFinite(as) ? as : null
  };
}

function parseNbaPlayoffScoreboardEvents(events) {
  const buckets = new Map();

  for (const ev of events || []) {
    const comp = ev.competitions?.[0];
    if (!comp) continue;
    const headline = comp.notes?.find((n) => n.type === 'event')?.headline;
    if (!headline) continue;
    const meta = classifyNbaPlayoffHeadline(headline);
    if (!meta) continue;

    let matchup = null;
    if (meta.section === 'playin') {
      matchup = extractNbaPlayinSingleGameMatchup(comp);
    } else if (comp.series && comp.series.type === 'playoff') {
      matchup = extractNbaPlayoffSeriesMatchup(comp);
    } else {
      matchup = extractNbaPlayinSingleGameMatchup(comp);
    }
    if (!matchup) continue;

    if (meta.conference) {
      matchup.sourceConference = meta.conference;
      matchup.sourceRoundRaw = meta.roundRaw;
    }
    if (matchup.tbdSlot && (ev.shortName || ev.name)) {
      matchup.eventHint = String(ev.shortName || ev.name || '').trim();
    }

    const mergeKey = nbaPlayoffMergeBucketKey(meta);
    const sortVal = nbaPlayoffSortForMergeKey(mergeKey, meta);
    const known = ['playin', 'r1', 'r2', 'r3', 'finals'].includes(mergeKey);

    if (!buckets.has(mergeKey)) {
      buckets.set(mergeKey, {
        sort: sortVal,
        roundId: known ? mergeKey : 'misc',
        miscLabel: known ? null : meta.displayTitle,
        groupKey: mergeKey,
        matchups: new Map()
      });
    } else {
      const b = buckets.get(mergeKey);
      b.sort = Math.min(b.sort, sortVal);
      if (!known && !b.miscLabel) b.miscLabel = meta.displayTitle;
    }
    const b = buckets.get(mergeKey);
    const pk = nbaMatchupPairKey(matchup);
    const prev = b.matchups.get(pk);
    b.matchups.set(pk, prev ? mergeNbaRicherMatchup(prev, matchup) : matchup);
  }

  const sections = injectMissingNbaPlayoffRounds(
    [...buckets.values()]
      .sort((a, b) => a.sort - b.sort || String(a.groupKey).localeCompare(String(b.groupKey)))
      .map((bucket) => ({
        sort: bucket.sort,
        roundId: bucket.roundId,
        displayTitle: bucket.miscLabel || bucket.groupKey,
        groupKey: bucket.groupKey,
        matchups: [...bucket.matchups.values()].sort((m1, m2) => {
          const w = (x) => (x.sourceConference === 'West' ? 0 : x.sourceConference === 'East' ? 1 : 2);
          const cw = w(m1) - w(m2);
          if (cw !== 0) return cw;
          return String(m1.home.abbr).localeCompare(String(m2.home.abbr), 'en');
        })
      }))
  );

  return { sections };
}

/**
 * 기간 스코어보드. ESPN이 dates=시작-끝 형식을 400으로 거절해서 월 단위(dates=YYYYMM)로 나눠 받음.
 * segment: 'soccer/eng.1' 등, start/end: 'YYYY-MM-DD'(또는 하이픈 없이). 걸친 달 전체가 오므로 호출한 쪽에서 날짜를 거름.
 * 일부 달만 실패하면 받은 것만 쓰고, 모두 실패하면 throw.
 */
const monthScoreboardCache = new Map();   // url 경로 → { at, promise }
const MONTH_SCOREBOARD_TTL_MS = 30 * 1000;

function fetchMonthScoreboard(segment, ym, extraQs) {
  const pathQs = `${segment}/scoreboard?dates=${ym}&limit=500${extraQs}`;
  const hit = monthScoreboardCache.get(pathQs);
  if (hit && Date.now() - hit.at < MONTH_SCOREBOARD_TTL_MS) return hit.promise;
  const get = (host) => axios.get(`https://${host}/apis/site/v2/sports/${pathQs}`, { timeout: 15000, headers: HTTP_HEADERS })
    .then((res) => (Array.isArray(res.data?.events) ? res.data.events : []));
  const promise = get('site.api.espn.com').catch(() => get('site.web.api.espn.com'));
  monthScoreboardCache.set(pathQs, { at: Date.now(), promise });
  promise.catch(() => monthScoreboardCache.delete(pathQs));
  return promise;
}

async function fetchScoreboardRange(segment, start, end, extraQs = '') {
  const s = String(start).replace(/-/g, ''), e = String(end).replace(/-/g, '');
  const months = [];
  // ESPN 날짜는 미국 기준 — 한국 시각 1일 오전 경기는 전달에 있으므로 하루 앞에서 시작
  const from = new Date(Date.UTC(+s.slice(0, 4), +s.slice(4, 6) - 1, +s.slice(6, 8) - 1));
  for (let y = from.getUTCFullYear(), mo = from.getUTCMonth() + 1; ; ) {
    const ym = `${y}${String(mo).padStart(2, '0')}`;
    if (ym > e.slice(0, 6)) break;
    months.push(ym);
    if (++mo > 12) { mo = 1; y++; }
  }
  const settled = await Promise.allSettled(months.map((ym) => fetchMonthScoreboard(segment, ym, extraQs)));
  const ok = settled.filter((r) => r.status === 'fulfilled');
  if (!ok.length) throw settled[0].reason;
  const byId = new Map();
  ok.flatMap((r) => r.value).forEach((ev) => byId.set(String(ev.id), ev));
  return [...byId.values()];
}

async function fetchNbaPlayoffBracket() {
  // 10–12월에는 새 시즌(종료연도) 기준 — 지난 시즌 플레이오프 대진이 남지 않도록
  const y = nbaSeasonYearKST();
  try {
    const events = await fetchScoreboardRange('basketball/nba', `${y}0402`, `${y}0701`, '&seasontype=3');
    const parsed = parseNbaPlayoffScoreboardEvents(events);
    if (parsed.sections.length) {
      return { ...parsed, fetchedAt: new Date().toISOString() };
    }
  } catch (error) {
    console.warn('[nba:playoff-bracket] 실패', { msg: error.message });
  }

  return { sections: [], fetchedAt: null, error: 'No playoff events' };
}

// ── MLB 투수 정보 추출 헬퍼 ──
function extractProbablePitcher(competitor) {
  const prob = competitor?.probables?.[0];
  if (!prob?.athlete) return null;
  const era  = (prob.statistics || []).find((s) => s.abbreviation === 'ERA')?.displayValue || '';
  const wins = (prob.statistics || []).find((s) => s.abbreviation === 'W')?.displayValue  || '';
  const loss = (prob.statistics || []).find((s) => s.abbreviation === 'L')?.displayValue  || '';
  const record = prob.record || (wins || loss ? `(${wins}-${loss}${era ? ', ' + era + ' ERA' : ''})` : '');
  return {
    name:   prob.athlete.shortName || prob.athlete.displayName || '',
    record: record   // e.g. "(0-1, 0.90)"
  };
}

function mapTeamGameStatus(event, teamId, sport = 'nba') {
  const competition = event.competitions?.[0];
  const competitors = competition?.competitors || [];
  const myTeam = competitors.find((c) => String(c.team?.id) === String(teamId));
  if (!myTeam) return null;

  const opponent = competitors.find((c) => String(c.team?.id) !== String(teamId));
  const statusType = event.status?.type || competition?.status?.type || {};
  const state = statusType.state;
  const detail = event.status?.type?.detail || '';
  const shortDetail = event.status?.type?.shortDetail || detail;

  const myScore = myTeam.score || '0';
  const oppScore = opponent?.score || '0';
  const myAbbr = myTeam.team?.abbreviation || myTeam.team?.shortDisplayName || 'MY';
  const oppAbbr = opponent?.team?.abbreviation || opponent?.team?.shortDisplayName || 'OPP';
  const opponentName = opponent?.team?.shortDisplayName || opponent?.team?.displayName || '상대팀';
  const isHome = myTeam.homeAway === 'home';
  const myLogo = myTeam.team?.logo || '';
  const oppLogo = opponent?.team?.logo || '';

  const venueObj = competition?.venue || {};
  const venue = venueObj.fullName || '';
  const venueCity = venueObj.address?.city || '';

  // ── MLB 전용: 투수 정보 ──
  let pitcher = null;
  if (sport === 'mlb') {
    if (state === 'in') {
      // 진행 중: situation.pitcher (현재 마운드 투수)
      const sit = competition?.situation?.pitcher;
      if (sit?.athlete) {
        pitcher = {
          mode:    'current',
          name:    sit.athlete.shortName || sit.athlete.displayName || '',
          summary: sit.summary || ''   // "2.2 IP, 0 ER, 4 H, 4 K, BB"
        };
      }
    } else {
      // 경기 전/후: probables (선발 투수)
      const myProb  = extractProbablePitcher(myTeam);
      const oppProb = extractProbablePitcher(opponent);
      if (myProb || oppProb) {
        pitcher = {
          mode:   'probable',
          my:     myProb,
          opp:    oppProb,
          myAbbr, oppAbbr
        };
      }
    }
  }

  const matchKey = event?.id != null ? String(event.id) : '';

  if (state === 'in') {
    return {
      mode: 'live',
      myScore, oppScore, myAbbr, oppAbbr, myLogo, oppLogo, opponentName,
      period: shortDetail || detail,
      isHome, pitcher, venue, venueCity,
      scoreKey: `${myScore}-${oppScore}`,
      matchKey
    };
  }
  if (state === 'pre') {
    return {
      mode: 'pre', myAbbr, oppAbbr, myLogo, oppLogo, opponentName, isHome, startDateISO: event.date, pitcher, venue, venueCity,
      matchKey
    };
  }
  if (state === 'post') {
    const myWon = Number(myScore) > Number(oppScore);
    return {
      mode: 'post',
      myScore, oppScore, myAbbr, oppAbbr, myLogo, oppLogo, opponentName,
      result: myWon ? 'W' : Number(myScore) === Number(oppScore) ? 'D' : 'L',
      isHome, pitcher, venue, venueCity,
      scoreKey: `${myScore}-${oppScore}`,
      matchKey
    };
  }

  return { mode: 'unknown', detail: detail || '상태 확인 중' };
}

async function fetchTeamGameStatus(teamId, sport = 'nba', leagueId = null) {
  if (!teamId) {
    return { mode: 'none', title: '팀 미선택', detail: '응원 팀을 먼저 선택해 주세요.' };
  }

  // 하위 호환: sport:'epl' → sport:'soccer', leagueId:'eng.1'
  if (sport === 'epl') { sport = 'soccer'; leagueId = leagueId || 'eng.1'; }
  if (sport === 'worldcup') { sport = 'soccer'; leagueId = leagueId || WC_LEAGUE_ID; }

  const scoreboardUrls = (sport === 'soccer' && leagueId)
    ? getSoccerUrls(leagueId, 'scoreboard')
    : (SPORT_CONFIG[sport]?.scoreboardUrls || SPORT_CONFIG.nba.scoreboardUrls);

  let lastError;

  for (const url of scoreboardUrls) {
    try {
      const response = await axios.get(url, { timeout: 15000, headers: HTTP_HEADERS });
      const allEvents = Array.isArray(response.data?.events) ? response.data.events : [];
      const events = allEvents.filter((ev) =>
        eventMatchesScoreboardSlate(ev, response.data, sport)
      );

      if (!events.length) {
        return { mode: 'none', title: '오늘 경기 없음', detail: '오늘 예정된 경기가 없습니다.' };
      }

      const matched = events.find((event) =>
        (event.competitions?.[0]?.competitors || []).some(
          (c) => String(c.team?.id) === String(teamId)
        )
      );

      if (!matched) {
        return { mode: 'none', title: '오늘 경기 없음', detail: '오늘 예정된 경기가 없습니다.' };
      }

      const result = mapTeamGameStatus(matched, teamId, sport);
      if (!result) {
        return { mode: 'none', title: '오늘 경기 없음', detail: '오늘 예정된 경기가 없습니다.' };
      }
      return result;
    } catch (error) {
      lastError = error;
      console.error(`[scoreboard:${sport}] 소스 호출 실패`, {
        url,
        statusCode: error.response?.status,
        message: error.message
      });
    }
  }

  return {
    mode: 'error',
    title: '경기 정보 확인 중...',
    detail: `네트워크 오류 (${lastError?.response?.status || 'ERR'})`
  };
}

/** 스코어보드/팀 API 공통: 이벤트 → 다음 경기 응답 */
function soccerNextGameResultFromEvent(ev, teamId) {
  const competition = ev.competitions?.[0];
  const competitors = competition?.competitors || [];
  const myCompetitor = competitors.find((c) => String(c.team?.id) === String(teamId));
  const opp = competitors.find((c) => String(c.team?.id) !== String(teamId));
  if (!myCompetitor || !opp) return null;
  return {
    date: ev.date,
    isHome: myCompetitor.homeAway === 'home',
    opponent: {
      name:
        opp.team?.displayName
        || opp.team?.shortDisplayName
        || opp.team?.name
        || '상대팀',
      abbreviation: opp.team?.abbreviation || opp.team?.shortDisplayName || '',
      logo: opp.team?.logos?.[0]?.href || opp.team?.logo || ''
    }
  };
}

/**
 * 팀 API의 nextEvent가 비어 있는 경우가 많음(특히 fifa.world 국가대표).
 * 스코어보드 기간 조회로 미래 일정을 보완한다.
 */
async function fetchNextGameSoccerScoreboardFallback(teamId, leagueId) {
  const now = new Date();
  let start = todayKST();
  let end = new Date(now.getTime() + 200 * 86400000).toISOString().slice(0, 10);
  if (leagueId === WC_LEAGUE_ID) {
    start = `${yearKST()}0601`;
    end = `${yearKST()}0731`;
  }
  let events;
  try {
    events = await fetchScoreboardRange(`soccer/${leagueId}`, start, end);
  } catch (e) {
    console.warn('[schedule:soccer:scoreboard-fallback] 실패', { leagueId, message: e.message });
    return null;   // 조회 실패를 '시즌 종료'로 보면 응원 팀이 홈에서 숨겨짐
  }
  const pick = events
    .filter((ev) => {
      const comps = ev.competitions?.[0]?.competitors || [];
      return comps.some((c) => String(c.team?.id) === String(teamId))
        && ev.status?.type?.state !== 'post' && new Date(ev.date) > now;
    })
    .sort((a, b) => new Date(a.date) - new Date(b.date))[0];
  return (pick && soccerNextGameResultFromEvent(pick, teamId)) || { seasonEnd: true };
}

/** 축구: 팀 정보 API의 nextEvent → 없으면 스코어보드 폴백 */
async function fetchNextGameSoccer(teamId, leagueId) {
  const url = `https://site.api.espn.com/apis/site/v2/sports/soccer/${leagueId}/teams/${teamId}`;
  try {
    const response = await axios.get(url, { timeout: 15000, headers: HTTP_HEADERS });
    const nextEvents = Array.isArray(response.data?.team?.nextEvent) ? response.data.team.nextEvent : [];
    const now = new Date();

    const next = nextEvents.find((ev) => {
      const state = ev.competitions?.[0]?.status?.type?.state;
      const d = new Date(ev.date);
      return (state === 'pre' || state === 'scheduled') && d > now;
    });

    if (next) {
      const mapped = soccerNextGameResultFromEvent(next, teamId);
      if (mapped) return mapped;
    }
  } catch (error) {
    console.error(`[schedule:soccer:${leagueId}] 팀 nextEvent 조회 실패`, {
      teamId, message: error.message, status: error.response?.status
    });
  }

  return fetchNextGameSoccerScoreboardFallback(teamId, leagueId);
}

async function fetchNextGame(teamId, sport = 'nba', leagueId = null) {
  if (!teamId) return null;
  if (sport === 'epl') { sport = 'soccer'; leagueId = leagueId || 'eng.1'; }
  if (sport === 'worldcup') { sport = 'soccer'; leagueId = leagueId || WC_LEAGUE_ID; }

  // 축구: nextEvent 필드를 가진 팀 정보 API 사용 (schedule 엔드포인트는 미래 일정 미포함)
  if (sport === 'soccer' && leagueId) {
    try {
      return await fetchNextGameSoccer(teamId, leagueId);
    } catch (error) {
      console.error(`[schedule:soccer:${leagueId}] fetchNextGame 실패`, {
        teamId, message: error.message, status: error.response?.status
      });
      return null;
    }
  }

  const scheduleBase = SPORT_CONFIG[sport]?.scheduleBase || SPORT_CONFIG.nba.scheduleBase;
  const url = `${scheduleBase}/${teamId}/schedule`;
  try {
    const response = await axios.get(url, { timeout: 15000, headers: HTTP_HEADERS });
    const events = Array.isArray(response.data?.events) ? response.data.events : [];
    const now = new Date();

    const next = events.find((ev) => {
      const state = ev.competitions?.[0]?.status?.type?.state;
      if (!state || !ev.date) return false;
      if (new Date(ev.date) <= now) return false;
      return state === 'pre' || state === 'scheduled';
    });

    if (!next) {
      // 홈 카드 오프시즌 판정용: 마지막으로 끝난 경기 시각 (플옵 라운드 사이 공백은 유예)
      const lastPlayed = events
        .filter((ev) => ev.date && ev.competitions?.[0]?.status?.type?.state === 'post')
        .map((ev) => ev.date)
        .sort()
        .pop();
      return { seasonEnd: true, lastGameDate: lastPlayed || null };
    }

    const competition = next.competitions?.[0];
    const competitors = competition?.competitors || [];
    const myCompetitor = competitors.find((c) => String(c.team?.id) === String(teamId));
    const opp = competitors.find((c) => String(c.team?.id) !== String(teamId));

    return {
      date: next.date,
      isHome: myCompetitor?.homeAway === 'home',
      opponent: {
        name:
          opp?.team?.displayName
          || opp?.team?.shortDisplayName
          || opp?.team?.name
          || '상대팀',
        abbreviation: opp?.team?.abbreviation || opp?.team?.shortDisplayName || '',
        logo: opp?.team?.logo || opp?.team?.logos?.[0]?.href || ''
      }
    };
  } catch (error) {
    console.error(`[schedule:${sport}] fetchNextGame 실패`, {
      teamId, message: error.message, status: error.response?.status
    });
    return null;
  }
}

// 위젯은 다크 전용 — 시스템이 라이트 모드여도 글래스 배경을 어둡게
nativeTheme.themeSource = 'dark';

function createWindow() {
  const raw = loadWindowStateRaw();
  const bounds = raw ? validateWindowBounds(raw) : null;

  const winOptions = {
    title: 'PEEKS',
    minWidth: MIN_WIN_WIDTH,
    minHeight: MIN_WIN_HEIGHT,
    resizable: true,
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 14, y: 16 },
    transparent: true,
    backgroundColor: '#00000000',
    // 글래스(vibrancy)는 렌더러가 window:set-glass로 켜고 끔 (고스트·투명도 조절 시 끔)
    visualEffectState: 'active',
    alwaysOnTop: true,
    skipTaskbar: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  };

  if (bounds) {
    winOptions.width = bounds.width;
    winOptions.height = bounds.height;
    if (bounds.center) {
      winOptions.center = true;
    } else {
      winOptions.x = bounds.x;
      winOptions.y = bounds.y;
    }
  } else {
    winOptions.width = DEFAULT_WIN_WIDTH;
    winOptions.height = DEFAULT_WIN_HEIGHT;
    winOptions.center = true;
  }

  const win = new BrowserWindow(winOptions);

  win.setAlwaysOnTop(true, 'screen-saver');
  attachWindowStatePersistence(win);

  const pushPeekWindowState = () => {
    if (win.isDestroyed()) return;
    win.webContents.send('peeks:peek-state', {
      minimized: win.isMinimized(),
      hidden: !win.isVisible()
    });
  };
  win.on('minimize', pushPeekWindowState);
  win.on('restore', pushPeekWindowState);
  win.on('show', pushPeekWindowState);
  win.on('hide', pushPeekWindowState);
  win.webContents.once('did-finish-load', pushPeekWindowState);

  win.loadFile(path.join(__dirname, 'index.html'));
  return win;
}

// ── 전체 경기 매핑 ──
function mapGameRow(event) {
  const competition = event.competitions?.[0];
  const competitors = competition?.competitors || [];
  const away = competitors.find((c) => c.homeAway === 'away') || competitors[0];
  const home = competitors.find((c) => c.homeAway === 'home') || competitors[1];
  if (!away || !home) return null;

  const statusType = event.status?.type || {};
  const getInfo = (c) => {
    const tm = c?.team || {};
    const abbr = tm.abbreviation || tm.shortDisplayName || '???';
    const name = tm.displayName || tm.shortDisplayName || tm.name || abbr;
    return {
      id:    String(tm.id || ''),
      abbr,
      name,
      short: tm.shortDisplayName || name,
      logo:  tm.logos?.[0]?.href || tm.logo || '',
      score: c?.score ?? ''
    };
  };

  return {
    id:     event.id,
    state:  statusType.state || 'pre',
    status: statusType.shortDetail || statusType.detail || '',
    date:   event.date,
    away:   getInfo(away),
    home:   getInfo(home)
  };
}

// ── 통합 달력: 즐겨찾기 팀 전 종목 일정 ──
function kstDateKeyFromIso(iso) {
  if (!iso) return '';
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Seoul',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).format(new Date(iso));
}

function addDaysToDateKey(key, delta) {
  const [y, m, d] = key.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d, 3, 0, 0));
  dt.setUTCDate(dt.getUTCDate() + delta);
  return kstDateKeyFromIso(dt.toISOString());
}

function isDateKeyInRange(key, startKey, endKey) {
  return key >= startKey && key <= endKey;
}

function parseEspnCompetitorScore(score) {
  if (score == null || score === '') return '';
  if (typeof score === 'object') {
    const v = score.displayValue ?? score.value;
    return v != null && v !== '' ? String(v) : '';
  }
  return String(score);
}

function calendarTeamFromCompetitor(c) {
  const tm = c?.team || {};
  return {
    id: String(tm.id || ''),
    abbr: tm.abbreviation || tm.shortDisplayName || '???',
    name: tm.displayName || tm.shortDisplayName || tm.name || tm.abbreviation || '???',
    short: tm.shortDisplayName || '',
    logo: tm.logos?.[0]?.href || tm.logo || '',
    score: parseEspnCompetitorScore(c?.score)
  };
}

function calendarLeagueLabel(sport, leagueId) {
  if (sport === 'worldcup') return SOCCER_LEAGUES[WC_LEAGUE_ID]?.name || 'FIFA World Cup';
  if (sport === 'soccer' && leagueId) {
    const meta = SOCCER_LEAGUES[leagueId];
    if (meta) return meta.name;
  }
  const labels = { nba: 'NBA', mlb: 'MLB', kbo: 'KBO' };
  return labels[sport] || sport;
}

function worldCupCalendarEntryId(eventId) {
  return `worldcup_${eventId}`;
}

/** 응원국 없이 WC 섹션에 넣을 때 — 홈 기준으로 표시 */
function mapWcNeutralCalendarEntry(event) {
  const competition = event.competitions?.[0];
  const competitors = competition?.competitors || [];
  const homeComp = competitors.find((c) => c.homeAway === 'home') || competitors[0];
  const awayComp = competitors.find((c) => c.homeAway === 'away')
    || competitors.find((c) => c !== homeComp);
  if (!homeComp?.team?.id || !awayComp?.team?.id) return null;
  const entry = mapEventToCalendarEntry(event, homeComp.team.id, 'worldcup', WC_LEAGUE_ID);
  if (!entry) return null;
  entry.id = worldCupCalendarEntryId(event.id);
  return entry;
}

function mapEventToCalendarEntry(event, teamId, sport, leagueId) {
  const competition = event.competitions?.[0];
  const competitors = competition?.competitors || [];
  const myComp = competitors.find((c) => String(c.team?.id) === String(teamId));
  const oppComp = competitors.find((c) => String(c.team?.id) !== String(teamId));
  if (!myComp || !oppComp) return null;

  const statusType = event.status?.type || competition?.status?.type || {};
  const my = calendarTeamFromCompetitor(myComp);
  const opp = calendarTeamFromCompetitor(oppComp);

  const venueObj = competition?.venue || {};
  return {
    id: `${sport}_${event.id}_${teamId}`,
    gameId: String(event.id),
    sport,
    leagueId: leagueId || null,
    leagueLabel: calendarLeagueLabel(sport, leagueId),
    teamId: String(teamId),
    teamAbbr: my.abbr,
    teamName: my.name,
    teamShort: my.short,
    teamLogo: my.logo,
    date: event.date,
    isHome: myComp.homeAway === 'home',
    state: statusType.state || 'pre',
    status: statusType.shortDetail || statusType.detail || '',
    myScore: parseEspnCompetitorScore(my.score),
    oppScore: parseEspnCompetitorScore(opp.score),
    venue: venueObj.fullName || venueObj.name || '',
    opp
  };
}

function mapKboGameToCalendarEntry(game, teamCode) {
  const isHome = game.homeTeamCode === teamCode;
  const myTeam = kboTeamByCode(teamCode);
  const oppCode = isHome ? game.awayTeamCode : game.homeTeamCode;
  const oppTeam = kboTeamByCode(oppCode);
  const status = String(game.statusCode || '').trim().toUpperCase();
  let state = 'pre';
  if (status === 'STARTED' || status === 'LIVE' || status === 'IN_PROGRESS') state = 'in';
  else if (status === 'RESULT' || status === 'FINAL') state = 'post';

  const myScore = isHome ? game.homeTeamScore : game.awayTeamScore;
  const oppScore = isHome ? game.awayTeamScore : game.homeTeamScore;

  return {
    id: `kbo_${game.gameId}_${teamCode}`,
    gameId: String(game.gameId),
    sport: 'kbo',
    leagueId: null,
    leagueLabel: calendarLeagueLabel('kbo', null),
    teamId: String(teamCode),
    teamAbbr: myTeam?.shortName || teamCode,
    teamName: myTeam?.name || teamCode,
    teamLogo: isHome ? game.homeTeamEmblemUrl : game.awayTeamEmblemUrl,
    date: game.gameDateTime,
    isHome,
    state,
    status: game.statusInfo || '',
    myScore: myScore != null && myScore !== '' ? String(myScore) : '',
    oppScore: oppScore != null && oppScore !== '' ? String(oppScore) : '',
    venue: game.stadium || game.stadiumName || game.gamePlaceName || '',
    opp: {
      id: String(oppCode),
      abbr: oppTeam?.shortName || oppCode,
      name: oppTeam?.name || oppCode,
      logo: isHome ? game.awayTeamEmblemUrl : game.homeTeamEmblemUrl,
      score: oppScore
    }
  };
}

async function fetchEspnTeamScheduleEvents(sport, teamId, leagueId) {
  const collected = [];

  async function pull(url) {
    const response = await axios.get(url, { timeout: 15000, headers: HTTP_HEADERS });
    const evs = response.data?.events;
    return Array.isArray(evs) ? evs : [];
  }

  try {
    if (sport === 'nba') {
      const seenIds = new Set();
      const merge = (evs) => {
        for (const ev of evs) {
          const id = ev?.id != null ? String(ev.id) : null;
          if (id && seenIds.has(id)) continue;
          if (id) seenIds.add(id);
          collected.push(ev);
        }
      };
      for (const st of [3, 2]) {
        const urls = [
          `https://site.api.espn.com/apis/site/v2/sports/basketball/nba/teams/${teamId}/schedule?seasontype=${st}`,
          `https://site.web.api.espn.com/apis/site/v2/sports/basketball/nba/teams/${teamId}/schedule?seasontype=${st}`
        ];
        for (const url of urls) {
          try {
            merge(await pull(url));
            break;
          } catch (_) { /* next url */ }
        }
      }
      return collected;
    }
    if (sport === 'mlb') {
      const urls = [
        `https://site.api.espn.com/apis/site/v2/sports/baseball/mlb/teams/${teamId}/schedule`,
        `https://site.web.api.espn.com/apis/site/v2/sports/baseball/mlb/teams/${teamId}/schedule`
      ];
      for (const url of urls) {
        try {
          const evs = await pull(url);
          if (evs.length) return evs;
        } catch (_) { /* next url */ }
      }
      return [];
    }
    if (sport === 'soccer' || sport === 'worldcup') {
      const lid = sport === 'worldcup' ? WC_LEAGUE_ID : leagueId;
      if (!lid) return [];
      const urls = [
        `https://site.api.espn.com/apis/site/v2/sports/soccer/${lid}/teams/${teamId}/schedule`,
        `https://site.web.api.espn.com/apis/site/v2/sports/soccer/${lid}/teams/${teamId}/schedule`
      ];
      for (const url of urls) {
        try {
          const evs = await pull(url);
          if (evs.length) return evs;
        } catch (_) { /* next url */ }
      }
    }
  } catch (err) {
    console.error('[calendar] ESPN schedule 실패', { sport, teamId, leagueId, message: err.message });
  }
  return [];
}

function calendarEventsForTeamInRange(events, teamId, startKey, endKey) {
  return (events || []).filter((ev) => {
    const dk = kstDateKeyFromIso(ev.date);
    if (!isDateKeyInRange(dk, startKey, endKey)) return false;
    return (ev.competitions?.[0]?.competitors || []).some(
      (c) => String(c.team?.id) === String(teamId)
    );
  });
}

/** NBA/MLB: 기간 스코어보드 (팀 schedule에 해당 주 일정이 없을 때) */
async function fetchEspnScoreboardEventsInRange(sport, startKey, endKey) {
  const segment = { nba: 'basketball/nba', mlb: 'baseball/mlb' }[sport];
  if (!segment || !startKey || !endKey) return [];
  // 오프시즌 기간은 ESPN이 400을 줌 — 경기 없음으로 처리
  return fetchScoreboardRange(segment, startKey, endKey).catch(() => []);
}

/** 축구: 팀 schedule API에는 지난 경기만 있을 때가 많아 기간 스코어보드로 보조 */
async function fetchSoccerScoreboardEventsInRange(leagueId, startKey, endKey) {
  if (!leagueId || !startKey || !endKey) return [];
  try {
    return await fetchScoreboardRange(`soccer/${leagueId}`, startKey, endKey);
  } catch (err) {
    console.warn('[calendar] scoreboard 실패', { leagueId, message: err.message });
    return [];
  }
}

async function fetchCalendarForFavorites(favorites, startKey, endKey) {
  if (!startKey || !endKey) {
    return { events: [], fetchedAt: new Date().toISOString() };
  }
  const favList = Array.isArray(favorites) ? favorites : [];
  const wcOnly = !favList.length && calendarRangeOverlapsWorldCup(startKey, endKey);
  if (!favList.length && !wcOnly) {
    return { events: [], fetchedAt: new Date().toISOString(), startKey, endKey };
  }

  const seen = new Set();
  const events = [];
  const uniqFavs = [];
  const favKeys = new Set();
  for (const f of favList) {
    if (!f?.teamId || !f?.sport) continue;
    const k = `${f.sport}_${f.teamId}_${f.leagueId || ''}`;
    if (favKeys.has(k)) continue;
    favKeys.add(k);
    uniqFavs.push(f);
  }

  const kboFavs = uniqFavs.filter((f) => f.sport === 'kbo');
  const wcFavs = uniqFavs.filter((f) => f.sport === 'worldcup');
  const espnFavs = uniqFavs.filter((f) => f.sport !== 'kbo' && f.sport !== 'worldcup');

  if (kboFavs.length) {
    let key = startKey;
    while (isDateKeyInRange(key, startKey, endKey)) {
      const dateStr = key.replace(/-/g, '');
      const games = await fetchKboGames(dateStr);
      for (const g of games) {
        const gameDay = kstDateKeyFromIso(g.gameDateTime);
        if (gameDay !== key) continue;
        for (const fav of kboFavs) {
          const code = String(fav.teamId);
          if (g.homeTeamCode !== code && g.awayTeamCode !== code) continue;
          const entry = mapKboGameToCalendarEntry(g, code);
          if (entry && !seen.has(entry.id)) {
            seen.add(entry.id);
            events.push(entry);
          }
        }
      }
      key = addDaysToDateKey(key, 1);
    }
  }

  // 월드컵: 기간이 WC 대회와 겹치면 스코어보드에서 일정 포함 (팀 schedule API는 거의 비어 있음)
  if (calendarRangeOverlapsWorldCup(startKey, endKey)) {
    const wcBounds = worldCupFetchBounds(startKey, endKey);
    if (wcBounds) {
      const { fetchStart, fetchEnd } = wcBounds;
      const wcEvents = await fetchSoccerScoreboardEventsInRange(WC_LEAGUE_ID, fetchStart, fetchEnd);
      for (const ev of wcEvents) {
        const dk = kstDateKeyFromIso(ev.date);
        if (!isDateKeyInRange(dk, startKey, endKey)) continue;
        const eKey = worldCupCalendarEntryId(ev.id);
        if (seen.has(eKey)) continue;

        const comps = ev.competitions?.[0]?.competitors || [];
        let entry = null;
        if (wcFavs.length) {
          const fav = wcFavs.find((f) => comps.some((c) => String(c.team?.id) === String(f.teamId)));
          if (!fav) continue;
          entry = mapEventToCalendarEntry(ev, fav.teamId, 'worldcup', WC_LEAGUE_ID);
          if (entry) entry.id = eKey;
        } else {
          entry = mapWcNeutralCalendarEntry(ev);
        }
        if (entry) {
          seen.add(eKey);
          events.push(entry);
        }
      }
    }
  }

  await Promise.all(espnFavs.map(async (fav) => {
    let evs = await fetchEspnTeamScheduleEvents(fav.sport, fav.teamId, fav.leagueId);
    evs = calendarEventsForTeamInRange(evs, fav.teamId, startKey, endKey);

    if (!evs.length) {
      if (fav.sport === 'soccer' && fav.leagueId) {
        const board = await fetchSoccerScoreboardEventsInRange(fav.leagueId, startKey, endKey);
        evs = calendarEventsForTeamInRange(board, fav.teamId, startKey, endKey);
      } else if (fav.sport === 'nba' || fav.sport === 'mlb') {
        const board = await fetchEspnScoreboardEventsInRange(fav.sport, startKey, endKey);
        evs = calendarEventsForTeamInRange(board, fav.teamId, startKey, endKey);
      }
    }

    for (const ev of evs) {
      const entry = mapEventToCalendarEntry(ev, fav.teamId, fav.sport, fav.leagueId);
      if (entry && !seen.has(entry.id)) {
        seen.add(entry.id);
        events.push(entry);
      }
    }
  }));

  events.sort((a, b) => new Date(a.date) - new Date(b.date));
  return { events, fetchedAt: new Date().toISOString(), startKey, endKey };
}

// ── UCL 토너먼트 단계 판별 및 대진표 fetch ──
// ── UCL 토너먼트 라운드 정의 ──
const UCL_ROUNDS = [
  { key: 'playoffs',  name: 'Knockout Round Playoffs', nameKo: '플레이오프',  start: '2026-01-30', end: '2026-02-27' },
  { key: 'r16',       name: 'Round of 16',             nameKo: '16강',        start: '2026-02-27', end: '2026-03-20' },
  { key: 'qf',        name: 'Quarterfinals',           nameKo: '8강',         start: '2026-03-20', end: '2026-04-17' },
  { key: 'sf',        name: 'Semifinals',              nameKo: '4강',         start: '2026-04-17', end: '2026-05-08' },
  { key: 'final',     name: 'Final',                   nameKo: '결승',        start: '2026-05-08', end: '2026-07-01' }
];

// UEL KO 일정은 UCL과 비슷한 시기 — 라운드 구간은 UCL과 동일하게 두고 이벤트 날짜로 필터
const UEL_ROUNDS = [
  { key: 'playoffs',  name: 'Knockout Round Playoffs', nameKo: '플레이오프',  start: '2026-01-30', end: '2026-02-27' },
  { key: 'r16',       name: 'Round of 16',             nameKo: '16강',        start: '2026-02-27', end: '2026-03-20' },
  { key: 'qf',        name: 'Quarterfinals',           nameKo: '8강',         start: '2026-03-20', end: '2026-04-17' },
  { key: 'sf',        name: 'Semifinals',              nameKo: '4강',         start: '2026-04-17', end: '2026-05-08' },
  { key: 'final',     name: 'Final',                   nameKo: '결승',        start: '2026-05-08', end: '2026-07-01' }
];

// 2026 FIFA World Cup (48팀) — 날짜 구간은 스코어보드 이벤트 분류용(대략적)
const WC_ROUNDS = [
  { key: 'groups', name: 'Group Stage', nameKo: '조별리그', start: '2026-06-11', end: '2026-06-28' },
  { key: 'r32',    name: 'Round of 32', nameKo: '32강',     start: '2026-06-28', end: '2026-07-04' },
  { key: 'r16',    name: 'Round of 16', nameKo: '16강',     start: '2026-07-04', end: '2026-07-09' },
  { key: 'qf',     name: 'Quarterfinals', nameKo: '8강',    start: '2026-07-09', end: '2026-07-13' },
  { key: 'sf',     name: 'Semifinals', nameKo: '4강',       start: '2026-07-13', end: '2026-07-18' },
  { key: 'final',  name: 'Final', nameKo: '결승',          start: '2026-07-18', end: '2026-07-22' }
];

function getCurrentUefaCupRoundKey(roundsDef) {
  const now = todayKST();
  for (const r of roundsDef) {
    if (now >= r.start && now < r.end) return r.key;
  }
  if (now >= roundsDef[roundsDef.length - 1].end) return roundsDef[roundsDef.length - 1].key;
  return null;
}

/** 스코어보드 이벤트가 있을 때 탭 진입 시 보여줄 라운드 (진행·오늘·예정·최근 순) */
function pickDefaultUefaCupViewRoundKey(roundMap, roundOrder, roundsDef, todayStr) {
  if (!roundOrder.length) return null;
  const cal = getCurrentUefaCupRoundKey(roundsDef);
  if (cal && roundOrder.includes(cal)) return cal;

  for (const key of roundOrder) {
    const mus = roundMap[key]?.matchups || [];
    for (const mu of mus) {
      for (const leg of [mu.leg1, mu.leg2]) {
        if (leg?.state === 'in') return key;
      }
    }
  }

  for (const key of roundOrder) {
    const mus = roundMap[key]?.matchups || [];
    let minD = null;
    let maxD = null;
    for (const mu of mus) {
      for (const leg of [mu.leg1, mu.leg2]) {
        if (!leg?.date) continue;
        const d = leg.date.slice(0, 10);
        if (!minD || d < minD) minD = d;
        if (!maxD || d > maxD) maxD = d;
      }
    }
    if (minD && maxD && todayStr >= minD && todayStr <= maxD) return key;
  }

  let bestKey = null;
  let bestTs = null;
  for (const key of roundOrder) {
    const mus = roundMap[key]?.matchups || [];
    for (const mu of mus) {
      for (const leg of [mu.leg1, mu.leg2]) {
        if (leg?.state === 'pre' && leg.date) {
          const ts = new Date(leg.date).getTime();
          if (!Number.isNaN(ts) && (bestTs == null || ts < bestTs)) {
            bestTs = ts;
            bestKey = key;
          }
        }
      }
    }
  }
  if (bestKey) return bestKey;

  for (let i = roundOrder.length - 1; i >= 0; i--) {
    const key = roundOrder[i];
    const mus = roundMap[key]?.matchups || [];
    const hasDone = mus.some((mu) =>
      [mu.leg1, mu.leg2].some((l) => l && (l.state === 'post' || l.state === 'in'))
    );
    if (hasDone) return key;
  }

  return roundOrder[0];
}

function dateToYYYYMMDD(isoStr) {
  return isoStr.slice(0, 10).replace(/-/g, '');
}

function parseUclMatchups(events) {
  const matchups = [];
  const seen = new Map();

  const sorted = [...events].sort((a, b) => new Date(a.date) - new Date(b.date));

  for (const ev of sorted) {
    const comp = ev.competitions?.[0];
    const competitors = comp?.competitors || [];
    if (competitors.length < 2) continue;

    const home = competitors.find(c => c.homeAway === 'home') || competitors[0];
    const away = competitors.find(c => c.homeAway === 'away') || competitors[1];

    const homeId = String(home.team?.id || home.team?.displayName || '?');
    const awayId = String(away.team?.id || away.team?.displayName || '?');
    const pairKey = [homeId, awayId].sort().join('_');

    const note = comp?.notes?.[0]?.headline || '';
    const noteLow = note.toLowerCase();
    const isLeg2 = noteLow.includes('2nd leg');
    const state = ev.status?.type?.state || 'pre';

    // 미확정 팀: API가 "QF W2" / "SF W1" 같은 placeholder 이름을 줌
    const isPlaceholder = (name) => /^(QF|SF|R16|PO)\s*W\d+/i.test(name);

    const makeTeam = (c) => ({
      id: String(c.team?.id || ''),
      abbr: c.team?.abbreviation || c.team?.shortDisplayName || '?',
      name: c.team?.shortDisplayName || c.team?.displayName || '?',
      logo: c.team?.logos?.[0]?.href || c.team?.logo || '',
      placeholder: isPlaceholder(c.team?.shortDisplayName || c.team?.displayName || '')
    });

    const venue = comp?.venue || {};
    const legData = {
      date: ev.date,
      state,
      homeScore: (state === 'in' || state === 'post') ? (home.score ?? '') : '',
      awayScore: (state === 'in' || state === 'post') ? (away.score ?? '') : '',
      status: ev.status?.type?.shortDetail || '',
      note,
      venue: venue.fullName || '',
      city: venue.address?.city || ''
    };

    if (!seen.has(pairKey)) {
      const mu = {
        leg1Home: null,
        leg1Away: null,
        leg1: null,
        leg2: null,
        winner: '',
        winnerIsLeg1Home: null,
        aggregate: ''
      };
      seen.set(pairKey, mu);
      matchups.push(mu);
    }

    const mu = seen.get(pairKey);
    if (isLeg2) {
      mu.leg2 = legData;
      // leg2 홈/원정 팀 저장 (leg1Home이 아직 없으면 leg2 기준으로 채움)
      if (!mu.leg1Home) {
        mu.leg1Home = makeTeam(away); // leg2 원정 = leg1 홈
        mu.leg1Away = makeTeam(home); // leg2 홈 = leg1 원정
      }
      // 합산 스코어 추출
      const aggMatch = note.match(/(\d+[-–]\d+)\s+on aggregate/);
      if (aggMatch) mu.aggregate = aggMatch[1].replace('–', '-');
      // 진출 팀 판별: leg2 홈팀 ID 기준
      // leg2 홈 = leg1 원정(leg1Away) → 진출이면 winnerIsLeg1Home=false
      // leg2 원정 = leg1 홈(leg1Home) → 진출이면 winnerIsLeg1Home=true
      if (note.includes('advance')) {
        const m = note.match(/^(.+?)\s+advance/);
        if (m) mu.winner = m[1].trim();
        // leg2 홈팀(home)이 진출했는가 vs 원정팀(away)이 진출했는가
        // aggregate note 진출팀과 leg2 home 팀 이름 비교
        const winnerName = (mu.winner || '').toLowerCase();
        const leg2HomeName = (home.team?.shortDisplayName || home.team?.displayName || '').toLowerCase();
        const leg2AwayName = (away.team?.shortDisplayName || away.team?.displayName || '').toLowerCase();
        // leg2 홈이 winner면 → leg1Away가 winner → winnerIsLeg1Home=false
        // leg2 away가 winner면 → leg1Home이 winner → winnerIsLeg1Home=true
        const leg2HomeIsWinner = winnerName && (
          leg2HomeName.includes(winnerName.slice(0, 6)) ||
          winnerName.includes(leg2HomeName.slice(0, 6))
        );
        mu.winnerIsLeg1Home = !leg2HomeIsWinner;
      } else if (note.includes('lead')) {
        // 아직 2차전 미종료: "X lead Y-Z on aggregate"
        // lead 팀이 leg2 홈인지 원정인지 판별
        const leadMatch = note.match(/^(.+?)\s+lead/);
        if (leadMatch) {
          const leadName = leadMatch[1].trim().toLowerCase();
          const leg2HomeName = (home.team?.shortDisplayName || home.team?.displayName || '').toLowerCase();
          const leg2HomeIsLeading = leg2HomeName.includes(leadName.slice(0, 6)) ||
            leadName.includes(leg2HomeName.slice(0, 6));
          mu.winnerIsLeg1Home = !leg2HomeIsLeading;
        }
      }
    } else {
      mu.leg1 = legData;
      // leg1 홈/원정 팀 저장 (아직 없을 때만)
      if (!mu.leg1Home) {
        mu.leg1Home = makeTeam(home);
        mu.leg1Away = makeTeam(away);
      }
    }
  }

  return matchups;
}

async function fetchUefaCupScoreboardTournament(leagueId, roundsDef, datesParam, logTag) {
  try {
    const [start, end] = datesParam.split('-');
    const allEvents = await fetchScoreboardRange(`soccer/${leagueId}`, start, end);
    if (!allEvents.length) return null;

    const roundMap = {};
    for (const r of roundsDef) {
      const evs = allEvents.filter((ev) => {
        const d = ev.date?.slice(0, 10);
        return d >= r.start && d < r.end;
      });
      if (evs.length) {
        roundMap[r.key] = {
          key: r.key,
          name: r.name,
          nameKo: r.nameKo,
          matchups: parseUclMatchups(evs)
        };
      }
    }

    const roundOrder = roundsDef.filter((r) => roundMap[r.key]).map((r) => r.key);
    const viewKey = pickDefaultUefaCupViewRoundKey(roundMap, roundOrder, roundsDef, todayKST());
    return {
      leagueId,
      rounds: roundMap,
      currentRoundKey: viewKey,
      roundOrder
    };
  } catch (err) {
    console.error(`[${logTag}:tournament] fetch 실패`, err.message);
    return null;
  }
}

/** 라운드 날짜표는 2026년 토너먼트 기준 → 현재 시즌 연도로 옮김 (7월부터는 다음 해 토너먼트) */
function fetchUefaCupThisSeason(leagueId, roundsDef, logTag) {
  const [y, mo] = todayKST().split('-').map(Number);
  const year = String(mo >= 7 ? y + 1 : y);
  const shift = (d) => d.replace('2026', year);
  const rounds = roundsDef.map((r) => ({ ...r, start: shift(r.start), end: shift(r.end) }));
  return fetchUefaCupScoreboardTournament(leagueId, rounds, `${year}0130-${year}0701`, logTag);
}

async function fetchUclTournament() {
  return fetchUefaCupThisSeason('uefa.champions', UCL_ROUNDS, 'ucl');
}

async function fetchUelTournament() {
  return fetchUefaCupThisSeason('uefa.europa', UEL_ROUNDS, 'uel');
}

async function fetchWorldCupTournament() {
  return fetchUefaCupScoreboardTournament('fifa.world', WC_ROUNDS, '20260601-20260725', 'wc');
}

/** 월드컵 전체 일정 (토너먼트 기간 스코어보드 일괄 조회) */
async function fetchWorldCupSchedule() {
  const datesParam = '20260601-20260725';
  const paths = [
    `https://site.api.espn.com/apis/site/v2/sports/soccer/${WC_LEAGUE_ID}/scoreboard?dates=${datesParam}`,
    `https://site.web.api.espn.com/apis/site/v2/sports/soccer/${WC_LEAGUE_ID}/scoreboard?dates=${datesParam}`
  ];
  for (const url of paths) {
    try {
      const response = await axios.get(url, { timeout: 20000, headers: HTTP_HEADERS });
      const events = Array.isArray(response.data?.events) ? response.data.events : [];
      const games = events
        .map(mapGameRow)
        .filter(Boolean)
        .sort((a, b) => new Date(a.date) - new Date(b.date));
      return { games, fetchedAt: new Date().toISOString() };
    } catch (err) {
      console.error('[wc:schedule] fetch 실패', { url, message: err.message });
    }
  }
  return { games: [], fetchedAt: new Date().toISOString(), error: 'fetch failed' };
}

async function fetchAllGames(sport = 'nba', leagueId = null) {
  if (sport === 'epl') { sport = 'soccer'; leagueId = leagueId || 'eng.1'; }
  if (sport === 'worldcup') { sport = 'soccer'; leagueId = WC_LEAGUE_ID; }
  const urls = (sport === 'soccer' && leagueId)
    ? getSoccerUrls(leagueId, 'scoreboard')
    : (SPORT_CONFIG[sport]?.scoreboardUrls || []);
  if (!urls.length) return { games: [], seasonPhase: null };
  for (const url of urls) {
    try {
      const response = await axios.get(url, { timeout: 15000, headers: HTTP_HEADERS });
      const data = response.data;
      const events = Array.isArray(data?.events) ? data.events : [];
      const filtered = (sport === 'soccer' && leagueId)
        ? events.filter((ev) => isTodayKST(ev.date))
        : events.filter((ev) => eventMatchesScoreboardSlate(ev, data, sport));
      const games = filtered.map(mapGameRow).filter(Boolean);
      const seasonPhase = extractScoreboardSeasonPhase(data, sport);
      return { games, seasonPhase };
    } catch (error) {
      console.error(`[allgames:${sport}:${leagueId}] 실패`, { url, message: error.message });
    }
  }
  return { games: [], seasonPhase: null };
}

// ── KBO (네이버 스포츠 API) ──
const KBO_TEAMS = [
  { code: 'NC',  name: 'NC 다이노스',   shortName: 'NC',  logo: 'https://sports-phinf.pstatic.net/team/kbo/default/NC.png' },
  { code: 'KT',  name: 'KT 위즈',       shortName: 'KT',  logo: 'https://sports-phinf.pstatic.net/team/kbo/default/KT.png' },
  { code: 'LG',  name: 'LG 트윈스',     shortName: 'LG',  logo: 'https://sports-phinf.pstatic.net/team/kbo/default/LG.png' },
  { code: 'LT',  name: '롯데 자이언츠', shortName: '롯데', logo: 'https://sports-phinf.pstatic.net/team/kbo/default/LT.png' },
  { code: 'SK',  name: 'SSG 랜더스',    shortName: 'SSG', logo: 'https://sports-phinf.pstatic.net/team/kbo/default/SK.png' },
  { code: 'OB',  name: '두산 베어스',   shortName: '두산', logo: 'https://sports-phinf.pstatic.net/team/kbo/default/OB.png' },
  { code: 'HH',  name: '한화 이글스',   shortName: '한화', logo: 'https://sports-phinf.pstatic.net/team/kbo/default/HH.png' },
  { code: 'SS',  name: '삼성 라이온즈', shortName: '삼성', logo: 'https://sports-phinf.pstatic.net/team/kbo/default/SS.png' },
  { code: 'HT',  name: 'KIA 타이거즈',  shortName: 'KIA', logo: 'https://sports-phinf.pstatic.net/team/kbo/default/HT.png' },
  { code: 'WO',  name: '키움 히어로즈', shortName: '키움', logo: 'https://sports-phinf.pstatic.net/team/kbo/default/WO.png' }
];

const KBO_HEADERS = {
  ...HTTP_HEADERS,
  'Referer': 'https://sports.naver.com',
  'Origin': 'https://sports.naver.com'
};

function kboTeamByCode(code) {
  return KBO_TEAMS.find(t => t.code === code) || null;
}

function kboDateStr(date) {
  // 'YYYYMMDD' 형식 반환
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit' })
    .format(date).replace(/-/g, '');
}

async function fetchKboGames(dateStr = null) {
  const d = dateStr || kboDateStr(new Date());
  const url = `https://api-gw.sports.naver.com/schedule/games?fields=basic&gameDate=${d}&categoryId=kbo`;
  try {
    const response = await axios.get(url, { timeout: 15000, headers: KBO_HEADERS });
    const raw = response.data?.result?.games;
    return Array.isArray(raw) ? raw : [];
  } catch (err) {
    console.error('[kbo] fetchKboGames 실패', err.message);
    return [];
  }
}

/** 일별 목록에는 없고, 단건 스케줄 API에만 오는 예정 선발 투수명 */
async function fetchKboGameScheduledStarters(gameId) {
  if (!gameId) return { home: '', away: '' };
  const url = `https://api-gw.sports.naver.com/schedule/games/${encodeURIComponent(String(gameId))}?categoryId=kbo`;
  try {
    const response = await axios.get(url, { timeout: 15000, headers: KBO_HEADERS });
    const g = response.data?.result?.game;
    if (!g) return { home: '', away: '' };
    return {
      home: String(g.homeStarterName || '').trim(),
      away: String(g.awayStarterName || '').trim()
    };
  } catch (err) {
    console.error('[kbo] fetchKboGameScheduledStarters 실패', err.message);
    return { home: '', away: '' };
  }
}

async function fetchKboTeamStatus(teamCode) {
  const games = await fetchKboGames();
  const game = games.find(g => g.homeTeamCode === teamCode || g.awayTeamCode === teamCode);
  if (!game) return { mode: 'none' };

  const isHome = game.homeTeamCode === teamCode;
  // reversedHomeAway=true → KBO 홈/원정이 UI상 반대로 표시됨 (실제 홈은 homeTeamCode)
  const myTeam   = kboTeamByCode(teamCode);
  const oppCode  = isHome ? game.awayTeamCode : game.homeTeamCode;
  const oppTeam  = kboTeamByCode(oppCode);
  const myScore  = isHome ? game.homeTeamScore : game.awayTeamScore;
  const oppScore = isHome ? game.awayTeamScore : game.homeTeamScore;
  const myLogo   = isHome ? game.homeTeamEmblemUrl : game.awayTeamEmblemUrl;
  const oppLogo  = isHome ? game.awayTeamEmblemUrl : game.homeTeamEmblemUrl;
  const myAbbr   = myTeam?.shortName  || teamCode;
  const oppAbbr  = oppTeam?.shortName || oppCode;

  // 네이버: BEFORE 외에 READY(출전 대기 등)가 오며, 미처리 시 mode none → "오늘 경기 없음"으로 잘못 표시됨
  const status = String(game.statusCode || '').trim().toUpperCase();
  const isCanceled = game.cancel || game.suspended || status === 'CANCEL';

  if (isCanceled) return { mode: 'none', myAbbr, oppAbbr, myLogo, oppLogo };

  const matchKey = game.gameId != null ? String(game.gameId) : '';

  if (status === 'BEFORE' || status === 'READY') {
    const starters = await fetchKboGameScheduledStarters(game.gameId);
    const myStarterName = isHome ? starters.home : starters.away;
    const oppStarterName = isHome ? starters.away : starters.home;
    let pitcher = null;
    if (myStarterName || oppStarterName) {
      pitcher = {
        mode: 'probable',
        my: myStarterName ? { name: myStarterName, record: '' } : null,
        opp: oppStarterName ? { name: oppStarterName, record: '' } : null,
        myAbbr,
        oppAbbr
      };
    }
    return {
      mode: 'pre',
      myAbbr, oppAbbr, myLogo, oppLogo,
      opponentName: oppTeam?.name || oppCode,
      isHome,
      startDateISO: game.gameDateTime,
      matchKey,
      pitcher
    };
  }
  // 네이버 KBO: 진행 중은 statusCode "STARTED" (이닝 등은 statusInfo)
  if (status === 'LIVE' || status === 'IN_PROGRESS' || status === 'STARTED') {
    return {
      mode: 'live',
      myAbbr, oppAbbr, myLogo, oppLogo,
      myScore: String(myScore), oppScore: String(oppScore),
      isHome,
      period: game.statusInfo || 'LIVE',
      scoreKey: `${myScore}-${oppScore}`,
      matchKey
    };
  }
  if (status === 'RESULT' || status === 'FINAL') {
    const myWon = myScore > oppScore;
    const isDraw = myScore === oppScore;
    return {
      mode: 'post',
      myAbbr, oppAbbr, myLogo, oppLogo,
      myScore: String(myScore), oppScore: String(oppScore),
      isHome,
      result: isDraw ? 'D' : (myWon ? 'W' : 'L'),
      scoreKey: `${myScore}-${oppScore}`,
      matchKey
    };
  }
  return { mode: 'none' };
}

async function fetchKboNextGame(teamCode) {
  // KST 달력 기준 오늘부터 30일 이내, 아직 끝나지 않은 다음 일정 (종료 경기는 같은 날 스킵)
  const now = new Date();
  for (let i = 0; i < 30; i++) {
    const d = new Date(now);
    d.setDate(d.getDate() + i);
    const dateStr = kboDateStr(d);
    const games = await fetchKboGames(dateStr);
    const game = games.find(g => (g.homeTeamCode === teamCode || g.awayTeamCode === teamCode) && !g.cancel && !g.suspended);
    if (!game) continue;
    const st = String(game.statusCode || '').trim().toUpperCase();
    if (st === 'RESULT' || st === 'FINAL') continue;

    const isHome = game.homeTeamCode === teamCode;
    const oppCode = isHome ? game.awayTeamCode : game.homeTeamCode;
    const oppTeam = kboTeamByCode(oppCode);
    return {
      date: game.gameDateTime,
      isHome,
      opponent: {
        name: oppTeam?.name || oppCode,
        abbreviation: oppTeam?.shortName || oppCode,
        logo: isHome ? game.awayTeamEmblemUrl : game.homeTeamEmblemUrl
      }
    };
  }
  return { seasonEnd: true };
}

async function fetchAllKboGames() {
  const games = await fetchKboGames();
  return games
    .filter(g => !g.cancel && !g.suspended)
    .map(g => {
      const homeTeam = kboTeamByCode(g.homeTeamCode);
      const awayTeam = kboTeamByCode(g.awayTeamCode);
      const status = g.statusCode;
      return {
        gameId: g.gameId,
        homeAbbr:  homeTeam?.shortName || g.homeTeamName,
        awayAbbr:  awayTeam?.shortName || g.awayTeamName,
        homeName:  homeTeam?.name || g.homeTeamName,
        awayName:  awayTeam?.name || g.awayTeamName,
        homeLogo:  g.homeTeamEmblemUrl,
        awayLogo:  g.awayTeamEmblemUrl,
        homeScore: g.homeTeamScore,
        awayScore: g.awayTeamScore,
        status,         // BEFORE / READY / STARTED / RESULT / FINAL …
        statusInfo: g.statusInfo,
        startTime: g.gameDateTime
      };
    });
}

// ── 경기별 선수 기록 (박스스코어) ──
// 반환 형태: { ok, away: { groups }, home: { groups } }
//   group = { title, labels: [..], rows: [{ name, pos, stats: [..], bench, badges }] }

const BOX_ESPN_COLUMNS = {
  nba: { _: ['MIN', 'PTS', 'REB', 'AST', 'FG', '3PT', 'STL', 'BLK', '+/-'] },
  mlb: {
    batting:  ['H-AB', 'R', 'RBI', 'HR', 'BB', 'K', 'AVG'],
    pitching: ['IP', 'H', 'R', 'ER', 'BB', 'K', 'ERA']
  }
};
const BOX_GROUP_TITLES = { batting: '타자', pitching: '투수' };

function espnSummaryUrls(sport, gameId, leagueId) {
  const path = sport === 'nba' ? 'basketball/nba'
    : sport === 'mlb' ? 'baseball/mlb'
      : `soccer/${leagueId || 'eng.1'}`;
  const q = `summary?event=${encodeURIComponent(String(gameId))}`;
  return [
    `https://site.api.espn.com/apis/site/v2/sports/${path}/${q}`,
    `https://site.web.api.espn.com/apis/site/v2/sports/${path}/${q}`
  ];
}

/** 팀 id → 'home' | 'away' (summary header 기준) */
function espnHomeAwayById(data) {
  const map = {};
  (data?.header?.competitions?.[0]?.competitors || []).forEach((c) => {
    const id = String(c.team?.id ?? c.id ?? '');
    if (id) map[id] = c.homeAway;
  });
  return map;
}

function parseEspnPlayerBox(data, sport) {
  const side = espnHomeAwayById(data);
  const out = { away: { groups: [] }, home: { groups: [] } };
  (data?.boxscore?.players || []).forEach((teamBlock) => {
    const ha = side[String(teamBlock.team?.id ?? '')];
    if (ha !== 'home' && ha !== 'away') return;
    (teamBlock.statistics || []).forEach((st) => {
      const wanted = BOX_ESPN_COLUMNS[sport]?.[st.type || '_'] || BOX_ESPN_COLUMNS[sport]?._;
      if (!wanted) return;
      const labels = st.labels || [];
      const idx = wanted.map((l) => labels.indexOf(l));
      const rows = (st.athletes || [])
        .filter((a) => !a.didNotPlay && Array.isArray(a.stats) && a.stats.length)
        .map((a) => ({
          name: a.athlete?.shortName || a.athlete?.displayName || '',
          pos: a.position?.abbreviation || a.athlete?.position?.abbreviation || '',
          stats: idx.map((i) => (i >= 0 ? String(a.stats[i] ?? '') : '')),
          bench: a.starter === false,
          badges: a.ejected ? '퇴장' : ''
        }));
      if (!rows.length) return;
      out[ha].groups.push({
        title: BOX_GROUP_TITLES[st.type] || '',
        labels: wanted.map((l) => (l === '3PT' ? '3P' : l)),
        rows
      });
    });
  });
  return out;
}

function parseEspnSoccerBox(data) {
  const out = { away: { groups: [] }, home: { groups: [] } };
  const side = espnHomeAwayById(data);
  const cols = ['G', 'A', 'SHOT', 'SOG', 'SV'];
  (data?.rosters || []).forEach((r) => {
    const ha = r.homeAway || side[String(r.team?.id ?? '')];
    if (ha !== 'home' && ha !== 'away') return;
    const rows = (r.roster || [])
      .filter((p) => p.starter || p.subbedIn)
      .map((p) => {
        const s = {};
        (p.stats || []).forEach((x) => { s[x.abbreviation] = Number(x.value) || 0; });
        const badges = [
          s.YC > 0 ? '🟨' : '',
          s.RC > 0 ? '🟥' : '',
          p.subbedIn ? '↑' : '',
          p.subbedOut ? '↓' : ''
        ].filter(Boolean).join('');
        return {
          name: p.athlete?.shortName || p.athlete?.displayName || '',
          pos: p.position?.abbreviation || '',
          stats: cols.map((c) => (s[c] ? String(s[c]) : '')),
          bench: !p.starter,
          badges
        };
      });
    if (rows.length) {
      out[ha].groups.push({ title: '', labels: ['골', '도움', '슈팅', '유효', '선방'], rows });
    }
  });
  return out;
}

/** 네이버 KBO 경기 기록 — 필드명이 바뀌어도 버티도록 후보 키를 순서대로 확인 */
function pickField(o, keys) {
  for (const k of keys) {
    if (o && o[k] !== undefined && o[k] !== null && o[k] !== '') return String(o[k]);
  }
  return '';
}

function parseKboRecord(record) {
  const rd = record?.recordData || record || {};
  const batters = rd.battersBoxscore || {};
  const pitchers = rd.pitchersBoxscore || {};
  const out = { away: { groups: [] }, home: { groups: [] } };
  ['away', 'home'].forEach((ha) => {
    const bat = Array.isArray(batters[ha]) ? batters[ha] : [];
    const pit = Array.isArray(pitchers[ha]) ? pitchers[ha] : [];
    if (bat.length) {
      out[ha].groups.push({
        title: '타자',
        labels: ['타수', '안타', '타점', '득점', '홈런', '볼넷', '삼진', '타율'],
        rows: bat.map((b) => ({
          name: pickField(b, ['name', 'playerName']),
          pos: pickField(b, ['pos', 'position']),
          stats: [
            pickField(b, ['ab']), pickField(b, ['hit', 'h']), pickField(b, ['rbi']),
            pickField(b, ['run', 'r']), pickField(b, ['hr']), pickField(b, ['bb']),
            pickField(b, ['kk', 'so', 'k']), pickField(b, ['hra', 'avg'])
          ],
          bench: false,
          badges: ''
        }))
      });
    }
    if (pit.length) {
      out[ha].groups.push({
        title: '투수',
        labels: ['이닝', '피안타', '실점', '자책', '볼넷', '삼진', 'ERA'],
        rows: pit.map((p) => ({
          name: pickField(p, ['name', 'playerName']),
          pos: pickField(p, ['wls', 'result']),
          stats: [
            pickField(p, ['inn', 'ip']), pickField(p, ['hit', 'h']), pickField(p, ['r', 'run']),
            pickField(p, ['er']), pickField(p, ['bb']), pickField(p, ['kk', 'so', 'k']),
            pickField(p, ['era'])
          ],
          bench: false,
          badges: ''
        }))
      });
    }
  });
  return out;
}

function boxHasRows(box) {
  return ['away', 'home'].some((ha) => box?.[ha]?.groups?.some((g) => g.rows.length));
}

async function fetchGameBoxscore(sport, gameId, leagueId = null) {
  if (!gameId) return { ok: false };
  if (sport === 'kbo') {
    const url = `https://api-gw.sports.naver.com/schedule/games/${encodeURIComponent(String(gameId))}/record`;
    try {
      const response = await axios.get(url, { timeout: 15000, headers: KBO_HEADERS });
      const box = parseKboRecord(response.data?.result);
      if (boxHasRows(box)) return { ok: true, ...box };
      console.warn('[box:kbo] 기록 형식을 알 수 없음', Object.keys(response.data?.result?.recordData || response.data?.result || {}));
      return { ok: false };
    } catch (err) {
      console.error('[box:kbo] 실패', err.message);
      return { ok: false };
    }
  }
  for (const url of espnSummaryUrls(sport, gameId, leagueId)) {
    try {
      const response = await axios.get(url, { timeout: 15000, headers: HTTP_HEADERS });
      const box = (sport === 'soccer' || sport === 'worldcup')
        ? parseEspnSoccerBox(response.data)
        : parseEspnPlayerBox(response.data, sport);
      return boxHasRows(box) ? { ok: true, ...box } : { ok: false, empty: true };
    } catch (err) {
      console.error(`[box:${sport}] 실패`, { url, message: err.message });
    }
  }
  return { ok: false };
}

app.whenReady().then(() => {
  createWindow();

  ipcMain.handle('game:fetchBoxscore', async (_, sport, gameId, leagueId = null) => {
    return fetchGameBoxscore(sport, gameId, leagueId);
  });

  ipcMain.on('window:minimize', (event) => {
    BrowserWindow.fromWebContents(event.sender)?.minimize();
  });

  // macOS 반투명 블러 배경 — 불투명도 100%·고스트 off 일 때만 (그 외엔 창 뒤가 비쳐야 함)
  ipcMain.on('window:set-glass', (event, on) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win || process.platform !== 'darwin') return;
    win.setVibrancy(on ? 'under-window' : null);
  });

  ipcMain.handle('standings:fetch', async (_, sport = 'nba', options = {}) => {
    try {
      return await fetchStandings(sport, options && typeof options === 'object' ? options : {});
    } catch (error) {
      return { error: error.message || 'Unknown error' };
    }
  });

  ipcMain.handle('nba:fetchPlayoffBracket', async () => {
    try {
      return await fetchNbaPlayoffBracket();
    } catch (error) {
      return { sections: [], error: error.message || 'Unknown error', fetchedAt: null };
    }
  });

  ipcMain.handle('scoreboard:fetchByTeam', async (_, teamId, sport = 'nba', leagueId = null) => {
    return fetchTeamGameStatus(teamId, sport, leagueId);
  });

  ipcMain.handle('schedule:fetchNextGame', async (_, teamId, sport = 'nba', leagueId = null) => {
    return fetchNextGame(teamId, sport, leagueId);
  });

  ipcMain.handle('scoreboard:fetchAll', async (_, sport = 'nba', leagueId = null) => {
    return fetchAllGames(sport, leagueId);
  });

  ipcMain.handle('standings:fetchSoccer', async (_, leagueId = 'eng.1') => {
    return fetchSoccerStandings(leagueId);
  });

  ipcMain.handle('standings:fetchEpl', async () => {
    return fetchSoccerStandings('eng.1');
  });

  ipcMain.handle('ucl:fetchTournament', async () => {
    return fetchUclTournament();
  });

  ipcMain.handle('uel:fetchTournament', async () => {
    return fetchUelTournament();
  });

  ipcMain.handle('wc:fetchTournament', async () => {
    return fetchWorldCupTournament();
  });

  ipcMain.handle('wc:fetchSchedule', async () => {
    return fetchWorldCupSchedule();
  });

  ipcMain.handle('calendar:fetchRange', async (_, favorites, startKey, endKey) => {
    try {
      return await fetchCalendarForFavorites(favorites, startKey, endKey);
    } catch (err) {
      console.error('[calendar:fetchRange] 실패', err.message);
      return { events: [], error: err.message, fetchedAt: new Date().toISOString() };
    }
  });

  ipcMain.handle('kbo:fetchTeamStatus', async (_, teamCode) => {
    return fetchKboTeamStatus(teamCode);
  });

  ipcMain.handle('kbo:fetchNextGame', async (_, teamCode) => {
    return fetchKboNextGame(teamCode);
  });

  ipcMain.handle('kbo:fetchAllGames', async () => {
    return fetchAllKboGames();
  });

  ipcMain.handle('kbo:getTeams', async () => {
    return KBO_TEAMS;
  });

  ipcMain.handle('ga4:track', async (_evt, payload) => {
    try {
      const clientId = payload?.clientId;
      const eventName = payload?.eventName;
      const params = payload?.params && typeof payload.params === 'object' ? payload.params : {};
      await sendGA4Event(clientId, eventName, params);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: e.message };
    }
  });

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
