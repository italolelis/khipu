import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { FORBIDDEN, mockNavigation, pageContract, privacyContract, render, text } from "./render";

/* ---------------------------------------------------------------------------
   SETTINGS → FINANCIAL PROFILE AS THREE READ-FIRST CARDS (khipu-private#436, ADR-0033), as it
   renders.

   WHAT IS HELD HERE IS WHAT ONLY THE MARKUP CAN SAY: the tab keeps the title-route
   page contract, each card shows its current values SHUT, a residence with no tax
   pack draws no tax claim, take-home pay is masked under privacy mode, and no card
   prints a non-figure. That a card's Save sends only its own members is the API
   test's claim (`api/__tests__/profile-cards.test.ts`).
--------------------------------------------------------------------------- */

const EXPORTS_KEY = Number(process.versions.node.split(".")[0]) >= 23 ? "exports" : "namedExports";
mock.module("@/app/profile/actions", {
  [EXPORTS_KEY]: { saveProfileAction: async () => ({ ok: true, message: "" }) },
} as unknown as Parameters<typeof mock.module>[1]);
mockNavigation("/settings/financial-profile");

const { FinancialProfile } = await import("@/views/FinancialProfile");
const { AboutYouCard } = await import("@/components/settings/AboutYouCard");
const { TargetsCard } = await import("@/components/settings/TargetsCard");
const { FlagThresholdsCard } = await import("@/components/settings/FlagThresholdsCard");
const { DEFAULT_PREFERENCES } = await import("@/lib/preferences");
const { estimateMarginal } = await import("@/lib/profile");
const { JURISDICTIONS } = await import("@/lib/tax/registry");
const { jurisdictionOptions } = await import("@/lib/tax/registry");
import type { Profile } from "@/lib/profile";

const jurisdictions = jurisdictionOptions();
const fieldsByCode = Object.fromEntries(JURISDICTIONS.map((j) => [j.code, j.fields]));

const profile = (over: Partial<Profile> = {}): Profile => {
  const residence = over.residence === undefined ? "DE" : over.residence;
  const taxAnswers = over.taxAnswers ?? { income: 80_000, churchTax: "9", taxClass: "1" };
  const estimate = estimateMarginal(residence, taxAnswers);
  return {
    owner: null, currency: "EUR", residence, taxAnswers, taxNotes: null, occupation: null,
    preferences: { ...DEFAULT_PREFERENCES, dependants: 2, netMonthlyIncome: 4200, ...(over.preferences ?? {}) },
    marginalRate: estimate?.rate ?? null, marginalRateSource: "derived", estimate,
    ...over,
    ...(over.preferences ? { preferences: { ...DEFAULT_PREFERENCES, ...over.preferences } } : {}),
  };
};

const tab = (p: Profile) => render(
  <FinancialProfile profile={p} jurisdictions={jurisdictions} fieldsByCode={fieldsByCode} />);
const card = (Card: typeof AboutYouCard, p: Profile) => text(render(
  <Card profile={p} jurisdictions={jurisdictions} fieldsByCode={fieldsByCode} />));

test("THE TAB KEEPS THE TITLE-ROUTE PAGE CONTRACT, populated and with nothing set", () => {
  pageContract(tab(profile()), "/settings/financial-profile");
  pageContract(tab(profile({ residence: null, taxAnswers: {}, preferences: { ...DEFAULT_PREFERENCES } })),
    "/settings/financial-profile, nothing set");
});

test("THERE ARE THREE CARDS, EACH SHUT, EACH SHOWING ITS CURRENT VALUES", () => {
  const html = tab(profile());
  assert.equal((html.match(/aria-expanded="false"/g) ?? []).length, 3, "three disclosure controls, all shut");
  const t = text(html);
  for (const title of ["About you", "What you're aiming for", "When to flag"]) assert.ok(t.includes(title), title);
  /* NO FIELD IS DRAWN UNTIL ITS CARD OPENS. */
  assert.doesNotMatch(html, /<input/);
});

test("ABOUT YOU: ONE LINE OF RESIDENCE AND TAX STATUS THAT ENDS IN THE RATE IT PRODUCES", () => {
  const t = card(AboutYouCard, profile());
  assert.match(t, /Germany/);
  assert.match(t, /Church tax 9%/);
  assert.match(t, /Tax class I\b/);
  assert.match(t, /Germany.*marginal rate \d+\.\d% \(estimated\)/);
  /* THE OTHER MEMBERS FOLLOW ON THEIR OWN LINE. */
  assert.match(t, /2 dependants/);
  assert.match(t, /moderate/i);
  assert.match(t, /15-year horizon/);
});

