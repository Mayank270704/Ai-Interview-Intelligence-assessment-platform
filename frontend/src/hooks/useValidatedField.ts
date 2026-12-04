"use client";

import { useCallback, useRef, useState } from "react";

type Validator = (value: string) => string | null;

/**
 * One form field's value and its error, validated at the right moments:
 *
 * - not while the person is typing a fresh value (no error on the first
 *   keystroke of an email address);
 * - when the field loses focus, if something was entered;
 * - on submit, always (empty required fields are reported here);
 * - and on every change once an error is showing, so it clears the moment the
 *   value is fixed instead of lingering until the next blur.
 */
export function useValidatedField(validate: Validator) {
  const [value, setValue] = useState("");
  const [error, setError] = useState<string | null>(null);
  const ref = useRef<HTMLInputElement | null>(null);

  const onChange = useCallback(
    (event: React.ChangeEvent<HTMLInputElement>) => {
      const next = event.target.value;
      setValue(next);
      setError((current) => (current ? validate(next) : null));
    },
    [validate]
  );

  const onBlur = useCallback(() => {
    if (value.length > 0) {
      setError(validate(value));
    }
  }, [validate, value]);

  /** Validate now (on submit). Returns true when the value is acceptable. */
  const check = useCallback((): boolean => {
    const result = validate(value);
    setError(result);
    return result === null;
  }, [validate, value]);

  /** Set the value programmatically (e.g. a suggestion was chosen); clears any error it fixes. */
  const set = useCallback(
    (next: string) => {
      setValue(next);
      setError((current) => (current ? validate(next) : null));
    },
    [validate]
  );

  return {
    value,
    error,
    check,
    set,
    focus: () => ref.current?.focus(),
    inputProps: { value, onChange, onBlur, ref },
  };
}
