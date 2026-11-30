import { useLatest } from 'ahooks';
import { useEffect } from 'react';
import { useStore } from 'jotai';
import { overlayOpenState } from '../state/ui.js';
import { isEditorShortcutEventBlocked } from '../utils/editorInputLock.js';

interface UseGlobalHotkeyOptions {
  notWhenInputFocused?: boolean;
}

export const useGlobalHotkey = (
  key: string,
  action: (event: KeyboardEvent) => void,
  options: UseGlobalHotkeyOptions = { notWhenInputFocused: false },
) => {
  const store = useStore();
  const latestAction = useLatest(action);
  const notWhenInputFocused = options.notWhenInputFocused ?? false;

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (
        e.code === key &&
        !isEditorShortcutEventBlocked(e, document, notWhenInputFocused) &&
        store.get(overlayOpenState) === undefined
      ) {
        latestAction.current?.(e);
      }
    };

    window.addEventListener('keydown', handleKeyDown);

    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [key, latestAction, notWhenInputFocused, store]);
};
