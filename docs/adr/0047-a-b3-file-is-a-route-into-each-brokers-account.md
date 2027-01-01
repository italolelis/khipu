# 47. A B3 file is a Route into each broker's account, not a Source

Date: 2026-12-29

Status: Proposed. Settled in a grilling session; nothing is built. It rests on the export
naming the broker on each row, which has not been seen. Real Negociação, Movimentação and
Posição files decide it. Evidence: `docs/research/brazil-open-finance-b3-research.md` § 6.1.

## Context

B3 is Brazil's exchange and securities depository. Its investor site exports a person's
trades and movements across every broker, from November 2019. An Aggregator gives about
twelve months (ADR-0046), too little for a lifetime return or cost basis.

The export describes assets held at brokers the reader may also have connected. Treated
as an institution of its own, B3 would hold a second copy of every share.

## Decision

**B3 is not a Source.** A trade made at XP belongs to XP's investments account, whether
B3's file or the Aggregator delivered it. One file therefore feeds several Sources, and
ADR-0015's spans divide the days on each account: the Route that arrived first keeps its
days and the other fills the rest.

**The file touches only the investments account**, never the broker's cash. On one shared
account it would claim days whose deposits it does not carry.

**A dividend or JCP payment is counted once.** On days the Aggregator covers, its cash
entry is the record. The file supplies payments only for older days, where they enter the
dividend history and change no cash balance.

**Splits in the file are dropped and named** (ADR-0018).

## Considered options

- **B3 as its own Source, with one consolidated depot.** Simpler to import, and right for
  a reader who connects no broker. The first broker connected would then double every
  share held there.
- **B3's investor API.** Licensed to companies, from R$ 500 a month.
- **Broker notes (notas de corretagem).** They carry fees the export lacks, but they are
  PDFs with no confirmed common layout. Deferred.

## Consequences

**If the export does not name the broker on each row, this decision fails** and is
reopened. The broker is not to be guessed.

**The importer assumes one Source per file.** Fanning one file out to several is new, and
the preview has to show it by broker.

**A broker's own Statement and a B3 file are both the Statement Route.** Spans do not
separate two files on one Route, so a broker with its own file adapter needs a rule before
both are accepted.