test("ABOUT YOU NAMES THE SAVED OCCUPATION, AND SAYS NOTHING WHEN THERE IS NONE", () => {
  assert.match(card(AboutYouCard, profile({ occupation: "Software engineer" })), /Software engineer/);
  assert.doesNotMatch(card(AboutYouCard, profile()), /occupation/i);
});

test("OPEN, ABOUT YOU EDITS THE OCCUPATION BESIDE THE RESIDENCE, PREFILLED WITH THE SAVED ONE", () => {
  const html = render(<AboutYouCard profile={profile({ occupation: "Nurse" })} jurisdictions={jurisdictions}
    fieldsByCode={fieldsByCode} defaultOpen />);
  assert.match(html, /<input[^>]*value="Nurse"/);
  const t = text(html);
  assert.ok(t.indexOf("Tax residence") < t.indexOf("Occupation"), "the occupation follows the residence");
  assert.match(t, /Occupation \(optional\)/);
});

test("A SAVED RETIREMENT DATE IS WHAT THE HORIZON SUMMARY NAMES, NOT THE TYPED FIGURE", () => {
  const far = new Date(Date.now() + 20 * 365.25 * 864e5).toISOString().slice(0, 10);
  const t = card(AboutYouCard, profile({ preferences: { ...DEFAULT_PREFERENCES, retirementDate: far } }));
  assert.match(t, /(19|20|21)-year horizon/);
  assert.match(t, /retirement date/);
});

test("A RESIDENCE WITH NO TAX PACK IS NAMED, AND NOTHING IS CLAIMED ABOUT ITS TAX", () => {
  const t = card(AboutYouCard, profile({ residence: "ZZ", taxAnswers: {} }));
  assert.match(t, /ZZ/);
  assert.doesNotMatch(t, /marginal|tax rate|tax class|church/i);
});

test("NO RESIDENCE SAYS THE ANALYSIS WILL NOT REASON ABOUT TAX, AND SHOWS NO RATE", () => {
  const t = card(AboutYouCard, profile({ residence: null, taxAnswers: {} }));
  assert.match(t, /No tax residence/i);
  assert.doesNotMatch(t, /marginal rate/);
});

test("A RATE THE READER SET IS SHOWN AS THEIRS", () => {
  const t = card(AboutYouCard, profile({ residence: "ZZ", marginalRateSource: "manual", marginalRate: 31.5, taxAnswers: {} }));
  assert.match(t, /marginal rate 31\.5% \(set by you\)/);
});

test("TAKE-HOME PAY OF ZERO SAYS IT IS INFERRED, AND IS NOT PRINTED AS €0", () => {
  const t = card(AboutYouCard, profile({ preferences: { ...DEFAULT_PREFERENCES, netMonthlyIncome: 0 } }));
  assert.match(t, /take-home pay inferred/i);
  assert.doesNotMatch(t, /€0/);
});

test("WHAT YOU'RE AIMING FOR SHOWS BOTH TARGETS", () => {
  const t = card(TargetsCard, profile({ preferences: { ...DEFAULT_PREFERENCES, targetSavingsRate: 25, emergencyMonths: 9 } }));
  assert.match(t, /25%/);
  assert.match(t, /9 months/);
});

test("TAKE-HOME PAY IS MASKED UNDER PRIVACY MODE", (t) => {
  privacyContract(t, "/settings/financial-profile", () => tab(profile()));
});

test("NO CARD PRINTS A NON-FIGURE, SHUT OR OPEN", () => {
  for (const p of [profile(), profile({ residence: null, taxAnswers: {} })]) {
    assert.doesNotMatch(text(tab(p)), FORBIDDEN);
    /* WHEN TO FLAG draws no field until "Adjust" (khipu-private#437), so its open reading is in the khipu-private#437 block. */
    for (const Card of [AboutYouCard, TargetsCard]) {
      const open = render(<Card profile={p} jurisdictions={jurisdictions} fieldsByCode={fieldsByCode} defaultOpen />);
      assert.match(open, /<input|<select/, "an open card draws its fields");
      assert.match(text(open), /Save/);
      assert.doesNotMatch(text(open), FORBIDDEN);
    }
  }
});

