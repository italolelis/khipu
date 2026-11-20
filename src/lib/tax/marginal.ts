import type { MarginalEstimate, TaxAnswers } from "./types";

/* ---------------------------------------------------------------------------
   Marginal rate estimation.

   The point of this file is that the user should never have to type "44.31".
   That figure is derivable from things they actually know — where they live,
   roughly what they earn, whether they are jointly assessed — and asking for
   the answer instead of the inputs pushes the app's work onto the person.

   Everything here estimates the rate on the NEXT unit of income. That is the
   number that matters for framing: what a raise is worth after tax, what a
   deductible contribution saves, what interest actually nets down to. It is
   NOT a liability, and nothing here should be used to file anything.

   Each function states its caveats rather than implying precision it does not
   have. An estimate that admits what it ignores is useful; one that does not
   is a trap.
--------------------------------------------------------------------------- */

const num = (v: unknown): number | undefined => {
  const n = typeof v === "number" ? v : Number(String(v ?? "").replace(/[^\d.-]/g, ""));
  return Number.isFinite(n) && n > 0 ? n : undefined;
};

/* --------------------------------- Germany -------------------------------- */

/**
 * §32a EStG is a CONTINUOUS formula, not a bracket table.
 *
 * Between the basic allowance and about EUR 68k the rate rises smoothly from
 * 14% to 42% — so "the 42% bracket" is a simplification that is wrong for most
 * people. Differentiating the statutory polynomial gives the true marginal rate
 * at any income, which is the whole reason to implement the real formula rather
 * than a lookup table.
 *
 * Zone boundaries are the 2026 values.
 */
const DE_2026 = {
  basicAllowance: 12_348,
  zone2End: 17_799,
  zone3End: 68_480,
  zone4End: 277_825,
  /** Soli only bites above this much income tax — most people no longer pay it. */
  soliFreigrenzeSingle: 19_950,
};

function deIncomeTaxRate(taxable: number): number {
  const t = DE_2026;
  if (taxable <= t.basicAllowance) return 0;
  if (taxable <= t.zone2End) {
    // (932.30y + 1400)y, y in units of 10,000 above the allowance.
    const y = (taxable - t.basicAllowance) / 10_000;
    return (2 * 932.3 * y + 1_400) / 10_000 * 100;
  }
  if (taxable <= t.zone3End) {
    const z = (taxable - t.zone2End) / 10_000;
    return (2 * 176.64 * z + 2_397) / 10_000 * 100;
  }
  if (taxable <= t.zone4End) return 42;
  return 45;   // Reichensteuer
}

/** Total income tax due, needed only to decide whether Soli applies. */
function deIncomeTax(taxable: number): number {
  const t = DE_2026;
  if (taxable <= t.basicAllowance) return 0;
  if (taxable <= t.zone2End) {
    const y = (taxable - t.basicAllowance) / 10_000;
    return (932.3 * y + 1_400) * y;
  }
  if (taxable <= t.zone3End) {
    const z = (taxable - t.zone2End) / 10_000;
    return (176.64 * z + 2_397) * z + 1_015.13;
  }
  if (taxable <= t.zone4End) return 0.42 * taxable - 10_911.92;
  return 0.45 * taxable - 19_246.67;
}

/**
 * Rough gross → taxable, for people who only know their gross salary.
 *
 * Deliberately crude and labelled as such: social contributions to their
 * ceilings, the employee lump sum, and the special-expenses lump sum. A real
 * Steuerbescheid will differ, which is why the field asks for taxable income
 * first and offers this only as a fallback.
 */
function deGrossToTaxable(gross: number): number {
  const pensionCeiling = 96_600, healthCeiling = 66_150;
  const pension = Math.min(gross, pensionCeiling) * 0.093;
  const unemployment = Math.min(gross, pensionCeiling) * 0.013;
  const health = Math.min(gross, healthCeiling) * 0.0855;
  const care = Math.min(gross, healthCeiling) * 0.023;
  const deductible = pension + unemployment + health + care;
  return Math.max(0, gross - deductible - 1_230 - 36);
}

