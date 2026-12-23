// Select only on entry. Later taps let the user position the caret.
const enteringByPointer = new WeakSet();
function selectionHandlers(shouldSelect) {
  return {
    onFocus(event) {
      if (shouldSelect(event.currentTarget)) event.currentTarget.select();
    },
    onPointerDown(event) {
      const input = event.currentTarget;
      if (event.button === 0 && input.ownerDocument.activeElement !== input && shouldSelect(input)) enteringByPointer.add(input);
      else enteringByPointer.delete(input);
    },
    onMouseDown(event) {
      const input = event.currentTarget;
      if (event.button !== 0 || input.type === 'number' || input.ownerDocument.activeElement === input || !shouldSelect(input)) return;
      event.preventDefault();
      input.focus();
    },
    onClick(event) {
      const input = event.currentTarget;
      // Touch browsers may move the caret after focus. Reapply selection once
      // the initial tap completes, without changing the stored value on focus.
      if (enteringByPointer.has(input)) {
        enteringByPointer.delete(input);
        input.select();
      }
    },
    onPointerCancel(event) { enteringByPointer.delete(event.currentTarget); },
    onBlur(event) { enteringByPointer.delete(event.currentTarget); },
  };
}

export const selectInputOnFocus = selectionHandlers(() => true);
export const selectZeroOnFocus = selectionHandlers(input => !input.readOnly && /^0+(\.0+)?$/.test(input.value));
