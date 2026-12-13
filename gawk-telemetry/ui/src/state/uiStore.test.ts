import { beforeEach, describe, expect, it } from 'vitest';

import { hasEscalated, opensByDefault, useUiStore } from './uiStore.ts';

// The card state model, which is the thing the old vanilla page got wrong: it
// rebuilt the DOM every 2 s and recomputed `open` from severity alone, so a
// card snapped shut under whoever was reading it.
//
// The fix is NOT "remember whether it is open". A card opens by itself when
// something is wrong — that is the page's premise — and remembering raw
// open-state would pin it open long after the fault cleared. What is remembered
// is the operator's DISAGREEMENT with the default.
describe('card open state', () => {
  beforeEach(() => {
    useUiStore.setState({ cardOverrides: {}, openTimelines: {}, foundKey: null });
  });

  it('follows severity when the operator has not intervened', () => {
    const { isCardOpen } = useUiStore.getState();
    expect(isCardOpen('b1', true)).toBe(true);
    expect(isCardOpen('b1', false)).toBe(false);
  });

  it('remembers a disagreement and keeps it across refreshes', () => {
    const s = useUiStore.getState();
    s.setCardOpen('b1', true, false); // expanded a healthy card
    expect(useUiStore.getState().isCardOpen('b1', false)).toBe(true);
    expect(useUiStore.getState().isCardOpen('b1', false)).toBe(true);
  });

  it('collapses a warning card and keeps it collapsed', () => {
    useUiStore.getState().setCardOpen('b1', false, true);
    expect(useUiStore.getState().isCardOpen('b1', true)).toBe(false);
  });

  // Once the default agrees with the choice, the override dissolves, so a
  // recovered broadcast follows severity again instead of being muted forever.
  it('dissolves the override when the default catches up', () => {
    const s = useUiStore.getState();
    s.setCardOpen('b1', false, true); // collapsed a bad card
    expect(useUiStore.getState().cardOverrides.b1).toBe(false);
    // It recovers: the default is now also collapsed.
    s.setCardOpen('b1', false, false);
    expect(useUiStore.getState().cardOverrides.b1).toBeUndefined();
    // ...and a new fault gets to open it again.
    expect(useUiStore.getState().isCardOpen('b1', true)).toBe(true);
  });

  it('prunes overrides for broadcasts that have left the page', () => {
    const s = useUiStore.getState();
    s.setCardOpen('gone', true, false);
    s.setCardOpen('here', true, false);
    useUiStore.getState().prune(new Set(['here']));
    expect(useUiStore.getState().cardOverrides).toEqual({ here: true });
  });

  it('opens by default only when something is wrong', () => {
    expect(opensByDefault('bad')).toBe(true);
    expect(opensByDefault('warn')).toBe(true);
    expect(opensByDefault('ok')).toBe(false);
    // `unknown` deliberately does NOT auto-open: it is the state of a fleet
    // that has not reported yet, and auto-opening every row on a cold start
    // would bury the one that matters.
    expect(opensByDefault('unknown')).toBe(false);
  });
});

// UD19's whole alerting model: a starred broadcast remembers the severity it
// was first seen at, so an escalation stays visible until the operator
// unstars it — even after the fault clears.
describe('watch list', () => {
  beforeEach(() => {
    useUiStore.setState({ watched: {}, watchSeverity: {} });
  });

  it('records a baseline only for watched broadcasts, and keeps the first one', () => {
    const s = useUiStore.getState();
    s.observeSeverity('b1', 'warn');
    expect(useUiStore.getState().watchSeverity).toEqual({});

    s.toggleWatch('b1');
    s.observeSeverity('b1', 'ok');
    s.observeSeverity('b1', 'bad');
    expect(useUiStore.getState().watchSeverity.b1).toBe('ok');
    expect(hasEscalated(useUiStore.getState().watchSeverity.b1, 'bad')).toBe(true);
  });

  it('forgets the baseline when unstarred, so restarring starts afresh', () => {
    const s = useUiStore.getState();
    s.toggleWatch('b1');
    s.observeSeverity('b1', 'ok');
    s.toggleWatch('b1');
    expect(useUiStore.getState().watched).toEqual({});
    expect(useUiStore.getState().watchSeverity).toEqual({});
    s.toggleWatch('b1');
    s.observeSeverity('b1', 'bad');
    expect(useUiStore.getState().watchSeverity.b1).toBe('bad');
  });

  it('counts only a worsening as an escalation, and nothing before a baseline', () => {
    expect(hasEscalated(undefined, 'bad')).toBe(false);
    expect(hasEscalated('warn', 'bad')).toBe(true);
    expect(hasEscalated('ok', 'unknown')).toBe(true);
    expect(hasEscalated('bad', 'ok')).toBe(false);
    expect(hasEscalated('warn', 'warn')).toBe(false);
  });
});

describe('timelines and palette', () => {
  it('toggles a session’s timeline panel independently of others', () => {
    useUiStore.setState({ openTimelines: {} });
    const s = useUiStore.getState();
    s.toggleTimeline('s1');
    s.toggleTimeline('s2');
    s.toggleTimeline('s1');
    expect(useUiStore.getState().openTimelines).toEqual({ s1: false, s2: true });
  });

  it('keeps the same state when nothing was pruned', () => {
    useUiStore.setState({ cardOverrides: { a: true } });
    const before = useUiStore.getState();
    before.prune(new Set(['a', 'b']));
    expect(useUiStore.getState()).toBe(before);
  });
});
