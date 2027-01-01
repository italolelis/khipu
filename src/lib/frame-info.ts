"use client";
import { createContext, useContext } from "react";

/**
 * What the layout already knows and a page inside it may need.
 *
 * `syncable` is whether anything is connected that a sync could pull. The frame's own
 * read computes it on every page, and the button that uses it is on one of them; a
 * second read for that page would be the same question asked twice a render.
 */
export type FrameInfo = { syncable: boolean };

export const FrameInfoContext = createContext<FrameInfo>({ syncable: false });

export const useFrameInfo = () => useContext(FrameInfoContext);
