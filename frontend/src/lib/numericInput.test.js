import { installNumericInputGuard, normalizeNumericEntry, numericInput } from './numericInput';

let removeGuard;
beforeEach(() => { removeGuard = installNumericInputGuard(); });
afterEach(() => { removeGuard(); document.body.replaceChildren(); });

function field(type, mode) {
  const input = document.createElement('input');
  input.type = type;
  input.inputMode = mode;
  document.body.appendChild(input);
  return input;
}

test.each([
  ['', ''], ['0', '0'], ['00', '0'], ['05', '5'], ['0025', '25'], ['0050', '50'],
  ['.', '0.'], ['00.', '0.'], ['0.0', '0.0'], ['.5', '0.5'], ['0.05', '0.05'],
  ['000.0500', '0.0500'], [' ٠٠٥٠ ', '50'], ['۰۰٫۰۵', '0.05'],
  ['0099999999999999.9999', '99999999999999.9999'],
  ['1.00001', '1.00001'], ['1.2.3', '1.2.3'], ['5a', '5a'],
])('normalizes %j as an editable string without rounding', (value, expected) => {
  expect(normalizeNumericEntry(value)).toBe(expected);
});

test.each([['text', 'decimal'], ['number', '']])('clearing a %s field restores zero only on blur', (type, mode) => {
  const input = field(type, mode);
  const onValue = jest.fn();
  const handlers = numericInput(onValue);
  const event = {currentTarget: input};
  input.value = '12.50';
  handlers.onFocus(event);
  expect(input.value).toBe('12.50');
  expect(onValue).not.toHaveBeenCalled();
  input.value = '0050';
  handlers.onChange(event);
  expect(input.value).toBe('50');
  input.value = '';
  handlers.onChange(event);
  expect(input.value).toBe('');
  handlers.onBlur(event);
  expect(onValue.mock.calls).toEqual([['50'], [''], ['0']]);
});

test('removes only the redundant prefix and keeps the caret beside the edit', () => {
  const input = field('text', 'decimal');
  const handlers = numericInput(jest.fn());
  input.value = '0012.03';
  input.setSelectionRange(3, 3);
  handlers.onChange({ currentTarget: input });
  expect(input.value).toBe('12.03');
  expect(input.selectionStart).toBe(1);
});

test('leaves nullable, disabled and read-only fields alone on blur', () => {
  const input = field('text', 'decimal');
  const onValue = jest.fn();
  const event = {currentTarget: input};
  numericInput(onValue, {keepEmpty: true}).onBlur(event);
  input.readOnly = true;
  numericInput(onValue).onBlur(event);
  input.readOnly = false;
  input.disabled = true;
  numericInput(onValue).onBlur(event);
  expect(onValue).not.toHaveBeenCalled();
});

test.each([['number', ''], ['text', 'decimal']])('rejects negative edits in %s fields', (type, mode) => {
  const input = field(type, mode);
  const options = { bubbles: true, cancelable: true };
  expect(input.dispatchEvent(new KeyboardEvent('keydown', { ...options, key: '-' }))).toBe(false);
  expect(input.dispatchEvent(new InputEvent('beforeinput', { ...options, data: '−2' }))).toBe(false);
  for (const [eventName, property] of [['paste', 'clipboardData'], ['drop', 'dataTransfer']]) {
    const event = new Event(eventName, options);
    Object.defineProperty(event, property, { value: { getData: () => '-12.50' } });
    expect(input.dispatchEvent(event)).toBe(false);
  }
  for (const value of ['0', '12.50', '']) {
    expect(input.dispatchEvent(new InputEvent('beforeinput', { ...options, data: value }))).toBe(true);
    input.value = value;
    input.dispatchEvent(new Event('input', options));
    const previous = input.value;
    input.value = '-3';
    input.dispatchEvent(new Event('input', options));
    expect(input.value).toBe(previous);
  }
});

test('localized decimal fields accept Arabic and Persian digits and still reject negative amounts', () => {
  const input = field('text', 'decimal');
  const edit = data => input.dispatchEvent(new InputEvent('beforeinput', {bubbles:true, cancelable:true, data}));
  expect(edit('٥٠')).toBe(false);
  input.setAttribute('data-localized-decimal', '');
  expect(edit('٥٠')).toBe(true);
  expect(edit('۰٫۲۵')).toBe(true);
  expect(edit('−٥')).toBe(false);
});

test('preserves phone punctuation and explicitly signed fields', () => {
  for (const input of [field('tel', 'tel'), field('text', ''), field('number', '')]) {
    if (input.type === 'number') input.min = '-10';
    expect(input.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: '-' }))).toBe(true);
  }
});
