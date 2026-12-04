"use client";

import { type ReactNode, useId } from "react";

import Icon, { type IconName } from "./Icon";

/*
 * Both controls are native radio groups inside a fieldset: arrow keys move the
 * selection, the legend names the group, and the form value stays a plain
 * string. Only the styling is custom.
 */

interface ChoiceOption<T extends string> {
  value: T;
  label: string;
}

interface SegmentedControlProps<T extends string> {
  legend: ReactNode;
  value: T;
  options: readonly ChoiceOption<T>[];
  onChange: (value: T) => void;
  disabled?: boolean;
  hint?: ReactNode;
  name?: string;
}

export function SegmentedControl<T extends string>({
  legend,
  value,
  options,
  onChange,
  disabled,
  hint,
  name,
}: SegmentedControlProps<T>) {
  const generated = useId();
  const groupName = name ?? generated;
  const hintId = `${groupName}-hint`;
  return (
    <fieldset className="choice-group form-field" disabled={disabled} aria-describedby={hint ? hintId : undefined}>
      <legend className="form-label">{legend}</legend>
      {hint && (
        <p className="form-hint" id={hintId}>
          {hint}
        </p>
      )}
      <div className="segmented">
        {options.map((option) => (
          <label className="segmented__option" key={option.value}>
            <input
              type="radio"
              name={groupName}
              value={option.value}
              checked={value === option.value}
              onChange={() => onChange(option.value)}
            />
            <span>{option.label}</span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

interface RadioCardOption<T extends string> extends ChoiceOption<T> {
  description: ReactNode;
  icon: IconName;
  /** A second line, e.g. what the option needs, or why it is unavailable. */
  note?: ReactNode;
  /** Unavailable options stay visible with their note, so the reason is clear. */
  disabled?: boolean;
}

interface RadioCardsProps<T extends string> {
  legend: ReactNode;
  value: T;
  options: readonly RadioCardOption<T>[];
  onChange: (value: T) => void;
  disabled?: boolean;
  name?: string;
}

export function RadioCards<T extends string>({ legend, value, options, onChange, disabled, name }: RadioCardsProps<T>) {
  const generated = useId();
  const groupName = name ?? generated;
  return (
    <fieldset className="choice-group form-field" disabled={disabled}>
      <legend className="form-label">{legend}</legend>
      <div className="radio-cards">
        {options.map((option) => {
          const descriptionId = `${groupName}-${option.value}-desc`;
          return (
            <label className="radio-card" key={option.value}>
              <input
                type="radio"
                name={groupName}
                value={option.value}
                checked={value === option.value}
                onChange={() => onChange(option.value)}
                aria-describedby={descriptionId}
                disabled={option.disabled}
              />
              <span className="radio-card__body">
                <Icon name={option.icon} size={22} className="radio-card__icon" />
                <span className="radio-card__title">{option.label}</span>
                <span className="radio-card__desc" id={descriptionId}>
                  {option.description}
                  {option.note && <span className="radio-card__note"> {option.note}</span>}
                </span>
              </span>
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}
