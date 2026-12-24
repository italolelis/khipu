# Germany: the rules behind a Work expense (research, December 2026)

Gathered for #56, the verification task of the Work expenses spec (#55, ADR-0037),
before any arithmetic is written. Every rule below was read on 8 December 2026 on a
primary or official source and is quoted with its URL. Anything marked **UNVERIFIED**
was not confirmed against one and must be before code relies on it; this note fills
nothing from memory. The rules are recorded as dated parameters of the German pack in
`src/lib/tax/germany/work-expenses.ts`.

How to read the sources: the statute is `gesetze-im-internet.de`, which carries no
version date (the pack's other research makes the same caveat). The Lohnsteuer-Richtlinien
(LStR) and the Hinweise (H) are the BMF's own Amtliches Lohnsteuer-Handbuch (LStH),
read in its 2026 edition. The BMF letters are read as reproduced in the BMF's own
Amtliches Einkommensteuer-Handbuch (EStH), Anhang 1 V; the letters' own PDFs were not
fetched. A court ruling the handbook cites was NOT read where it is marked so, because
only commercial or secondary copies turned up and those are not used here.

## What the law lets an employee take in full, and what it makes them spread

- **§9 Abs. 1 Satz 3 Nr. 6 EStG** lists "Aufwendungen für Arbeitsmittel, zum Beispiel für
  Werkzeuge und typische Berufskleidung. 2 Nummer 7 bleibt unberührt".
- **§9 Abs. 1 Satz 3 Nr. 7 EStG** lists "Absetzungen für Abnutzung und für
  Substanzverringerung, Sonderabschreibungen nach § 7b und erhöhte Absetzungen. 2 § 6
  Absatz 2 Satz 1 bis 3 ist in Fällen der Anschaffung oder Herstellung von
  Wirtschaftsgütern entsprechend anzuwenden."
  https://www.gesetze-im-internet.de/estg/__9.html
- **§6 Abs. 2 Satz 1 EStG** (the rule Nr. 7 borrows): the cost "kann ... in voller Höhe
  als Betriebsausgaben abgezogen werden, wenn die Anschaffungs- oder Herstellungskosten,
  vermindert um einen darin enthaltenen Vorsteuerbetrag (§ 9b Absatz 1), ... für das
  einzelne Wirtschaftsgut 800 Euro nicht übersteigen." Satz 2 and 3 say a good "ist
  einer selbständigen Nutzung nicht fähig", and so is not a low-value good, if it "nur
  zusammen mit anderen Wirtschaftsgütern ... genutzt werden kann" and the parts are
  "technisch aufeinander abgestimmt". Satz 1 to 3 are the ones Nr. 7 applies.
  https://www.gesetze-im-internet.de/estg/__6.html
- **§7 Abs. 1 EStG** spreads a good that is used for more than a year "in gleichen
  Jahresbeträgen" over its "betriebsgewöhnliche Nutzungsdauer" (Satz 1 and 2), and Satz 4
  reads: "Im Jahr der Anschaffung oder Herstellung des Wirtschaftsguts vermindert sich für
  dieses Jahr der Absetzungsbetrag nach Satz 1 um jeweils ein Zwölftel für jeden vollen
  Monat, der dem Monat der Anschaffung oder Herstellung vorangeht." This confirms the
  spec's monthly pro rata exactly as worded.
  https://www.gesetze-im-internet.de/estg/__7.html

**Verdict: verified** (statute). The employee's low-value rule is §6 Abs. 2 Satz 1 to 3
applied through §9 Abs. 1 Satz 3 Nr. 7 Satz 2, and the spreading rule is §7 Abs. 1.

## Net or gross for the low-value limit

The two sources do not say the same thing, and the pack follows the administrative rule.

- **The statute.** §6 Abs. 2 Satz 1 reduces the cost only by "einen darin enthaltenen
  Vorsteuerbetrag (§ 9b Absatz 1)", and §9b Abs. 1 Satz 1 says input VAT is outside the
  cost only "soweit er bei der Umsatzsteuer abgezogen werden kann"
  (https://www.gesetze-im-internet.de/estg/__9b.html). An employee cannot deduct input
  VAT, so on its words the statute tests the GROSS price.
- **R 9.12 Satz 1 LStR.** "Die Anschaffungs- oder Herstellungskosten von Arbeitsmitteln
  einschl. der Umsatzsteuer können im Jahr der Anschaffung oder Herstellung in voller
  Höhe als Werbungskosten abgesetzt werden, wenn sie ausschl. der Umsatzsteuer für das
  einzelne Arbeitsmittel die Grenze für geringwertige Wirtschaftsgüter ... nicht
  übersteigen." Satz 2: "Höhere Anschaffungs- oder Herstellungskosten sind auf die Kj. der
  voraussichtlichen gesamten Nutzungsdauer des Arbeitsmittels zu verteilen und in jedem
  dieser Jahre anteilig als Werbungskosten zu berücksichtigen."
  https://lsth.bundesfinanzministerium.de/lsth/2026/A-Einkommensteuergesetz/II-Einkommen-2-24b/4-Ueberschuss-d-Einnahmen-ueber-die-Werbungsk-8-9a/Paragraf-9/r-9-12.html

So the LIMIT TEST is on the net amount (ausschl. der Umsatzsteuer), and what is deducted
is the cost "einschl. der Umsatzsteuer", which is what the employee paid. This matches
ADR-0037 ("the threshold test on the net amount, the deduction on the gross amount an
employee actually paid"). It also settles the spec's "undecided band" (a gross amount
between the limit and the limit plus VAT): R 9.12 decides it as below the limit, so the
band need not be withheld.

Two cautions the code must carry. The LStR bind the tax offices; a court applying the
statute's words alone could test the gross price, so an item whose net amount is at or
under the limit and whose gross amount is over it is taken in full on the strength of an
administrative rule, not of the statute. And the sources give no rule for which VAT rate
to use: the ADR's "VAT rate in force on the purchase date" is Khipu's reading of how to
reach the net amount from a receipt, and the receipt itself shows the VAT. The rate in
force on a date was NOT researched here (**UNVERIFIED**).

**Verdict: verified** as the administrative rule (R 9.12 Satz 1), with the
statute/practice difference above recorded.

## The limit: how much, and since when

- **Today: 800 euro**, §6 Abs. 2 Satz 1 EStG as quoted above. §52 Abs. 12 Satz 11 EStG:
  "§ 6 Absatz 2 Satz 1 in der Fassung des Artikels 1 des Gesetzes vom 27. Juni 2017
  (BGBl. I S. 2074) ist erstmals bei Wirtschaftsgütern anzuwenden, die nach dem 31.
  Dezember 2017 angeschafft, hergestellt oder in das Betriebsvermögen eingelegt werden."
  https://www.gesetze-im-internet.de/estg/__52.html
- **Before: 410 euro.** The statute pages state no earlier figure, so the amending bill
  is the source. Bundestag Drucksache 18/12128, the Finanzausschuss's recommendation on
  the bill that became the law of 27 June 2017, amends §6 as follows: "In Absatz 2 Satz 1
  wird die Angabe „410 Euro" durch die Angabe „800 Euro" ersetzt", and lists the change as
  "Anhebung der GWG-Grenze zur Sofortabschreibung geringwertiger Wirtschaftsgüter von 410
  Euro auf 800 Euro".
  https://dserver.bundestag.de/btd/18/121/1812128.pdf
  The LStH 2017 uses the same figure for employees, in the one case H 9.12 spells out (an
  item first used for work after private use): the remaining amount "kann ... in voller
  Höhe als Werbungskosten abgezogen werden, wenn er 410 Euro nicht übersteigt".
  https://lsth.bundesfinanzministerium.de/lsth/2017/A-Einkommensteuergesetz/II-Einkommen/4-Ueberschuss-der-Einnahmen-ueber-die-Werbungskosten/Paragraf-9/h-9-12.html
  The current H 9.12 states the same case with the new limit and its date: "800 € (für
  Anschaffungen nach dem 31.12.2017)".
  https://lsth.bundesfinanzministerium.de/lsth/2026/A-Einkommensteuergesetz/II-Einkommen-2-24b/4-Ueberschuss-d-Einnahmen-ueber-die-Werbungsk-8-9a/Paragraf-9/h-9-12.html
- **What it turns on is the date of purchase**, not the Tax year of the filing: a good
  bought on 31 December 2017 is under 410, one bought on 1 January 2018 under 800.
- **How long the earlier figure had stood is UNVERIFIED.** Nothing read says when 410
  began, so the pack declares it for 2017 only, the one year the sources above put it
  in force, and no earlier year.
- **Whether a later law has since moved 800 is covered only by the statute page as read
  on 8 December 2026**, which says 800. A web search's summary mentioned a proposal to raise a limit
  to 1,000 in a 2021 Bundesrat paper; the paper was not opened, and the current statute text
  is what the pack follows.

**Verdict: verified.** 800 euro for goods acquired after 31 December 2017; 410 euro
before, for 2017 (the earlier history is unverified).

## The one-year useful life for computer hardware and software

- **Source.** BMF letter of 22.02.2022 (BStBl I S. 187, IV C 3 - S 2190/21/10002 :025 -
  2022/0186479), "Nutzungsdauer von Computerhardware und Software zur Dateneingabe und
  -verarbeitung". It "ersetzt das BMF-Schreiben vom 26. Februar 2021 (BStBl I S. 298)", so
  the earlier letter is superseded and is not the citation. The current LStH names the
  2022 letter: "Bei Computerhardware und Software zur Dateneingabe und -verarbeitung kann
  eine betriebsgewöhnliche Nutzungsdauer von einem Jahr zugrunde gelegt werden (> BMF vom
  22.02.2022 - BStBl I S. 187)".
  https://esth.bundesfinanzministerium.de/esth/2024/C-Anhaenge/Anhang-01/V/anhang-1-V.html
- **It is a permission, not a duty.** Rz. 1: "kann ... eine betriebsgewöhnliche
  Nutzungsdauer von einem Jahr zugrunde gelegt werden". The reader may take another life
  (Rz. 1.2 lets the taxpayer "von dieser Annahme auch abweichen"), which fits the spec's
  useful-life override.
- **Scope.** Rz. 2: "Computer, Desktop-Computer, Notebook-Computer, Desktop-Thin-Clients,
  Workstations, Dockingstations, externe Speicher und Datenverarbeitungsgeräte
  (Small-Scale-Server), externe Netzteile sowie Peripheriegeräte". Rz. 3 defines
  Peripheriegeräte by input, storage and output, and its output group names the monitor:
  "'Computer-Bildschirm' oder auch Monitor oder Display", with printers, keyboards, mice,
  webcams, microphones and headsets. **A monitor is in scope.** Rz. 4 says the list of
  hardware is exhaustive but the identification of peripherals is "in enger Anlehnung ...
  ohne dass die Aufzählung abschließend ist". Rz. 5 adds "Betriebs- und Anwendersoftware
  zur Dateneingabe und -verarbeitung", including "nicht technisch physikalische
  Anwendungsprogramme". One condition the pack cannot test: Rz. 4 covers the listed
  hardware (Rz. 3 Nr. 1 to 7) "nur unter der Voraussetzung", set out in Rz. 2, of a
  manufacturer labelling duty under EU Regulation 617/2013; whether a given laptop meets
  it is a fact about the product that Khipu does not hold.
- **It covers employees.** Rz. 1.3: "Die Regelung findet gemäß § 9 Absatz 1 Satz 3 Nummer
  7 Satz 1 EStG auch für Überschusseinkünfte Anwendung." Rz. 7: "Für Wirtschaftsgüter des
  Privatvermögens, die zur Einkünfteerzielung verwendet werden, gilt Rz. 6 ab dem
  Veranlagungszeitraum 2021 entsprechend." So for an employee the first Tax year is
  **2021**. Rz. 6 lets earlier purchases still being written off in 2021 or later be
  moved to the one-year life too: "In Gewinnermittlungen nach dem 31. Dezember 2020 können
  die Grundsätze dieses Schreibens auch auf entsprechende Wirtschaftsgüter angewandt
  werden, die in früheren Wirtschaftsjahren angeschafft oder hergestellt wurden und bei
  denen eine andere als die einjährige Nutzungsdauer zugrunde gelegt wurde." Whether that
  retroactive reading is wanted for a purchase older than 2021 is a decision for the
  reader and is not made here.
- **A one-year life does not follow the monthly pro rata.** Rz. 1.4, added by the 2022
  letter (the 2021 letter has no Rz. 1.1 to 1.4): "Es wird nicht beanstandet, wenn
  abweichend zu § 7 Absatz 1 Satz 4 EStG die Abschreibung im Jahr der Anschaffung oder
  Herstellung in voller Höhe vorgenommen wird." This is a non-objection, not a statute.
  For a computer item with a one-year life the whole cost may be taken in the purchase
  year, with no one-twelfth reduction. This is the one place a source contradicts #55
  (see the end).

**Verdict: verified.** One year, a permission, in force for employees from the
Veranlagungszeitraum 2021, monitors and other peripherals included, taken in full in the
purchase year under Rz. 1.4.

## Minor private use

The sources say less than the spec hoped. What they say, from H 9.12 LStH 2026:

- "Ein privat angeschaffter und in der privaten Wohnung aufgestellter PC kann ein
  Arbeitsmittel sein. Eine private Mitbenutzung ist unschädlich, soweit sie einen
  Nutzungsanteil von etwa 10 % nicht übersteigt. Die Kosten eines gemischt genutzten PC
  sind aufzuteilen." (cited: BFH vom 19.02.2004 - VI R 135/01, BStBl II S. 958)
- "Betreffen Wirtschaftsgüter sowohl den beruflichen als auch den privaten Bereich des
  Arbeitnehmers, ist eine Aufteilung ... nur zulässig, wenn objektive Merkmale und
  Unterlagen eine zutreffende und leicht nachprüfbare Trennung ermöglichen und wenn
  außerdem der berufliche Nutzungsanteil nicht von untergeordneter Bedeutung ist ... Die
  Aufwendungen sind voll abziehbar, wenn die Wirtschaftsgüter ausschl. oder ganz
  überwiegend der Berufsausübung dienen."
- For books: "Bücher und Zeitschriften sind Arbeitsmittel, wenn sichergestellt ist, dass
  die erworbenen Bücher und Zeitschriften ausschl. oder ganz überwiegend beruflichen
  Zwecken dienen."
  https://lsth.bundesfinanzministerium.de/lsth/2026/A-Einkommensteuergesetz/II-Einkommen-2-24b/4-Ueberschuss-d-Einnahmen-ueber-die-Werbungsk-8-9a/Paragraf-9/h-9-12.html

What can be stated: private use of a PC up to "etwa 10 %" does not stop it being a work
item ("unschädlich"). What cannot: **whether the whole cost is then deductible**. The
sentence after the 10 % one says a mixed-use PC's cost is to be split, and "ganz
überwiegend" is given no number. The 10 % is stated for a PC only, not for other kinds.
The BFH ruling the handbook cites could not be read from an official copy (the search
returned no BFH page for it), so it is not relied on, and a secondary summary of it is
not used.

**Verdict: UNVERIFIED** that minor private use counts as full work use. The 10 % figure
for a PC is verified as handbook wording; its consequence for the deductible share is
not. The pack records the figure with no effect attached, and the spec's rule (no default
work share, the reader states it) stands.