export function germanMarginal(a: TaxAnswers): MarginalEstimate | null {
  const income = num(a.income);
  if (!income) return null;

  const isTaxable = a.incomeIsTaxable === true || a.incomeIsTaxable === "true";
  const joint = a.jointAssessment === true || a.jointAssessment === "true";
  const churchRate = a.churchTax === "8" ? 8 : a.churchTax === "9" ? 9 : 0;

  const taxable = isTaxable ? income : deGrossToTaxable(income);

  // Ehegattensplitting: the rate is the one that applies at HALF the joint
  // taxable income. This is the single biggest lever in German household tax
  // and getting it wrong misstates the rate by many points.
  const assessed = joint ? taxable / 2 : taxable;

  const base = deIncomeTaxRate(assessed);
  const breakdown = [`${base.toFixed(1)}% income tax`];
  let total = base;

  const taxDue = deIncomeTax(assessed) * (joint ? 2 : 1);
  const freigrenze = DE_2026.soliFreigrenzeSingle * (joint ? 2 : 1);
  if (taxDue > freigrenze) {
    const soli = base * 0.055;
    total += soli;
    breakdown.push(`${soli.toFixed(2)}% solidarity surcharge`);
  }
  if (churchRate) {
    const church = base * (churchRate / 100);
    total += church;
    breakdown.push(`${church.toFixed(2)}% church tax`);
  }

  const caveats = [
    isTaxable
      ? "Based on the taxable income you entered."
      : "Taxable income estimated from gross by deducting social contributions and the " +
        "standard lump sums. Your Steuerbescheid will differ — enter the zvE from it for a better figure.",
    "Excludes social contributions themselves, which are not income tax but do reduce take-home pay.",
    "Excludes trade income, rental income and capital income taxed separately at 25%.",
  ];
  if (!churchRate) caveats.push("Assumes no church tax.");

  return { rate: total, breakdown, caveats };
}

/* ---------------------------------- Brazil -------------------------------- */

/** Monthly IRPF bands, annualised. Progressive with a fixed deduction. */
const BR_ANNUAL_BANDS: Array<[limit: number, rate: number]> = [
  [2_259.20 * 12, 0],
  [2_826.65 * 12, 7.5],
  [3_751.05 * 12, 15],
  [4_664.68 * 12, 22.5],
  [Infinity, 27.5],
];

export function brazilMarginal(a: TaxAnswers): MarginalEstimate | null {
  const income = num(a.income);
  if (!income) return null;

  // Simplificado applies a 20% standard deduction, capped — so the rate lands
  // on a smaller base and the effective marginal rate is lower than the band.
  const simplified = a.regime !== "completo";
  const base = simplified ? Math.max(income - Math.min(income * 0.2, 16_754.34), 0) : income;

  const band = BR_ANNUAL_BANDS.find(([limit]) => base <= limit) ?? BR_ANNUAL_BANDS.at(-1)!;
  const rate = band[1];

  // Inside the simplificado deduction, an extra real of income only raises the
  // taxable base by 80 cents.
  const effective = simplified && income * 0.2 < 16_754.34 ? rate * 0.8 : rate;

  return {
    rate: effective,
    breakdown: [
      `${rate.toFixed(1)}% IRPF band`,
      ...(effective !== rate ? [`× 0.8 for the 20% simplificado deduction`] : []),
    ],
    caveats: [
      "IRPF only. Excludes INSS contributions and any municipal or state taxes.",
      "Excludes exempt income and separately-taxed investment gains.",
      simplified
        ? "Assumes the simplificado regime with its 20% capped deduction."
        : "Assumes the completo regime with deductions you have not itemised here.",
    ],
  };
}

/* ------------------------------ United Kingdom ---------------------------- */

