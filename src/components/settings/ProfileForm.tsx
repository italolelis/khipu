"use client";
import { AboutYouCard } from "./AboutYouCard";
import { FlagThresholdsCard } from "./FlagThresholdsCard";
import { TargetsCard } from "./TargetsCard";
import type { CardProps } from "./profile-card";

/**
 * Settings → Financial profile: three read-first cards, each saving only its own
 * members (khipu-private#436, ADR-0033).
 *
 * IT WAS ONE FORM UNDER ONE SAVE, about thirty fields long, and an invalid drift
 * threshold blocked saving an income. It is now only the composition: what a card
 * shows, edits and sends is that card's file, and the members each sends are named in
 * `lib/profile-cards.ts`. Not "profile", deliberately: a display name and an opening
 * tab used to live here, which made this the page for anything vaguely about the
 * user. Identity is Account's, display is Preferences', and what is left is what the
 * numbers are held against.
 */
export function ProfileForm(props: Omit<CardProps, "defaultOpen">) {
  return (
    <>
      <AboutYouCard {...props} />
      <TargetsCard {...props} />
      <FlagThresholdsCard {...props} />
    </>
  );
}
