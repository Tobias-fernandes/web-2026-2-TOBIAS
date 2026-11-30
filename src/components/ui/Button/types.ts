import type { ButtonHTMLAttributes, ReactNode, Ref } from "react";

export type ButtonVariant =
  "solid" | "outline" | "subtle" | "danger" | "dangerSolid";

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  children: ReactNode;
  ref?: Ref<HTMLButtonElement>;
}
