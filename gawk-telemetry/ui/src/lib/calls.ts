import type { HistoryRow, Severity } from '../api/types.ts';
import { EMPTY, fps, ms, shortId } from './format.ts';
import { rank } from './severity.ts';

// R93 (docs/97 D12, D14): a call's room page groups its sessions by the
// person who opened them rather than by broadcast. A person is one chain (one
// page load); a session without a chain ID is its own person. Participants
// are numbered in the order they joined — never named: no nickname, code or
// participant ID reaches the service. Pure, so it is testable without a
// backend; the view only renders what these return.

/** What one session was, inside a call. */
export type CallSessionKind = 'call' | 'camera' | 'face' | 'screen' | 'other';

export function callSessionKind(r: HistoryRow): CallSessionKind {
  if (r.media === 'call') return 'call';
  if (r.media === 'camera') return r.role === 'broadcaster' ? 'camera' : 'face';
  if (r.role === 'viewer') return 'screen';
  return 'other';
}

/**
 * The small tag a session row carries beside its role: `call`, `camera`, or
 * `face` for a camera's viewer. None for a stream session.
 */
export function mediaTag(role: string, media: string | undefined): string | undefined {
  if (media === 'call') return 'call';
  if (media === 'camera') return role === 'viewer' ? 'face' : 'camera';
  return undefined;
}

/** Whether a room's page is a call's: any session is a call session, a camera or a face. */
export function isCallRoom(rows: HistoryRow[]): boolean {
  return rows.some((r) => r.media === 'call' || r.media === 'camera');
}

export interface Participant {
  /** 1-based, in join order. */
  n: number;
  /** The chain ID, or the lone session's ID for an unchained session. */
  key: string;
  /** Sessions in the order they started. */
  rows: HistoryRow[];
  severity: Severity;
  firstStartMs: number;
  /** Latest end; absent while any session is live or no session states an end. */
  lastEndMs?: number;
  live: boolean;
}

function endOf(r: HistoryRow): number | undefined {
  if (r.endedAtMs) return r.endedAtMs;
  if (r.startedAtMs && r.durationMs !== undefined) return r.startedAtMs + r.durationMs;
  return undefined;
}

export function worstSeverity(rows: Array<{ severity: Severity }>): Severity {
  return rows.reduce<Severity>((acc, r) => (rank(r.severity) > rank(acc) ? r.severity : acc), rows.length ? 'ok' : 'unknown');
}

/** Group one call's rows by participant, numbered in join order. */
export function groupByParticipant(rows: HistoryRow[]): Participant[] {
  const byKey = new Map<string, HistoryRow[]>();
  for (const r of rows) {
    const key = r.chainId || `session:${r.sessionId}`;
    const list = byKey.get(key);
    if (list) list.push(r);
    else byKey.set(key, [r]);
  }
  const out: Participant[] = [];
  for (const [key, list] of byKey) {
    const sorted = [...list].sort((a, b) => (a.startedAtMs ?? 0) - (b.startedAtMs ?? 0));
    const starts = sorted.map((r) => r.startedAtMs ?? 0).filter((v) => v > 0);
    const live = sorted.some((r) => r.live);
    const ends = sorted.map(endOf).filter((v): v is number => v !== undefined);
    out.push({
      n: 0,
      key: key.startsWith('session:') ? key.slice('session:'.length) : key,
      rows: sorted,
      severity: worstSeverity(sorted),
      firstStartMs: starts.length ? Math.min(...starts) : 0,
      lastEndMs: live || ends.length === 0 ? undefined : Math.max(...ends),
      live,
    });
  }
  // Join order; a tie (or a missing start) falls back to the key so the
  // numbering is stable across reloads.
  out.sort((a, b) => (a.firstStartMs || Infinity) - (b.firstStartMs || Infinity) || a.key.localeCompare(b.key));
  out.forEach((p, i) => (p.n = i + 1));
  return out;
}

/** The call's own span across every session: first start to last end. */
export function callSpan(rows: HistoryRow[]): { fromMs: number; toMs?: number; live: boolean } {
  const starts = rows.map((r) => r.startedAtMs ?? 0).filter((v) => v > 0);
  const ends = rows.map(endOf).filter((v): v is number => v !== undefined);
  const live = rows.some((r) => r.live);
  return {
    fromMs: starts.length ? Math.min(...starts) : 0,
    toMs: ends.length ? Math.max(...ends) : undefined,
    live,
  };
}