/* khipu-private#438 BEGIN: take-home pay shows what Khipu inferred. */
{
  const zero = () => profile({ preferences: { ...DEFAULT_PREFERENCES, netMonthlyIncome: 0 } });
  const openAbout = (p: Profile, inferredTakeHome: { monthly: number; months: number } | { withheld: string }) =>
    render(<AboutYouCard profile={p} jurisdictions={jurisdictions} fieldsByCode={fieldsByCode}
      inferredTakeHome={inferredTakeHome} defaultOpen />);
  const inferred = { monthly: 3875, months: 9 };
  const withheld = { withheld: "no month of income has landed in a checking account yet" };

  test("TAKE-HOME AT 0 SHOWS THE INFERRED FIGURE AND WHAT IT WAS READ FROM, SHUT AND OPEN", () => {
    const shut = text(render(<AboutYouCard profile={zero()} jurisdictions={jurisdictions}
      fieldsByCode={fieldsByCode} inferredTakeHome={inferred} />));
    assert.match(shut, /take-home.*3,875.*a month.*inferred/i);
    assert.match(shut, /9 complete months/);
    const open = text(openAbout(zero(), inferred));
    assert.match(open, /3,875/);
    assert.match(open, /read from.*9 complete months/i);
    assert.match(open, /Set it yourself/);
    assert.doesNotMatch(open, FORBIDDEN);
  });

  test("A WITHHELD INFERENCE SHOWS ITS REASON, NOT A NUMBER", () => {
    const shut = text(render(<AboutYouCard profile={zero()} jurisdictions={jurisdictions}
      fieldsByCode={fieldsByCode} inferredTakeHome={withheld} />));
    assert.match(shut, /no month of income has landed/);
    assert.doesNotMatch(shut, /€0/);
    const open = text(openAbout(zero(), withheld));
    assert.match(open, /no month of income has landed/);
    assert.doesNotMatch(open, FORBIDDEN);
  });

  test("A FIGURE SET BY HAND WINS, IS SAID TO BE YOURS, AND CAN BE CLEARED BACK TO INFERRED", () => {
    const html = openAbout(profile(), inferred);
    const t = text(html);
    assert.match(t, /Use the inferred figure/);
    assert.match(t, /Khipu would read\D*3,875/);
    assert.match(t, /set by you/i);
    assert.match(html, /<input[^>]*value="4200"/);
  });

  test("THE INFERRED FIGURE IS MASKED UNDER PRIVACY MODE", (t) => {
    privacyContract(t, "/settings/financial-profile", () => render(
      <AboutYouCard profile={zero()} jurisdictions={jurisdictions} fieldsByCode={fieldsByCode}
        inferredTakeHome={inferred} defaultOpen />));
  });
}
/* khipu-private#438 END */

/* ---- khipu-private#437 BEGIN: WHEN TO FLAG LISTS ONLY THE THRESHOLDS THAT CHANGED ---------------- */

const flag = (prefs: Partial<typeof DEFAULT_PREFERENCES>, extra: { defaultOpen?: boolean; adjusting?: boolean } = {}) =>
  render(<FlagThresholdsCard profile={profile({ preferences: { ...DEFAULT_PREFERENCES, ...prefs } })}
    jurisdictions={jurisdictions} fieldsByCode={fieldsByCode} {...extra} />);

test("WHEN TO FLAG, NOTHING CHANGED: SAYS EVERY THRESHOLD IS AT ITS DEFAULT AND LISTS NONE", () => {
  const t = text(flag({}));
  assert.match(t, /every threshold is at its default/i);
  assert.doesNotMatch(t, /default (was )?\d/i, "no row is drawn");
  assert.doesNotMatch(t, FORBIDDEN);
});

test("WHEN TO FLAG, ONE CHANGED: LISTS THAT ONE BESIDE ITS DEFAULT AND NO OTHER", () => {
  for (const extra of [{}, { defaultOpen: true }]) {
    const t = text(flag({ concentrationWarn: 40 }, extra));
    assert.match(t, /40%/);
    assert.match(t, /default 25%/);
    assert.doesNotMatch(t, /every threshold is at its default/i);
    assert.doesNotMatch(t, /high-interest|earning less than|Compare idle cash/, "unchanged Thresholds stay out");
  }
});

test("WHEN TO FLAG, OPEN: A RESET PER LISTED THRESHOLD AND AN ADJUST, WITH NO FIELD UNTIL ADJUST", () => {
  const open = flag({ concentrationWarn: 40, idleCashRate: 2 }, { defaultOpen: true });
  assert.equal((text(open).match(/Reset to default/g) ?? []).length, 2);
  assert.match(text(open), /Adjust/);
  assert.doesNotMatch(open, /<input/);
});

test("WHEN TO FLAG, ADJUSTING: EVERY THRESHOLD IS EDITABLE AND SAVEABLE", () => {
  const open = flag({}, { defaultOpen: true, adjusting: true });
  assert.equal((open.match(/<input/g) ?? []).length, 4);
  assert.match(text(open), /Save/);
  assert.doesNotMatch(text(open), FORBIDDEN);
});
/* ---- khipu-private#437 END ---------------------------------------------------------------------- */
