/** Shared Input and PasswordInput primitives with unified :focus-visible styling. */

import { useState, type InputHTMLAttributes } from "react";
import { IconEye, IconEyeOff } from "./icons";

type InputProps = InputHTMLAttributes<HTMLInputElement>;

export function Input({ className, ...rest }: InputProps) {
  const classes = className ? `ui-input ${className}` : "ui-input";
  return <input className={classes} {...rest} />;
}

export function PasswordInput({ className, ...rest }: Omit<InputProps, "type">) {
  const [visible, setVisible] = useState(false);
  const inputClass = className
    ? `ui-input ui-input--with-btn ${className}`
    : "ui-input ui-input--with-btn";

  return (
    <div className="ui-input-wrap">
      <input
        {...rest}
        type={visible ? "text" : "password"}
        className={inputClass}
      />
      <button
        type="button"
        className="ui-input-eye"
        onClick={() => setVisible((prev) => !prev)}
        aria-label={visible ? "Скрыть значение" : "Показать значение"}
        title={visible ? "Скрыть" : "Показать"}
      >
        {visible ? <IconEyeOff size={15} /> : <IconEye size={15} />}
      </button>
    </div>
  );
}
