"use client";

import { type ComponentProps, type ReactNode, useId, useState } from "react";

import Icon from "./Icon";

interface FieldFrameProps {
  label: ReactNode;
  /** Persistent guidance under the label, e.g. format or length rules. */
  hint?: ReactNode;
  /** Shown under the control and announced politely when it appears. */
  error?: string | null;
  optional?: boolean;
}

interface FrameIds {
  id: string;
  describedBy: string | undefined;
  invalid: boolean;
}

function useFrameIds(explicitId: string | undefined, hint: ReactNode, error: string | null | undefined): FrameIds & {
  hintId: string;
  errorId: string;
} {
  const generated = useId();
  const id = explicitId ?? generated;
  const hintId = `${id}-hint`;
  const errorId = `${id}-error`;
  const describedBy = [hint ? hintId : null, error ? errorId : null].filter(Boolean).join(" ") || undefined;
  return { id, hintId, errorId, describedBy, invalid: Boolean(error) };
}

function Frame({
  id,
  hintId,
  errorId,
  label,
  hint,
  error,
  optional,
  children,
}: FieldFrameProps & { id: string; hintId: string; errorId: string; children: ReactNode }) {
  return (
    <div className="form-field">
      <label className="form-label" htmlFor={id}>
        {label}
        {optional && <span className="form-label__optional"> (optional)</span>}
      </label>
      {hint && (
        <p className="form-hint" id={hintId}>
          {hint}
        </p>
      )}
      {children}
      {/* Always mounted so the live region exists before the message arrives. */}
      <div aria-live="polite">
        {error && (
          <p className="form-error" id={errorId}>
            <Icon name="alert" size={16} />
            {error}
          </p>
        )}
      </div>
    </div>
  );
}

type TextFieldProps = FieldFrameProps & Omit<ComponentProps<"input">, "children">;

export function TextField({ label, hint, error, optional, id, className, ...input }: TextFieldProps) {
  const ids = useFrameIds(id, hint, error);
  return (
    <Frame {...ids} label={label} hint={hint} error={error} optional={optional}>
      <input
        {...input}
        id={ids.id}
        className={["input", className].filter(Boolean).join(" ")}
        aria-describedby={ids.describedBy}
        aria-invalid={ids.invalid || undefined}
        required={optional ? false : input.required}
      />
    </Frame>
  );
}

type TextAreaFieldProps = FieldFrameProps & Omit<ComponentProps<"textarea">, "children">;

export function TextAreaField({ label, hint, error, optional, id, className, ...textarea }: TextAreaFieldProps) {
  const ids = useFrameIds(id, hint, error);
  return (
    <Frame {...ids} label={label} hint={hint} error={error} optional={optional}>
      <textarea
        {...textarea}
        id={ids.id}
        className={["input", className].filter(Boolean).join(" ")}
        aria-describedby={ids.describedBy}
        aria-invalid={ids.invalid || undefined}
      />
    </Frame>
  );
}

type PasswordFieldProps = Omit<TextFieldProps, "type"> & {
  /** Show the words "Show" / "Hide" on the toggle instead of an eye icon. */
  textToggle?: boolean;
};

/** A password input with a show/hide toggle. Paste and password managers work. */
export function PasswordField({ label, hint, error, optional, id, className, textToggle, ...input }: PasswordFieldProps) {
  const ids = useFrameIds(id, hint, error);
  const [visible, setVisible] = useState(false);
  return (
    <Frame {...ids} label={label} hint={hint} error={error} optional={optional}>
      <div className="input-affix">
        <input
          {...input}
          id={ids.id}
          type={visible ? "text" : "password"}
          className={["input", className].filter(Boolean).join(" ")}
          aria-describedby={ids.describedBy}
          aria-invalid={ids.invalid || undefined}
          autoCapitalize="none"
          spellCheck={false}
        />
        <button
          type="button"
          className={["input-affix__button", textToggle && "input-affix__button--text"].filter(Boolean).join(" ")}
          onClick={() => setVisible((current) => !current)}
          aria-label={visible ? "Hide password" : "Show password"}
          aria-pressed={visible}
          aria-controls={ids.id}
          disabled={input.disabled}
        >
          {textToggle ? (
            // The accessible name ("Show password") starts with the visible word.
            <span aria-hidden="true">{visible ? "Hide" : "Show"}</span>
          ) : (
            <Icon name={visible ? "eye-off" : "eye"} size={20} />
          )}
        </button>
      </div>
    </Frame>
  );
}
