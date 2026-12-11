/* ---------------------------------------------------------------------------
   THE PROFILE OVER HTTP (khipu-private#257). Snake_case on the wire and camelCase in the
   Service, with the preference members listed by name rather than converted by a
   rule: a rule would also rename `tax_answers`' keys, which are the jurisdiction
   pack's own and must reach it exactly as the pack declared them.

   ENUM WORDS ARE UPPER_SNAKE ON THE WIRE (`dmy-slash` is `DMY_SLASH`), as everywhere
   else in the spec. A value the Service does not know is refused by the Service,
   and the spec's `x-extensible-enum` does not stop a client sending one, so the
   inverse mapping does not guess: it lower-cases and swaps the separator, and an
   unknown word then fails the Operation's own check as a `422`.
--------------------------------------------------------------------------- */
import type { Preferences } from "@/lib/preferences";
import { getProfile as getProfileOp, updateProfile as updateProfileOp, type Profile, type ProfilePatch } from "@/services/profile";
import { need, type Handler } from "../handler-types";
import { writeCall } from "./writes";
import type { components } from "../generated/openapi";

type WireProfile = components["schemas"]["Profile"];
type WirePreferences = components["schemas"]["Preferences"];
type WirePatch = components["schemas"]["ProfilePatch"];

const word = (v: string): string => v.toUpperCase().replace(/-/g, "_");
const unword = (v: string): string => v.toLowerCase().replace(/_/g, "-");

function preferencesToWire(p: Preferences): WirePreferences {
  return {
    emergency_months: p.emergencyMonths, dependants: p.dependants,
    high_interest_rate: p.highInterestRate, idle_cash_rate: p.idleCashRate,
    cash_benchmark_rate: p.cashBenchmarkRate,
    target_savings_rate: p.targetSavingsRate, net_monthly_income: p.netMonthlyIncome,
    concentration_warn: p.concentrationWarn,
    equity_price_age_days: p.equityPriceAgeDays, 
    sync_stale_days: p.syncStaleDays, file_stale_days: p.fileStaleDays,
    risk_tolerance: word(p.riskTolerance),
    horizon_years: p.horizonYears, retirement_date: p.retirementDate,
    expected_real_return: p.expectedRealReturn, retirement_monthly_funding: p.retirementMonthlyFunding,
    target_retirement_income: p.targetRetirementIncome, withdrawal_rate: p.withdrawalRate,
    date_format: word(p.dateFormat),
    compact_numbers: p.compactNumbers, privacy_mode: p.privacyMode, default_tab: p.defaultTab,
    sidebar: word(p.sidebar), ai_enabled: p.aiEnabled,
    auto_rule_confidence: word(p.autoRuleConfidence ?? "high"),
    fetch_logos: p.fetchLogos,
  };
}

export function profileToWire(p: Profile): WireProfile {
  const answers: WireProfile["tax_answers"] = {};
  for (const [k, v] of Object.entries(p.taxAnswers)) if (v !== undefined) answers[k] = v;
  return {
    owner: p.owner, currency: p.currency, residence: p.residence,
    tax_answers: answers, tax_notes: p.taxNotes, occupation: p.occupation, preferences: preferencesToWire(p.preferences),
    marginal_rate: p.marginalRate, marginal_rate_source: word(p.marginalRateSource),
    estimate: p.estimate,
  };
}

type WirePrefsPatch = NonNullable<WirePatch["preferences"]>;

/** A member the body did not send stays absent, which is what a merge patch means by "unchanged". */
function preferencesFromWire(w: WirePrefsPatch): Partial<Preferences> {
  const out: Record<string, unknown> = {};
  const set = (key: keyof Preferences, v: unknown) => { if (v !== undefined) out[key] = v; };
  set("emergencyMonths", w.emergency_months);
  set("dependants", w.dependants);
  set("highInterestRate", w.high_interest_rate);
  set("idleCashRate", w.idle_cash_rate);
  set("cashBenchmarkRate", w.cash_benchmark_rate);
  set("targetSavingsRate", w.target_savings_rate);
  set("netMonthlyIncome", w.net_monthly_income);
  set("concentrationWarn", w.concentration_warn);
  set("equityPriceAgeDays", w.equity_price_age_days);
  set("syncStaleDays", w.sync_stale_days);
  set("fileStaleDays", w.file_stale_days);
  set("riskTolerance", w.risk_tolerance === undefined ? undefined : unword(w.risk_tolerance));
  set("horizonYears", w.horizon_years);
  set("retirementDate", w.retirement_date);
  set("expectedRealReturn", w.expected_real_return);
  set("retirementMonthlyFunding", w.retirement_monthly_funding);
  set("targetRetirementIncome", w.target_retirement_income);
  set("withdrawalRate", w.withdrawal_rate);
  set("dateFormat", w.date_format === undefined ? undefined : unword(w.date_format));
  set("compactNumbers", w.compact_numbers);
  set("privacyMode", w.privacy_mode);
  set("defaultTab", w.default_tab);
  set("sidebar", w.sidebar === undefined ? undefined : unword(w.sidebar));
  set("aiEnabled", w.ai_enabled);
  set("autoRuleConfidence", w.auto_rule_confidence === undefined ? undefined : unword(w.auto_rule_confidence));
  set("fetchLogos", w.fetch_logos);
  return out as Partial<Preferences>;
}

function patchFromWire(b: WirePatch): ProfilePatch {
  const out: ProfilePatch = {};
  if (b.currency !== undefined) out.currency = b.currency;
  if (b.residence !== undefined) out.residence = b.residence;
  if (b.tax_answers !== undefined) out.taxAnswers = b.tax_answers;
  if (b.tax_notes !== undefined) out.taxNotes = b.tax_notes;
  if (b.occupation !== undefined) out.occupation = b.occupation;
  if (b.preferences !== undefined) out.preferences = preferencesFromWire(b.preferences);
  if (b.marginal_rate !== undefined) out.marginalRate = b.marginal_rate;
  if (b.marginal_rate_source !== undefined) {
    out.marginalRateSource = unword(b.marginal_rate_source) as "derived" | "manual";
  }
  return out;
}

export const getProfile: Handler<"getProfile"> = async ({ ctx }) =>
  ({ status: 200, body: profileToWire(await getProfileOp(need(ctx), undefined)) });

export const updateProfile: Handler<"updateProfile"> = async ({ ctx, query, headers, body }) => {
  const w = writeCall({ query, headers });
  const out = await updateProfileOp(need(ctx), patchFromWire(body), w.options);
  return { status: 200, body: { ...profileToWire(out.profile), ...w.marker() }, headers: w.headers() };
};
