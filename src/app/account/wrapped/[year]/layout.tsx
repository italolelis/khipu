import type { ReactNode } from "react";
import { wrappedFaces } from "./fonts";

/**
 * Sets the story's own faces around it. `contents`, so the wrapper is a place to
 * hang two variables and never a box in the story's layout.
 */
export default function WrappedLayout({ children }: { children: ReactNode }) {
  return <div className={`contents ${wrappedFaces}`}>{children}</div>;
}
