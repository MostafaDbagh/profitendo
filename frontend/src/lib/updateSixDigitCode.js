import { flushSync } from 'react-dom';

export function updateSixDigitCode(input, digits, setCode) {
  if (input.disabled) return;
  if (!/^[0-9]{6}$/.test(digits)) {
    setCode(digits);
    return;
  }

  // Submit handlers read React state, so commit the last digit before submitting.
  flushSync(() => setCode(digits));
  if (input.form?.checkValidity()) input.form.requestSubmit();
}
