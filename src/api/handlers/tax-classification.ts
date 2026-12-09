/* ---------------------------------------------------------------------------
   TAX CLASSIFICATION OVER HTTP (#47), over `src/services/tax-classification.ts`.
   Nothing here decides: what a value means, who may set it and what a proposal
   counts for are the Service's. The proposal is the `202` + `Location` shape of
   every model-backed job (`jobs.ts`).
--------------------------------------------------------------------------- */
import {
  confirmTaxClassifications as confirmOp, getTaxClassifications as readOp,
  proposeTaxClassifications as proposeOp, setTaxClassification as setOp,
} from "@/services/tax-classification";
import { need, type Handler } from "../handler-types";
import { acceptedJob } from "./jobs";
import { writeCall } from "./writes";

export const getTaxClassifications: Handler<"getTaxClassifications"> = async ({ ctx, query }) => {
  const c = await readOp(need(ctx), query.year === undefined ? undefined : { year: query.year });
  return {
    status: 200,
    body: {
      country: c.jurisdiction,
      values: c.values,
      securities: c.securities.map((s) => ({
        security_id: s.securityId, name: s.name,
        ...(s.isin ? { isin: s.isin } : {}),
        ...(s.assetClass ? { asset_class: s.assetClass } : {}),
        ...(s.classification ? { classification: s.classification } : {}),
        /* ONLY A MODEL'S PROPOSAL ON THE WIRE: it is the one `confirmTaxClassifications`
           accepts. A Source's label is the screen's pre-selection, saved as the reader's. */
        ...(s.proposal?.from === "MODEL" ? { proposal: { value: s.proposal.value, ...(s.proposal.citation ? { citation: s.proposal.citation } : {}) } } : {}),
      })),
    },
  };
};

export const setTaxClassification: Handler<"setTaxClassification"> = async ({ ctx, path, query, headers, body }) => {
  const w = writeCall({ query, headers });
  const out = await setOp(need(ctx), {
    securityId: path.security_id, value: body.value, ...(body.year !== undefined ? { year: body.year } : {}),
  }, w.options);
  return {
    status: 200,
    body: { security_id: out.securityId, value: out.value, provenance: out.provenance, ...w.marker() },
    headers: w.headers(),
  };
};

export const confirmTaxClassifications: Handler<"confirmTaxClassifications"> = async ({ ctx, query, headers, body }) => {
  const w = writeCall({ query, headers });
  const out = await confirmOp(need(ctx), {
    securityIds: body.security_ids, ...(body.year !== undefined ? { year: body.year } : {}),
  }, w.options);
  return { status: 200, body: { confirmed: out.confirmed, ...w.marker() }, headers: w.headers() };
};

export const proposeTaxClassifications: Handler<"proposeTaxClassifications"> = async ({ request, ctx, query, headers }) => {
  const w = writeCall({ query, headers });
  return acceptedJob(request, w, await proposeOp(need(ctx), query.year === undefined ? undefined : { year: query.year }, w.options));
};
