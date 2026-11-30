/** Host locks and modal admission are independent of where keyboard focus happens to be. */
export function isEditorInputLocked(owner: Document): boolean {
  return !!owner.querySelector('html[inert], body[inert], .app[inert], [inert] .app, [aria-modal="true"]');
}

function isShortcutControl(element: EventTarget | null, owner: Document, blockTextEntry: boolean): boolean {
  const ElementType = owner.defaultView?.HTMLElement;
  if (!ElementType || !(element instanceof ElementType)) return false;
  return (
    !!element.closest('[role="dialog"], [role="alertdialog"], dialog[open]') ||
    (blockTextEntry && (element.isContentEditable || !!element.closest('input, textarea, select, [role="textbox"]')))
  );
}

/** Dialogs and host locks always own input; callers may opt into text-entry shortcuts. */
export function isEditorShortcutEventBlocked(
  event: KeyboardEvent | ClipboardEvent,
  owner: Document,
  blockTextEntry = true,
): boolean {
  return (
    event.defaultPrevented ||
    ('isComposing' in event && event.isComposing) ||
    isEditorInputLocked(owner) ||
    isShortcutControl(owner.activeElement, owner, blockTextEntry) ||
    event.composedPath().some((target) => isShortcutControl(target, owner, blockTextEntry))
  );
}
