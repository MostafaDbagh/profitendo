import { normalizeDecimal } from './quantity';
import { selectInputOnFocus, selectZeroOnFocus } from './selectInputOnFocus';

// Work on the integer prefix only. The decimal point, trailing fractional
// zeros and even invalid precision must reach the existing form validators.
export function normalizeNumericEntry(value) {
  return normalizeDecimal(value).replace(/^0+(?=\d)/, '').replace(/^\./, '0.');
}

// Shared props for controlled quantity and price inputs. Some optional fields
// distinguish a missing value from an explicit zero (e.g. a trial-only plan).
export function numericInput(onValue, { selectAll = false, keepEmpty = false, formatOnBlur } = {}) {
  const selection = selectAll ? selectInputOnFocus : selectZeroOnFocus;
  return {
    ...selection,
    onChange(event) {
      const input = event.currentTarget;
      const raw = input.value;
      const value = normalizeNumericEntry(raw);
      if (raw !== value) {
        // React may skip an update for an unchanged value (00 -> 0). Keep the
        // caret next to the edited digits, including after a mid-string edit.
        const caret = input.selectionStart;
        input.value = value;
        if (caret !== null) {
          const next = Math.max(0, caret + value.length - raw.length);
          input.setSelectionRange(next, next);
        }
      }
      onValue(value);
    },
    onBlur(event) {
      selection.onBlur(event);
      const input = event.currentTarget;
      if (input.readOnly || input.matches(':disabled') || input.validity.badInput) return;
      if (!input.value) {
        if (!keepEmpty) onValue('0');
      } else if (formatOnBlur) {
        const formatted = formatOnBlur(input.value);
        if (formatted !== input.value) onValue(formatted);
      }
    },
  };
}

// Keep numeric entry consistent across native number inputs and decimal text fields.
export function hasNonAsciiDigits(value = '') {
  return /[^\x00-\x7F]/u.test(value) && /\p{Decimal_Number}/u.test(value.replace(/[0-9]/g, ''));
}

const minus = /[-\u2212\uFE63\uFF0D]/u;
const unsigned = input => input.type !== 'tel' &&
  (input.type === 'number' || input.inputMode === 'decimal') &&
  !(input.min && Number(input.min) < 0);

export function installNumericInputGuard(doc = document) {
  const previous = new WeakMap();
  const guard = event => {
    const field = event.target;
    if (!(field instanceof HTMLInputElement)) return;
    const numeric = ['number', 'tel'].includes(field.type) || ['numeric', 'decimal'].includes(field.inputMode);
    if (!numeric) return;

    if (event.type === 'input' || event.type === 'focusin') {
      if (unsigned(field)) {
        if (field.type === 'number' ? field.value.startsWith('-') : minus.test(field.value)) {
          // Autofill and some mobile keyboards can bypass cancelable beforeinput.
          // Restore the last valid edit before React reads the input event.
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(field, previous.get(field) ?? '');
        } else {
          previous.set(field, field.value);
        }
      }
      return;
    }
    if (event.type === 'keydown' && (event.ctrlKey || event.metaKey || event.altKey)) return;
    const text = event.type === 'paste' ? event.clipboardData?.getData('text/plain')
      : event.type === 'drop' ? event.dataTransfer?.getData('text/plain')
      : event.type === 'keydown' ? event.key : event.data;
    // Only fields that normalize localized decimals on change can accept these digits.
    const digits = field.hasAttribute('data-localized-decimal') ? normalizeDecimal(text) : text;
    if (text && (hasNonAsciiDigits(digits) || (unsigned(field) && minus.test(text)))) event.preventDefault();
  };
  const events = ['beforeinput', 'paste', 'drop', 'keydown', 'input', 'focusin'];
  events.forEach(type => doc.addEventListener(type, guard, true));
  return () => events.forEach(type => doc.removeEventListener(type, guard, true));
}
