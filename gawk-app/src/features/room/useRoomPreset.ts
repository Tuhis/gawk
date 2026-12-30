import { useCallback, useMemo, useState } from 'react';
import { presetConfig, type PresetId } from '../viewer/playbackPresets';
import { loadRoomPreset, saveRoomPreset } from './roomPrefs';

// Presets per tile: the focused / grid tiles on the user's choice, the
// small tiles as cheap as they can be without a re-dial. Delivery and parity
// are negotiated at subscribe time, so a tile changing size keeps them; only
// what changes live (pacing, interpolation) takes the cheapest setting.
export function useRoomPreset() {
  const [preset, setPresetState] = useState<PresetId>(loadRoomPreset);
  const setPreset = useCallback((id: PresetId) => {
    setPresetState(id);
    saveRoomPreset(id);
  }, []);
  const mainConfig = useMemo(() => presetConfig(preset), [preset]);
  const smallConfig = useMemo(() => {
    const cheapest = presetConfig('lowest');
    return { ...mainConfig, playout: cheapest.playout, interpolation: false };
  }, [mainConfig]);
  return { preset, setPreset, mainConfig, smallConfig };
}
