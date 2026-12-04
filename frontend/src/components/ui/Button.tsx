import Link from "next/link";
import type { ComponentProps } from "react";

import Icon, { type IconName } from "./Icon";

export type ButtonVariant = "primary" | "secondary" | "quiet" | "danger";

interface ButtonStyleProps {
  variant?: ButtonVariant;
  size?: "md" | "sm";
  /** Fill the container width (used for docked actions on phones). */
  block?: boolean;
  icon?: IconName;
}

export function buttonClassName({
  variant = "primary",
  size = "md",
  block = false,
  className,
}: ButtonStyleProps & { className?: string }): string {
  return [
    "btn",
    variant !== "primary" && `btn--${variant}`,
    size === "sm" && "btn--sm",
    block && "btn--block",
    className,
  ]
    .filter(Boolean)
    .join(" ");
}

type ButtonProps = ButtonStyleProps &
  ComponentProps<"button"> & {
    /** Shows a spinner and blocks repeat submission while work is in flight. */
    loading?: boolean;
  };

export function Button({
  variant,
  size,
  block,
  icon,
  loading = false,
  disabled,
  className,
  type = "button",
  children,
  ...rest
}: ButtonProps) {
  return (
    <button
      {...rest}
      type={type}
      className={buttonClassName({ variant, size, block, className })}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
    >
      {loading ? (
        <span className="spinner" aria-hidden="true" />
      ) : (
        icon && <Icon name={icon} size={18} className="btn__icon" />
      )}
      {children}
    </button>
  );
}

type ButtonLinkProps = ButtonStyleProps & ComponentProps<typeof Link>;

/** A navigation that looks like a button. It stays a link for the browser. */
export function ButtonLink({ variant, size, block, icon, className, children, ...rest }: ButtonLinkProps) {
  return (
    <Link {...rest} className={buttonClassName({ variant, size, block, className })}>
      {icon && <Icon name={icon} size={18} className="btn__icon" />}
      {children}
    </Link>
  );
}