## Other facts the same sources settle

- **A Work expense is deducted on what was paid.** R 9.12 Satz 1 above: the cost "einschl.
  der Umsatzsteuer".
- **A sale of the item** is not income: R 9.12 Satz 3, "ein sich eventuell ergebender
  Veräußerungserlös [ist] bei den Einkünften aus nichtselbständiger Arbeit nicht zu
  erfassen." Out of scope here, recorded because it bounds what a Work expense is.
- **An item first used for work after private use** is written off over its whole useful
  life on its full cost, and the part falling before the work use "gilt als abgesetzt"
  (the fiktive AfA), H 9.12 "Wird ein Wirtschaftsgut nach einer Nutzung außerhalb der
  Einkunftsarten als Arbeitsmittel verwendet". The spec does not model it, and a purchase
  Khipu holds is one the reader made for the work, so it is left unmodelled. It is noted
  because a reader who bought an item long before using it for work is outside the spec.
- **Peripherals as low-value goods.** The LStH 2017 H 9.12 said "Die Peripherie-Geräte
  einer PC-Anlage sind regelmäßig keine geringwertigen Wirtschaftsgüter" (citing BFH
  vom 19.2.2004, BStBl II S. 958); the 2026 edition no longer carries that sentence.
  The statute's own test (§6 Abs. 2 Satz 2 and 3, "selbständigen Nutzung") still applies
  through §9 Abs. 1 Satz 3 Nr. 7 Satz 2, and its application to a monitor was not
  researched. It matters little for one-year-life items (the whole cost is taken in the
  purchase year either way under Rz. 1.4 where the reader takes that life), but it is
  **UNVERIFIED** whether a peripheral can be a low-value good in its own right.