export function median(values: number[]): number | undefined {
  if (values.length === 0) return undefined;
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

function metric(rows: HistoryRow[], key: string): number[] {
  return rows.map((r) => r.metrics?.[key]).filter((v): v is number => v !== undefined && Number.isFinite(v));
}

function sum(values: number[]): number {
  return values.reduce((a, b) => a + b, 0);
}

function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

/** One of a participant card's four cells. `tone` marks a value worth a look. */
export interface SummaryCell {
  value: string;
  sub: string;
  /** Nothing of this kind reported: the cell is drawn quiet. */
  none?: boolean;
  tone?: 'warn';
}

const VOICE_STATE: Record<string, string> = {
  off: 'voice off',
  listening: 'listening only',
  mic: 'mic on',
};

/** Voice heard, from the participant's call session(s). */
export function voiceCell(rows: HistoryRow[]): SummaryCell {
  const calls = rows.filter((r) => callSessionKind(r) === 'call');
  if (calls.length === 0) return { value: EMPTY, sub: EMPTY, none: true };
  const latest = calls[calls.length - 1];
  const state = latest.labels?.voice;
  const stateText = state ? (VOICE_STATE[state] ?? state) : '';
  const pcts = metric(calls, 'voiceConcealedPct');
  if (pcts.length === 0) {
    // A call session that heard nothing: voice off, or nobody spoke.
    return { value: state === 'off' ? 'off' : 'no voice', sub: stateText || EMPTY, none: true };
  }
  const worst = Math.max(...pcts);
  const delay = median(metric(calls, 'voiceDelayMs'));
  // Voice stalls arrive as a total in milliseconds (metrics.voiceStallMs);
  // the row's `stalls` counts video freezes and is always 0 for a call session.
  const stallMs = sum(metric(calls, 'voiceStallMs'));
  const stalled =
    stallMs <= 0 ? 'no stalls' : stallMs < 1000 ? `${Math.round(stallMs)} ms stalled` : `${(stallMs / 1000).toFixed(1)} s stalled`;
  const sub = [delay !== undefined ? `delay p50 ${ms(delay)}` : '', stalled, stateText]
    .filter(Boolean)
    .join(' · ');
  // docs/97 §5.5: voice-concealment warns over 2 %.
  return { value: `${worst.toFixed(1)} % concealed`, sub, tone: worst > 2 ? 'warn' : undefined };
}

function resolution(v: string | undefined): string {
  return v ? v.replace('x', '×') : '';
}

/** Camera sent, from the participant's camera publisher session(s). */
export function cameraCell(rows: HistoryRow[]): SummaryCell {
  const cams = rows.filter((r) => callSessionKind(r) === 'camera');
  if (cams.length === 0) return { value: 'off', sub: EMPTY, none: true };
  const latest = cams[cams.length - 1];
  const codec = latest.labels?.codec ?? EMPTY;
  const sent = latest.metrics?.sentFps;
  const swaps = sum(metric(cams, 'swaps'));
  const swapText = cams
    .map((r) => r.labels?.codecSwaps)
    .filter(Boolean)
    .join(', ');
  const encode = latest.metrics?.encodeLatencyMs;
  const sub = [
    encode !== undefined ? `encode p50 ${ms(encode)}` : '',
    resolution(latest.labels?.resolution),
    swaps > 0 ? `swapped ${swapText ? swapText.replaceAll('->', ' → ') : plural(swaps, 'time')}` : 'no codec swap',
  ]
    .filter(Boolean)
    .join(' · ');
  return {
    value: `${codec} · ${sent !== undefined ? `${fps(sent)} fps` : EMPTY}`,
    sub,
    tone: swaps > 0 ? 'warn' : undefined,
  };
}

/** Faces watched: the participant's face sessions. */
export function facesCell(rows: HistoryRow[]): SummaryCell {
  const faces = rows.filter((r) => callSessionKind(r) === 'face');
  if (faces.length === 0) return { value: 'none', sub: EMPTY, none: true };
  const rates = metric(faces, 'decodedFps');
  const mid = median(rates);
  const worst = rates.length ? Math.min(...rates) : undefined;
  const reconnects = sum(faces.map((r) => r.reconnects));
  return {
    value: `${faces.length} · ${mid !== undefined ? `${fps(mid)} fps` : EMPTY}`,
    sub: [worst !== undefined ? `worst ${fps(worst)} fps` : '', plural(reconnects, 'reconnect')].filter(Boolean).join(' · '),
    // docs/97 §5.5: face-low-fps fires under 15.
    tone: worst !== undefined && worst < 15 ? 'warn' : undefined,
  };
}

/** Screens watched: the participant's stream viewer sessions. */
export function screensCell(rows: HistoryRow[]): SummaryCell {
  const screens = rows.filter((r) => callSessionKind(r) === 'screen');
  if (screens.length === 0) return { value: 'none', sub: EMPTY, none: true };
  const rendered = metric(screens, 'renderedFps');
  const rate = median(rendered.length ? rendered : metric(screens, 'receivedFps'));
  const glass = median(metric(screens, 'capToRenderMs'));
  const stalls = sum(screens.map((r) => r.stalls));
  return {
    value: `${screens.length} · ${rate !== undefined ? `${fps(rate)} fps` : EMPTY}`,
    sub: [glass !== undefined ? `glass p50 ${ms(glass)}` : '', plural(stalls, 'stall')].filter(Boolean).join(' · '),
  };
}

/** The participant's worst finding verdict, when any session has one. */
export function topVerdict(
  rows: HistoryRow[],
): { severity: Severity; verdict: string; rule?: string } | undefined {
  let best: HistoryRow | undefined;
  for (const r of rows) {
    if (!r.findings || !r.verdict) continue;
    if (!best || rank(r.severity) > rank(best.severity)) best = r;
  }
  return best?.verdict ? { severity: best.severity, verdict: best.verdict, rule: best.topFinding } : undefined;
}

/** A session link's label: its kind and the first four hex of its ID ("call 8c1e…"). */
export function sessionLabel(r: HistoryRow): string {
  const kind = callSessionKind(r);
  return `${kind === 'other' ? r.role : kind} ${shortId(r.sessionId, 4)}…`;
}

/** The identity line's client: the call session's, else the first session's. */
export function participantClient(p: Participant): string {
  const r = p.rows.find((x) => callSessionKind(x) === 'call') ?? p.rows[0];
  return [r?.browser, r?.os].filter(Boolean).join(' · ');
}
