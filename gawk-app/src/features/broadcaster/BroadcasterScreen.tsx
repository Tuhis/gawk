import { useId, useState } from 'react';
import { PortalHost, usePortalHost } from '../../ui/portalHost';
import styles from './broadcaster.module.css';
import { useCodecMatrices, useSupportMatrix } from '../stream/useSupportMatrix';
import { IconButton } from '../../ui/IconButton';
import { Toast } from '../../ui/Toast';
import { AreaIcon, FullscreenExitIcon, FullscreenIcon, GearIcon, MoreIcon, StatsIcon, StopIcon } from '../../ui/Icons';
import { BroadcasterStatsOverlay } from './BroadcasterStatsOverlay';
import { useBroadcastSettingsStore } from '../../state/broadcastSettingsStore';
import { useTransportStore } from '../../state/transportStore';
import { ServerIndicator } from '../servers/ServerIndicator';
import { ServerPickerPanel } from '../servers/ServerPickerPanel';
import { loadDesktopAppKnown } from '../../lib/desktopLink';
import { DesktopHandoffModal } from './DesktopHandoffModal';
import { PublishSecretModal, TermsPromptModal } from './PublishPrompts';
import { ObsWayIn } from '../obs/ObsWayIn';
import { obsWayInOffered } from '../obs/availability';
import { STATS_HOTKEY } from '../../lib/hotkeys';
import { useHotkey } from '../../lib/useHotkey';
import { ContextMenu, type MenuItem } from '../../ui/ContextMenu';
import { useEscape } from '../../lib/useEscape';
import { RoomView, type RoomHeaderContext } from '../room/RoomScreen';
import { useTouch } from '../../lib/touch';
import { useBroadcastRoomActions, useBroadcastRoomState } from './useBroadcastRoom';
import { useDesktopHandoff } from './useDesktopHandoff';
import { useCaptureGuidance } from './useCaptureGuidance';
import { usePublishPrompts, useStartFlow } from './useStartGates';
import { usePublishSession } from './usePublishSession';
import { useBroadcastPop, useLiveStageChrome, useStreamLink } from './useLiveStage';
import { BroadcasterTopbar, PendingRoomChip } from './BroadcasterTopbar';
import { RoomSheet, SettingsSheet } from './BroadcasterSheets';
import { AreaEditor } from '../area/AreaEditor';
import { AreaVideo } from '../area/AreaVideo';
import { CHANGE_AREA_LABEL } from '../area/areaCopy';
import { LiveHints, PrestartCard } from './PrestartCard';

