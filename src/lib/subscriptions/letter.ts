import { addDays, today } from "./cadence";
import { nextDecision, type Terms } from "./deadlines";

/* ---------------------------------------------------------------------------
   A cancellation notice, with the date already worked out.

   WHY THIS AND NOT A PRICE-COMPARISON ENGINE. The obvious "help me optimise"
   feature is a catalogue of plans — "the same thing is €3 cheaper elsewhere" —
   and it was deliberately not built. Such a catalogue is wrong the week it
   ships, cannot be verified from anything in this database, and would have the
   app state a saving that may not exist. A confident wrong number about money
   is the one thing this project treats as worse than saying nothing.

   What CAN be done honestly is the mechanical part, which is also the part
   people actually get wrong: a cancellation has to reach the provider before
   the notice period closes, quote the contract, and say which date it takes
   effect from. Every field needed for that is already on the row, and nothing
   here leaves the machine.

   IT IS TEXT, NOT AN ACTION. The app does not send it, because sending a
   cancellation on someone's behalf is not a thing software should do from a
   dashboard — and because a provider's cancellation route is theirs to define.
   Copy, read, send.

   GERMAN AS WELL AS ENGLISH, because a Kündigungsfrist is a German legal
   concept and a notice written in English to a German provider is a notice
   arguing about its own validity. The German text uses the formulations that
   make it unambiguous: "ordentlich und fristgerecht", the effective date named
   explicitly, and — the part everyone forgets — a request for written
   confirmation.
--------------------------------------------------------------------------- */

export type LetterInput = Terms & {
  name: string;
  reference: string | null;
  providerContact: string | null;
  /** Whose contract it is. From the profile, so the letter is signable. */
  senderName: string | null;
};

export type Letter = {
  subject: string;
  body: string;
  /** The date the cancellation takes effect. */
  effectiveOn: string | null;
  /** The last day it must ARRIVE. Not the last day to write it. */
  arriveBy: string | null;
  /** Named so the UI can warn rather than have the reader discover it. */
  warnings: string[];
};

/**
 * Days to allow for post, when the notice must arrive rather than be sent.
 *
 * A notice period is almost always measured from RECEIPT, so a letter posted on
 * the deadline is late. Three working days is the conventional allowance for
 * domestic post; it is stated in the output rather than silently subtracted,
 * because the reader may be sending email and should not be told to hurry for
 * no reason.
 */
const POST_DAYS = 3;

export function cancellationLetter(
  s: LetterInput, language: "en" | "de" = "en", asOf = today(),
): Letter {
  const decision = nextDecision(s, asOf);
  const effectiveOn = decision?.renewsOn ?? null;
  const arriveBy = decision?.decideBy ?? null;
  const warnings: string[] = [];

  if (!effectiveOn) {
    warnings.push(
      "No billing date is recorded, so the effective date below is blank. Add the next charge date or attach a charge and it will fill in.",
    );
  }
  if (decision && !decision.nextStoppable) {
    warnings.push(
      `The charge on ${decision.nextRenewal} can no longer be stopped — its notice period has closed. This notice ends the contract from ${decision.renewsOn} instead.`,
    );
  }
  if (s.noticeDays === 0) {
    warnings.push(
      "No notice period is recorded, so this assumes you may cancel up to the renewal date. If the contract says otherwise, the date below is wrong — check it before sending.",
    );
  }
  if (!s.reference) {
    warnings.push("No customer or contract number is recorded. Most providers need one to act on a cancellation.");
  }
  if (arriveBy) {
    warnings.push(
      `Notice periods normally run from when it ARRIVES, not when you send it. By post, allow about ${POST_DAYS} days — so send by ${addDays(arriveBy, -POST_DAYS)}.`,
    );
  }

  const sender = s.senderName ?? "[your name]";
  const reference = s.reference ?? "[customer number]";
  const contact = s.providerContact ?? s.name;

  if (language === "de") {
    return {
      subject: `Kündigung – ${s.name}${s.reference ? ` – Kundennummer ${s.reference}` : ""}`,
      body: [
        contact,
        "",
        `${asOf}`,
        "",
        `Kündigung meines Vertrages${s.reference ? ` – Kundennummer ${reference}` : ""}`,
        "",
        "Sehr geehrte Damen und Herren,",
        "",
        `hiermit kündige ich meinen Vertrag ordentlich und fristgerecht zum ${effectiveOn ?? "[Datum]"}.`,
        "",
        "Sollte dieser Termin nicht der nächstmögliche sein, bitte ich um Kündigung zum nächstmöglichen Zeitpunkt.",
        "",
        "Bitte bestätigen Sie mir den Erhalt dieser Kündigung sowie das Vertragsende schriftlich.",
        "",
        "Etwaige Einzugsermächtigungen widerrufe ich mit Wirkung zum Vertragsende.",
        "",
        "Mit freundlichen Grüßen",
        "",
        sender,
      ].join("\n"),
      effectiveOn, arriveBy, warnings,
    };
  }

  return {
    subject: `Cancellation – ${s.name}${s.reference ? ` – account ${s.reference}` : ""}`,
    body: [
      contact,
      "",
      `${asOf}`,
      "",
      `Cancellation of my contract${s.reference ? ` – account ${reference}` : ""}`,
      "",
      "Dear Sir or Madam,",
      "",
      `I am writing to cancel my contract with effect from ${effectiveOn ?? "[date]"}, giving the notice required under its terms.`,
      "",
      "If that is not the earliest date the contract can end, please treat this as notice for the earliest date it can.",
      "",
      "Please confirm receipt of this cancellation and the date the contract ends, in writing.",
      "",
      "I also withdraw any direct debit authorisation with effect from the end of the contract.",
      "",
      "Yours faithfully,",
      "",
      sender,
    ].join("\n"),
    effectiveOn, arriveBy, warnings,
  };
}