## What was NOT researched

- **The useful life of any other kind** (furniture, work clothing's treatment as a
  low-value or spread item, tools, musical instruments). The spec's closed list gives each
  item kind a life "via the pack's table"; only the computer-hardware-and-software life
  is verified here. The other lives would come from the BMF's AfA-Tabelle für allgemein
  verwendbare Anlagegüter, which was not read. They are **UNVERIFIED** and the pack
  declares none.
- **The BFH rulings** the handbook cites (VI R 135/01, VI R 85/87 and the others): not
  read from an official copy.
- **The VAT rate in force on a date**, above.
- **The text of the BMF letters as PDFs on bundesfinanzministerium.de.** The BMF's own
  handbook pages were read instead; a letter page at the BMF's site guessed from memory
  returned 404 and was not pursued.

## Where a source contradicts #55

1. **The monthly pro rata does not apply to a one-year-life computer item.** #55 (user
   story 20 and the Implementation Decisions) says the purchase year is "reduced by one
   twelfth for each full month before the month I bought it". For ordinary items that is
   §7 Abs. 1 Satz 4 and stands. For computer hardware and software taken at the one-year
   life, BMF Rz. 1.4 does not object to the whole cost in the purchase year, so the
   reduction need not apply there.
2. **The "undecided band" can go.** #55 withholds an item whose gross amount lies between
   the limit and the limit plus VAT until net or gross is settled. R 9.12 settles it as
   net, so the band is decided, not withheld.
3. **The letter to cite is 22.02.2022, not 26.02.2021.** #55 says "the BMF letters". The
   2021 letter is superseded, and employees are covered from the Veranlagungszeitraum
   2021.
4. **Minor private use is not settled** (above): a gap, not a contradiction.

Generated with Claude AI — please review before distribution.
