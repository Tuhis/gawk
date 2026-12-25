import { useCallback, useRef, useState } from 'react';
import { useTransportStore } from '../../state/transportStore';
import { requiresPublishSecret } from '../../config';
import { acceptCurrentTerms, hasAcceptedCurrentTerms } from '../terms/acceptance';

// The two prompts a start may pass through: the one-time terms
// acknowledgment, and the publish secret.
export function usePublishPrompts() {
  const [secretPrompt, setSecretPrompt] = useState(false);
  const [secretDraft, setSecretDraft] = useState('');
  // Set when a secret-less connect to a non-default relay failed: the retry
  // path out of an otherwise opaque CONNECT 401.
  const [secretPromptNote, setSecretPromptNote] = useState<string | null>(null);
  // One-time terms acknowledgment, shown before the first broadcast's
  // transport connect (ahead of the secret prompt below).
  const [termsPrompt, setTermsPrompt] = useState(false);
  // Opens the secret prompt with a draft and an optional note.
  const askForSecret = useCallback((draft: string, note: string | null) => {
    setSecretDraft(draft);
    setSecretPromptNote(note);
    setSecretPrompt(true);
  }, []);
  return {
    secretPrompt,
    setSecretPrompt,
    secretDraft,
    setSecretDraft,
    secretPromptNote,
    setSecretPromptNote,
    termsPrompt,
    setTermsPrompt,
    askForSecret,
  };
}

export type PublishPrompts = ReturnType<typeof usePublishPrompts>;

// "Start a stream" through its gates: terms first, then the secret where one
// is called for, then the publish session's start.
export function useStartFlow({ handleStart, prompts }: {
  handleStart: (part: boolean) => Promise<void>;
  prompts: PublishPrompts;
}) {
  // R102: whether this start shares part of a screen, kept through the prompts
  // and for Try again.
  const partRef = useRef(false);
  const { secretDraft, setSecretPrompt, setSecretPromptNote, setTermsPrompt, askForSecret } = prompts;

  // Past the terms gate: ask for a publish secret first when one is called
  // for. The decision is per resolved server, not per deployment —
  // config.requirePublishSecret governs only the pinned default
  // (pre-filled with any stored value so returning broadcasters just
  // confirm); any other resolved server prompts exactly when its entry holds
  // no secret. Otherwise start straight away.
  const proceedStart = useCallback(() => {
    const { publishSecret, resolvedSource } = useTransportStore.getState();
    // A PoP a followed offer switched to (R74) runs gawk-relay's profile,
    // which has no publish secret.
    const needsPrompt =
      resolvedSource === 'pop'
        ? false
        : resolvedSource === 'default'
          ? requiresPublishSecret()
          : publishSecret === '';
    if (needsPrompt) {
      askForSecret(publishSecret, null);
      return;
    }
    void handleStart(partRef.current);
  }, [handleStart]);

  // "Start a stream" entry point. The terms acknowledgment gate comes
  // first — before connect, before the secret prompt — so nothing
  // touches the transport until the broadcaster has accepted (once per terms
  // version). Viewers are never gated; only broadcasting carries the gate.
  const begin = useCallback(() => {
    if (!hasAcceptedCurrentTerms()) {
      setTermsPrompt(true);
      return;
    }
    proceedStart();
  }, [proceedStart]);

  const beginStart = useCallback(() => {
    partRef.current = false;
    begin();
  }, [begin]);
  const beginPartStart = useCallback(() => {
    partRef.current = true;
    begin();
  }, [begin]);

  const acceptTermsAndContinue = useCallback(() => {
    acceptCurrentTerms();
    setTermsPrompt(false);
    proceedStart();
  }, [proceedStart]);

  const submitSecret = useCallback(() => {
    // Per-resolved-server storage: the setter writes to whatever entry
    // the store resolves to — the default's record, a saved entry, or
    // session-only memory for an unsaved link override.
    useTransportStore.getState().setPublishSecret(secretDraft.trim());
    setSecretPrompt(false);
    setSecretPromptNote(null);
    void handleStart(partRef.current);
  }, [secretDraft, handleStart]);

  return { beginStart, beginPartStart, retryStart: begin, acceptTermsAndContinue, submitSecret };
}
