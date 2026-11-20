import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

/** Round to whole cents (two decimals). The one spelling of `Math.round(n * 100) / 100`. */
export const round2 = (n: number): number => Math.round(n * 100) / 100;
