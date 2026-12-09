import { useEffect, useState } from 'react';
import { useAtomValue } from 'jotai';
import { overlayOpenState } from '../state/ui.js';
import { isEditorShortcutEventBlocked } from '../utils/editorInputLock.js';

/** A physical-key hold, independent of the character produced by the active layout. */
export function useDataBusConnectionPreview(enabled: boolean): boolean {
  const overlay = useAtomValue(overlayOpenState);
  const active = enabled && overlay === undefined;
  const [held, setHeld] = useState(false);
  useEffect(() => {
    if (!active) return;
    const clear = () => setHeld(false);
    const keyDown = (event: KeyboardEvent) => {
      if (
        event.code !== 'KeyB' ||
        event.repeat ||
        event.ctrlKey ||
        event.metaKey ||
        event.altKey ||
        isEditorShortcutEventBlocked(event, document)
      )
        return;
      setHeld(true);
    };
    const keyUp = (event: KeyboardEvent) => {
      if (event.code === 'KeyB') clear();
    };
    const focusIn = (event: FocusEvent) => {
      if (isEditorShortcutEventBlocked(event, document)) clear();
    };
    const visibilityChange = () => {
      if (document.hidden) clear();
    };
    window.addEventListener('keydown', keyDown);
    window.addEventListener('keyup', keyUp, true);
    window.addEventListener('blur', clear);
    window.addEventListener('focusin', focusIn);
    document.addEventListener('visibilitychange', visibilityChange);
    return () => {
      window.removeEventListener('keydown', keyDown);
      window.removeEventListener('keyup', keyUp, true);
      window.removeEventListener('blur', clear);
      window.removeEventListener('focusin', focusIn);
      document.removeEventListener('visibilitychange', visibilityChange);
      clear();
    };
  }, [active]);
  return active && held;
}