export function ukMarginal(a: TaxAnswers): MarginalEstimate | null {
  const income = num(a.income);
  if (!income) return null;
  const scotland = a.country === "scotland";

  // The personal allowance tapers away between 100k and 125,140, producing a
  // genuine 60% marginal band that no bracket table shows. Worth surfacing:
  // people in it are usually unaware.
  const inTaper = income > 100_000 && income <= 125_140;

  let base: number;
  const breakdown: string[] = [];
  if (scotland) {
    base = income <= 15_397 ? 19 : income <= 27_491 ? 20 : income <= 43_662 ? 21
         : income <= 75_000 ? 42 : income <= 125_140 ? 45 : 48;
    breakdown.push(`${base}% Scottish income tax`);
  } else {
    base = income <= 12_570 ? 0 : income <= 50_270 ? 20 : income <= 125_140 ? 40 : 45;
    breakdown.push(`${base}% income tax`);
  }

  let total = base;
  if (inTaper) {
    // Losing 50p of allowance per extra pound doubles the effective rate.
    total = base * 1.5;
    breakdown.push(`× 1.5 — the personal allowance tapers away in this band`);
  }
  const ni = income <= 12_570 ? 0 : income <= 50_270 ? 8 : 2;
  total += ni;
  breakdown.push(`${ni}% National Insurance`);

  return {
    rate: total,
    breakdown,
    caveats: [
      "Excludes student loan repayments, which add 9% above the plan threshold.",
      "Assumes the standard personal allowance and no salary sacrifice.",
      ...(inTaper ? ["You are in the allowance taper — pension contributions are unusually effective here."] : []),
    ],
  };
}

/* ------------------------------ United States ----------------------------- */

const US_BANDS: Record<string, Array<[limit: number, rate: number]>> = {
  single: [[11_925, 10], [48_475, 12], [103_350, 22], [197_300, 24],
           [250_525, 32], [626_350, 35], [Infinity, 37]],
  joint: [[23_850, 10], [96_950, 12], [206_700, 22], [394_600, 24],
          [501_050, 32], [751_600, 35], [Infinity, 37]],
  head: [[17_000, 10], [64_850, 12], [103_350, 22], [197_300, 24],
         [250_500, 32], [626_350, 35], [Infinity, 37]],
};

export function usMarginal(a: TaxAnswers): MarginalEstimate | null {
  const income = num(a.income);
  if (!income) return null;
  const status = String(a.filingStatus ?? "single");
  const bands = US_BANDS[status] ?? US_BANDS.single!;
  const stdDeduction = status === "joint" ? 30_000 : status === "head" ? 22_500 : 15_000;
  const taxable = Math.max(0, income - stdDeduction);

  const federal = (bands.find(([limit]) => taxable <= limit) ?? bands.at(-1)!)[1];
  const stateRate = num(a.stateRate) ?? 0;

  return {
    rate: federal + stateRate,
    breakdown: [
      `${federal}% federal`,
      ...(stateRate ? [`${stateRate}% state`] : []),
    ],
    caveats: [
      "Federal brackets on income after the standard deduction. Itemising changes this.",
      stateRate ? "State rate as entered." : "No state tax included — add your state's rate if it has one.",
      "Excludes FICA, the net investment income tax and the AMT.",
    ],
  };
}

/* -------------------------------- Portugal -------------------------------- */

const PT_BANDS: Array<[limit: number, rate: number]> = [
  [8_059, 13], [12_160, 16.5], [17_233, 22], [22_306, 25], [28_400, 32],
  [41_629, 35.5], [44_987, 43.5], [83_696, 45], [Infinity, 48],
];

export function portugalMarginal(a: TaxAnswers): MarginalEstimate | null {
  const income = num(a.income);
  if (!income) return null;
  const joint = a.jointAssessment === true || a.jointAssessment === "true";
  // Portugal also splits, though on a coefficient rather than a straight half.
  const assessed = joint ? income / 2 : income;
  const base = (PT_BANDS.find(([limit]) => assessed <= limit) ?? PT_BANDS.at(-1)!)[1];

  const solidarity = income > 250_000 ? 5 : income > 80_000 ? 2.5 : 0;
  return {
    rate: base + solidarity,
    breakdown: [
      `${base}% IRS`,
      ...(solidarity ? [`${solidarity}% solidarity surcharge`] : []),
    ],
    caveats: [
      "IRS only. Excludes Segurança Social contributions.",
      "Investment income is generally taxed separately at a flat 28%.",
      ...(joint ? ["Assumes joint assessment splitting income evenly, which is an approximation."] : []),
    ],
  };
}