// The production broadcaster: the preview is the hero, controls float over it
// and encoder feedback shows as quiet badges. A restart reclaims the previous
// broadcast ID and falls back to minting a new one.
// `linkNickname`: a `#/broadcast?nick=` link's name (linkNickname.ts).
// `linkDesktop`: a `#/broadcast?desktop=1` link asking for the desktop app
// (R67, docs/69 D9).
//
// The screen is a composition: the publish session, the page's room, the
// desktop handoff and the start gates are hooks beside this file, and the
// topbar, sheets and pre-start card are components. The hooks are called in
// the order their effects must run (the session's unmount stop after the
// telemetry flush, before the PoP release).
export function BroadcasterScreen({
  linkNickname = null,
  linkDesktop = false,
}: { linkNickname?: string | null; linkDesktop?: boolean } = {}) {
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [showStats, setShowStats] = useState(false);

  const room = useBroadcastRoomState(linkNickname);
  const { roomReturn, pendingRoom, setPendingRoom, roomPanelOpen, setRoomPanelOpen, roomTarget, roomLabel } = room;

  const handoff = useDesktopHandoff({ roomReturn, linkDesktop, pendingRoom, roomLabel });

  const capture = useCaptureGuidance();
  const touch = useTouch();

  const prompts = usePublishPrompts();
  const session = usePublishSession({
    leaveRoomWithBroadcast: room.leaveRoomWithBroadcast,
    askForSecret: prompts.askForSecret,
  });
  const { pipelineRef, videoRef, area, status, sourceStream, stats, encoderInfo, broadcastId, resumeTokenRef, resumeReady } = session;

  const resolutionSelection = useBroadcastSettingsStore((s) => s.resolutionSelection);
  // The upload notice's sentence, which describes its pill (docs/75 §6).
  const uplinkNoteId = useId();

  // Probe matrices for picker + codec-pin annotations — advisory only; the
  // overlay's Encode mode row shows the runtime truth. The per-codec set is
  // the expensive one and only probes once the settings panel is open.
  const supportMatrix = useSupportMatrix();
  const codecMatrices = useCodecMatrices(settingsOpen);

  const [showServerPicker, setShowServerPicker] = useState(false);
  // Subscribes the page to the server picker: the desktop handoff's link
  // and the OBS way in follow it.
  const resolvedServerUrl = useTransportStore((s) => s.serverUrl);
  // R33 (docs/83 U3): a gateway, the deployment's own relay, a desktop.
  const obsWayIn = obsWayInOffered(resolvedServerUrl);

  const { beginStart, beginPartStart, retryStart, acceptTermsAndContinue, submitSecret } = useStartFlow({ handleStart: session.handleStart, prompts });
  const { copied, handleCopy, shareable, shareStream } = useStreamLink({ broadcastId, touch });

  useBroadcastPop({ status, resolvedServerUrl, pipelineRef });

  useHotkey(STATS_HOTKEY, () => setShowStats((s) => !s));

  // The two ways into a room from the broadcast page: join a code or link,
  // or create one.
  const live = status === 'broadcasting' || status === 'reconnecting';
  const canMint = live && broadcastId !== null && resumeReady;
  const roomActions = useBroadcastRoomActions({ room, canMint, broadcastId, resumeTokenRef });
  const { toggleRoomPanel } = roomActions;
  const pendingRoomChip = pendingRoom && (
    <PendingRoomChip pendingRoom={pendingRoom} onCancel={() => setPendingRoom(null)} />
  );
  const running =
    status === 'connecting' ||
    status === 'area' ||
    status === 'broadcasting' ||
    status === 'reconnecting' ||
    status === 'stopping';
  const onStage = sourceStream != null;

  const liveWarning =
    status === 'reconnecting' || !!stats?.encoderPressure || !!stats?.uplinkWarning;
  const { stageRef, menuButtonRef, menu, setMenu, isFullscreen, toggleFullscreen, liveBarsVisible } = useLiveStageChrome({
    onStage,
    inRoom: !!roomTarget,
    panelsOpen: settingsOpen || roomPanelOpen || showServerPicker,
    liveWarning,
    touch,
  });
  // The live stage is the menu's portal host: it is what goes fullscreen.
  const [stageEl, attachStage] = usePortalHost(stageRef);

  // Esc closes the panel opened last, as on every screen (F9).
  useEscape(settingsOpen, () => setSettingsOpen(false));
  useEscape(roomPanelOpen, () => setRoomPanelOpen(false));
  useEscape(showStats, () => setShowStats(false));

  const settingsPanel = settingsOpen && (
    <SettingsSheet
      onClose={() => setSettingsOpen(false)}
      supportMatrix={supportMatrix}
      codecMatrices={codecMatrices}
      pipelineRef={pipelineRef}
      touch={touch}
      guidance={capture.guidance}
      resolvedServerUrl={resolvedServerUrl}
      running={running}
      onChangeServer={() => setShowServerPicker(true)}
    />
  );
  const roomPanel = roomPanelOpen && (
    <RoomSheet
      room={room}
      canMint={canMint}
      roomDraftParsed={roomActions.roomDraftParsed}
      roomDraftIsLink={roomActions.roomDraftIsLink}
      roomDraftGrant={roomActions.roomDraftGrant}
      joinRoomFromDraft={roomActions.joinRoomFromDraft}
      newRoom={roomActions.newRoom}
    />
  );
  const statsOverlay = showStats && (
    <BroadcasterStatsOverlay
      stats={stats}
      audioSupported={capture.audioSupported}
      encoderInfo={encoderInfo}
      bitrateBps={session.bitrateBps()}
      onClose={() => setShowStats(false)}
      onCopy={session.copyDiagnostics}
      copied={session.statsCopied}
    />
  );

  const topbar = (roomCtx: RoomHeaderContext | null) => (
    <BroadcasterTopbar
      room={roomCtx}
      liveBarsVisible={liveBarsVisible}
      live={live}
      status={status}
      broadcastId={broadcastId}
      shareable={shareable}
      copied={copied}
      shareStream={shareStream}
      handleCopy={handleCopy}
      resumeAttempt={session.resumeAttempt}
      stats={stats}
      resumeTokenHex={resumeReady ? resumeTokenRef.current : null}
      label={roomLabel.trim()}
      resolutionSelection={resolutionSelection}
      uplinkNoteId={uplinkNoteId}
      pendingRoom={pendingRoom}
      onCancelPendingRoom={() => setPendingRoom(null)}
      encoderInfo={encoderInfo}
      toggleRoomPanel={toggleRoomPanel}
    />
  );

  const areaEditor = area.editor && sourceStream && (
    <AreaEditor
      key={area.editor}
      stream={sourceStream}
      mode={area.editor}
      current={area.target}
      onConfirm={area.confirm}
      onCancel={area.cancel}
      onEnd={session.handleStop}
    />
  );
  const panelActions = (
    <>
      {area.active && (
        <IconButton label={CHANGE_AREA_LABEL} onClick={area.open}>
          <AreaIcon />
        </IconButton>
      )}
      <IconButton label={showStats ? 'Hide stats' : 'Show stats'} onClick={() => setShowStats((s) => !s)}>
        <StatsIcon />
      </IconButton>
      <IconButton label="Settings" onClick={() => setSettingsOpen((o) => !o)}>
        <GearIcon />
      </IconButton>
    </>
  );
  const stopButton = (
    <IconButton label="Stop streaming" tone="danger" onClick={session.handleStop} disabled={status === 'connecting'}>
      <StopIcon />
    </IconButton>
  );

  // The room's stage under the broadcaster's topbar.
  // The preview <video> stays mounted (hidden) so its srcObject survives the
  // hop back; the own tile paints the same stream. No own-tile glass bar —
  // Stop / Settings / Stats are in the room's footer, Detach is in the
  // panel — and the footer also carries the layout modes (grid, fit, focus)
  // and What to show, whose None reads Preview only (R86).
  if (roomTarget) {
    const own =
      broadcastId && resumeTokenRef.current && !room.ownDetached
        ? {
            broadcastId,
            resumeTokenHex: resumeTokenRef.current,
            attachEpoch: session.attachEpoch,
            preview: sourceStream,
            ...(area.active ? { previewArea: area.target } : {}),
            controls: null,
            onDetach: () => room.setOwnDetached(true),
          }
        : null;
    return (
      <div className={styles.root}>
        <video ref={videoRef} className={styles.preview} muted playsInline hidden />
        <RoomView
          target={roomTarget}
          grant={room.roomGrant}
          own={own}
          // The one name field: the hop's answer if there was one, else what
          // was typed in the panel (also the tile label), else the room view
          // asks / remembers as usual. A link's name, untouched, is asked.
          presetNickname={
            room.roomNickname !== undefined
              ? room.roomNickname
              : room.linkNick !== null && roomLabel.trim() === room.linkNick
                ? undefined
                : roomLabel.trim() || undefined
          }
          linkNickname={room.linkNick}
          header={topbar}
          footerActions={panelActions}
          footerExit={stopButton}
          onLeave={() => room.setRoomTarget(null)}
        />
        {statsOverlay}
        {settingsPanel}
        {showServerPicker && <ServerPickerPanel onClose={() => setShowServerPicker(false)} />}
        {areaEditor}
      </div>
    );
  }

  // R102 (docs/105 §5.1): the screen is picked, its area isn't, and nothing
  // has been sent: the editor is the whole page.
  if (status === 'area') return <div className={styles.root}>{areaEditor}</div>;

  // ── Live stage ──
  if (onStage) {
    // Mobile review F7: on a touch screen ⋮ is a bottom sheet without what
    // the bar under it already has.
    const menuSheet = touch;
    const allMenuItems: (MenuItem & { inBar?: boolean })[] = [
      { label: showStats ? 'Hide stats' : 'Stats', inBar: true, onSelect: () => setShowStats((v) => !v) },
      { label: isFullscreen ? 'Exit fullscreen' : 'Fullscreen', inBar: true, onSelect: () => toggleFullscreen() },
      { label: 'Settings…', inBar: true, onSelect: () => setSettingsOpen(true) },
      ...(broadcastId ? [{ label: 'Copy link', onSelect: handleCopy }] : []),
      {
        label: 'Terms of use',
        onSelect: () => window.open(`${window.location.origin}${window.location.pathname}#/terms`, '_blank', 'noopener'),
      },
      { label: 'Stop streaming', inBar: true, onSelect: session.handleStop },
    ];
    const menuItems: MenuItem[] = menuSheet ? allMenuItems.filter((it) => !it.inBar) : allMenuItems;
    return (
      <PortalHost value={stageEl}>
      <div className={styles.root} ref={attachStage}>
        {area.active && sourceStream ? (
          <AreaVideo stream={sourceStream} target={area.target} testId="broadcast-preview" />
        ) : (
          <video ref={videoRef} className={styles.preview} muted playsInline />
        )}

        {topbar(null)}
        {/* The shared order on every stage view: stats · settings · ⋮ ·
            fullscreen · exit. */}
        <div
          className={[styles.actionbar, liveBarsVisible ? '' : styles.chromeHidden].join(' ')}
          data-testid="broadcaster-actions"
        >
          {panelActions}
          <IconButton
            ref={menuButtonRef}
            label="More options"
            aria-haspopup="menu"
            aria-expanded={menu != null}
            onClick={(e) => {
              if (menu) {
                setMenu(null);
                return;
              }
              const r = e.currentTarget.getBoundingClientRect();
              setMenu({ x: r.right, y: r.top - 6 });
            }}
          >
            <MoreIcon />
          </IconButton>
          <IconButton label={isFullscreen ? 'Exit fullscreen' : 'Fullscreen'} onClick={() => toggleFullscreen()}>
            {isFullscreen ? <FullscreenExitIcon /> : <FullscreenIcon />}
          </IconButton>
          {stopButton}
        </div>
        {menu && (
          <ContextMenu
            items={menuItems}
            x={menu.x}
            y={menu.y}
            anchor="bottom-right"
            anchorRef={menuButtonRef}
            sheet={menuSheet}
            onClose={() => setMenu(null)}
          />
        )}

        <LiveHints sourceStream={sourceStream} stats={stats} capture={capture} />

        {statsOverlay}

        {copied && <Toast>Join link copied</Toast>}
        {settingsPanel}
        {roomPanel}
        {showServerPicker && <ServerPickerPanel onClose={() => setShowServerPicker(false)} />}
        <ServerIndicator />
        {areaEditor}
      </div>
      </PortalHost>
    );
  }

  // ── Pre-start ──
  return (
    <div className={styles.root}>
      <div className={styles.bg} aria-hidden="true" />
      <div className={styles.prestart}>
        <PrestartCard
          status={status}
          errorWhileLive={session.errorWhileLive}
          error={session.error}
          beginStart={beginStart}
          beginPartStart={beginPartStart}
          retryStart={retryStart}
          capture={capture}
          touch={touch}
          handoffOffered={handoff.handoffOffered}
          handoffHref={handoff.handoffHref}
          onHandoff={() => handoff.setHandoffModal('opening')}
          reclaimFailedNote={session.reclaimFailedNote}
          backgroundStopNote={session.backgroundStopNote}
          pendingRoomChip={pendingRoomChip}
          toggleSettings={() => setSettingsOpen((o) => !o)}
          toggleRoomPanel={toggleRoomPanel}
        />
        {/* R33 (docs/83 §5.3 D): the way in to the OBS page, under the card
            and outside its glass, so the card stays as it is (U1). */}
        {obsWayIn && !running && <ObsWayIn serverUrl={resolvedServerUrl} />}
      </div>
      {settingsPanel}
      {roomPanel}

      {handoff.handoffModal && (
        <DesktopHandoffModal
          kind={handoff.handoffModal}
          href={handoff.handoffHref}
          auto={handoff.handoffAuto}
          appKnown={loadDesktopAppKnown()}
          onAutoChange={handoff.setAutoHandoff}
          onClose={() => handoff.setHandoffModal(null)}
        />
      )}

      {prompts.termsPrompt && (
        <TermsPromptModal onCancel={() => prompts.setTermsPrompt(false)} onAccept={acceptTermsAndContinue} />
      )}

      {showServerPicker && <ServerPickerPanel onClose={() => setShowServerPicker(false)} />}
      {/* Rendered before capture is granted or a secret entered, so the
          crafted-link warning shows before either. */}
      <ServerIndicator />

      {prompts.secretPrompt && (
        <PublishSecretModal
          note={prompts.secretPromptNote}
          draft={prompts.secretDraft}
          onDraftChange={prompts.setSecretDraft}
          onSubmit={submitSecret}
          onCancel={() => prompts.setSecretPrompt(false)}
        />
      )}
    </div>
  );
}
