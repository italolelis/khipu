/* ---------------------------------------------------------------------------
   ENABLE BANKING'S SHAPES, AS ITS API REFERENCE PUBLISHES THEM.

   Transcribed from enablebanking.com/docs/api/reference/ (§ Schemas), read
   2026-12-09, for the account-information calls only. A field the reference
   marks required is required here; everything else is optional, because the
   reference says so and because a bank that leaves a field out is the ordinary
   case, not the odd one: only the amount, the credit/debit indicator and the
   status are guaranteed on a transaction.

   Nothing in this file is interpreted. `amount` is the vendor's decimal STRING,
   kept as a string until `map.ts` decides what it means, because whether it
   carries a sign is exactly the question the reference leaves open.
--------------------------------------------------------------------------- */

/** "Represented as a decimal number, using . (dot) as a decimal separator." Signed or not: unstated. */
export type EbAmount = { currency: string; amount: string };

export type EbGenericIdentification = { identification: string; scheme_name: string };

export type EbAccountIdentification = { iban?: string; other?: EbGenericIdentification };

export type EbCashAccountType = "CACC" | "CARD" | "CASH" | "LOAN" | "OTHR" | "SVGS";

export type EbAccountResource = {
  account_id?: EbAccountIdentification;
  all_account_ids?: EbGenericIdentification[];
  name?: string;
  details?: string;
  usage?: "PRIV" | "ORGA";
  cash_account_type: EbCashAccountType;
  product?: string;
  currency: string;
  psu_status?: string;
  credit_limit?: EbAmount;
  /** "valid only until the session to which the account belongs is in the AUTHORIZED status". Never a key. */
  uid?: string;
  /** "can be used for matching accounts between multiple sessions". */
  identification_hash: string;
  identification_hashes: string[];
};

export type EbBalanceType =
  | "CLAV" | "CLBD" | "FWAV" | "INFO" | "ITAV" | "ITBD" | "OPAV" | "OPBD" | "OTHR" | "PRCD" | "VALU" | "XPCD";

export type EbBalance = {
  name: string;
  balance_amount: EbAmount;
  balance_type: EbBalanceType | string;
  last_change_date_time?: string;
  reference_date?: string;
  last_committed_transaction?: string;
};

export type EbTransactionStatus = "BOOK" | "CNCL" | "HOLD" | "OTHR" | "PDNG" | "RJCT" | "SCHD";

export type EbParty = { name?: string };

export type EbTransaction = {
  entry_reference?: string | null;
  merchant_category_code?: string | null;
  transaction_amount: EbAmount;
  creditor?: EbParty | null;
  creditor_account?: EbAccountIdentification | null;
  debtor?: EbParty | null;
  debtor_account?: EbAccountIdentification | null;
  bank_transaction_code?: { description?: string; code?: string; sub_code?: string } | null;
  credit_debit_indicator: "CRDT" | "DBIT" | string;
  status: EbTransactionStatus | string;
  booking_date?: string | null;
  value_date?: string | null;
  transaction_date?: string | null;
  balance_after_transaction?: EbAmount | null;
  reference_number?: string | null;
  remittance_information?: string[] | null;
  note?: string | null;
  /** "may change if the list of transactions is retrieved again". Never an identity. */
  transaction_id?: string | null;
};

export type EbHalTransactions = {
  transactions: EbTransaction[];
  /** "Null if there are no more pages. Only valid in current session." */
  continuation_key?: string | null;
};

export type EbHalBalances = { balances: EbBalance[] };

export type EbAspsp = {
  name: string;
  country: string;
  logo?: string;
  psu_types?: Array<"personal" | "business">;
  /** Seconds. "For the majority of ASPSPs, this value corresponds to 180 days." */
  maximum_consent_validity: number;
  beta: boolean;
  bic?: string;
  /** "Either all required PSU headers or none of PSU headers are to be provided." */
  required_psu_headers?: string[];
};

export type EbStartAuthorizationRequest = {
  access: { valid_until: string; balances?: boolean; transactions?: boolean };
  aspsp: { name: string; country: string };
  state: string;
  redirect_url: string;
  psu_type?: "personal" | "business";
  language?: string;
};

export type EbStartAuthorizationResponse = { url: string; authorization_id: string; psu_id_hash?: string };

export type EbAuthorizeSessionResponse = {
  session_id: string;
  accounts: EbAccountResource[];
  aspsp: { name: string; country: string };
  psu_type: string;
  access: { valid_until: string };
};

export type EbSessionStatus =
  | "AUTHORIZED" | "CANCELLED" | "CLOSED" | "EXPIRED" | "INVALID" | "PENDING_AUTHORIZATION" | "RETURNED_FROM_BANK" | "REVOKED";

export type EbGetSessionResponse = {
  status: EbSessionStatus | string;
  accounts: string[];
  accounts_data: Array<{ uid: string; identification_hash: string; identification_hashes?: string[] }>;
  aspsp: { name: string; country: string };
  psu_type: string;
  access: { valid_until: string };
  created?: string;
  authorized?: string;
  closed?: string;
};

export type EbApplication = {
  name: string;
  description?: string;
  kid: string;
  environment: "PRODUCTION" | "SANDBOX" | string;
  redirect_urls: string[];
  active: boolean;
  countries?: string[];
  services?: string[];
};

/** "code: Error code, identical to the http response code; error: Text error code". */
export type EbErrorResponse = { message?: string; code?: number; error?: string; detail?: unknown };
