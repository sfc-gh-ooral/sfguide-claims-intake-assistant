# Build guide: Claims Intake and Triage Assistant

How this pack is put together, how its checks and scores are defined, and how to adapt it to your own claims documents with Cortex Code (CoCo). To install and run it, see the [README](README.md). The synthetic documents and their planted stories are described in [data/README.md](data/README.md).

## Outcome and users

First notice of loss arrives as emails, forms, estimates, police reports, medical bills, and photos. Someone has to read each one, key the fields, check coverage, and decide who handles the claim. This pack does the reading and the first pass in Snowflake, and leaves the decision with a person.

| User | Screen | Decision they make in the app |
|---|---|---|
| Intake specialist | Intake inbox | Which documents need a field corrected before the claim moves on |
| Adjuster | Claim file, Ask the claims file | Whether the coverage check and summary hold up, and what to ask for next |
| Claims supervisor | Triage board | Whether to accept the suggested tier and adjuster, or route the claim differently |

## Architecture

```mermaid
flowchart LR
  subgraph sf [Snowflake: CLAIMS_INTAKE_DEMO.CLAIMS]
    repo[CLAIMS_REPO Git repository] --> seed[CLAIMS_SEED stage] --> ref[POLICIES, CLAIMS, DOCUMENTS, CLAIM_NOTES, ADJUSTERS, LOSS_HISTORY, CLOSED_CLAIMS]
    repo --> docs[CLAIM_DOCS stage with directory table]
    docs --> stream[CLAIM_DOCS_STREAM] --> task[PROCESS_DOCS_TASK]
    task --> proc[PROCESS_NEW_DOCUMENTS]
    proc --> parsed[DOC_PARSED, DOC_FIELDS, PHOTO_ASSESSMENTS]
    parsed --> facts[CLAIM_FACTS and CLAIM_FACT_SHEET views]
    ref --> facts
    facts --> triage[CLAIM_TRIAGE: summary, tier, suggested adjuster]
    parsed --> chunks[CLAIM_FILE_CHUNKS] --> search[CLAIM_FILE_SEARCH Cortex Search]
    actions[APP.CLAIM_ACTIONS]
  end
  subgraph appLayer [App]
    mock[lib/mock-data.ts: captured responses]
    live[lib/live-data.ts via app/api as CLAIMS_INTAKE_DEMO_ROLE]
  end
  live --> parsed
  live --> facts
  live --> triage
  live --> search
  live --> actions
```

| Snowflake capability | Where it's used |
|---|---|
| Stage, directory table, stream, task | New files on `CLAIM_DOCS` queue through `CLAIM_DOCS_STREAM`; `PROCESS_DOCS_TASK` runs every 5 minutes only when the stream has data |
| `AI_PARSE_DOCUMENT` | OCR and layout text for every PDF |
| `AI_CLASSIFY` | Document type from parsed text; confirms images are damage photos; picks the handling tier |
| `AI_EXTRACT` | Fields per document type from `EXTRACTION_SCHEMAS`, with a score per field and a table schema for estimate line items |
| `AI_COMPLETE` | Damage descriptions from images, and the adjuster summary |
| SQL views | Coverage check in `CLAIM_FACTS`; routing in `ADJUSTER_LOAD` and `TIER_SKILLS` |
| Cortex Search | `CLAIM_FILE_SEARCH` over parsed documents, photo assessments, and notes, filtered by `claim_id` |
| Least-privilege role | Everything after Part 1 of setup runs as `CLAIMS_INTAKE_DEMO_ROLE`; adjuster decisions go to `APP.CLAIM_ACTIONS` |

**Rules in SQL, language in AI.** Coverage, deductible, days since inception, estimate arithmetic, medical totals, police-report lag, and prior losses are computed in `CLAIM_FACTS`, not by a model. `CLAIM_FACT_SHEET` turns them into one paragraph that is the only input to the tier and summary, so every statement in the summary traces to a SQL fact.

**Confidence covers identifying fields only.** The lowest `AI_EXTRACT` score per document excludes generative fields (`loss_description`, `narrative`, `other_party`). Estimates use a table schema, which returns no scores.

**Routing is a suggestion.** Each tier maps to adjuster skills in `TIER_SKILLS`; qualified adjusters are ordered by `open_claims / capacity` and assigned in rotation. A person accepts it or routes the claim elsewhere, and either action is recorded.

**Ask is scoped to one claim.** Cortex Search filters on `claim_id`, so answers cite only that claim's documents and notes.

## KPIs

| KPI | Definition | Formula | Source | Screen | On the synthetic data |
|---|---|---|---|---|---|
| Lowest field confidence | The weakest score among a document's identifying fields | `MIN(score)` excluding generative fields | `DOC_FIELDS.min_score` | Intake inbox, Claim file | — |
| Needs review | Documents whose lowest field confidence is below 0.8 | `min_score < 0.8` | `DOC_FIELDS` via `lib/live-data.ts` | Intake inbox | — |
| Classification agreement | Share of parsed documents whose AI type matches the generator's label | `COUNT_IF(doc_type = labeled_doc_type) / COUNT(*)` | `DOC_PARSED`, `DOCUMENTS` | Intake inbox | — |
| Days since inception | Days from policy inception to the loss | `DATEDIFF('day', inception_date, loss_date)` | `CLAIM_FACTS` | Claim file | CLM-24003: theft 2 days after the policy was bound, 3 prior losses (SIU story) |
| Deductible | Deductible for the coverage part the loss falls under | Glass with `full_glass` → 0; comprehensive or theft → `comprehensive_deductible`; else `collision_deductible` | `CLAIM_FACTS` | Claim file | CLM-24004: $0 on a $412 windshield estimate (fast-track story) |
| Medical total vs. med pay | Sum of billed amounts across medical bills, in service-date order | `SUM(total_billed)` against `med_pay_limit` | `CLAIM_FACTS` | Claim file | CLM-24005: bills climb past the $10,000 med pay limit (complex story) |
| Estimate mismatch | Estimate total differs from its line items by more than $1 | `ABS(estimate_total − estimate_line_sum) > 1` | `CLAIM_FACTS.estimate_mismatch` | Claim file, Triage board | CLM-24008: total $1,250 above line items |
| Adjuster load | Open claims over capacity | `(open_claims + routed claims) / capacity` | `ADJUSTER_LOAD` | Triage board | — |
| Cycle time by tier | Average days from report to close, by month and tier | `AVG(DATEDIFF('day', reported_date, closed_date))` | `CLOSED_CLAIMS` | Triage board | — |

Dashes mean the value isn't a planted story; read it in the app. Tiers come from `AI_CLASSIFY` with label descriptions, so they are suggestions; on our run CLM-24008 landed in Standard.

## Build it with CoCo

Open the cloned repository in Cortex Code and work through these phases. Each ends with a check.

1. **Understand the pack.** "Walk me through `PROCESS_NEW_DOCUMENTS`, `EXTRACTION_SCHEMAS`, and `CLAIM_FACTS`: what each AI function does, which fields it extracts, and which screen reads each output."
   Done when you can say where each check on the claim file comes from.
2. **Deploy it as-is.** Follow the README's Live mode steps, then: "Open the four story claims in Live mode and compare the tier, flags, and summary with Sample mode."
   Done when the setup check queries show the four stories with the flags in the KPI table.
3. **Map your data.** "Using the Map your data table in BUILD-GUIDE.md, create read-only views over my policy, claim, adjuster, and loss-history tables with the pack's column names, and point the stage at 20 of my FNOL documents."
   Done when `CLAIM_FACTS` returns one row per claim with a coverage part and deductible.
4. **Adapt extraction.** "Propose `EXTRACTION_SCHEMAS` entries for my document types from these samples, run them, and show me the fields and scores before changing anything."
   Done when the identifying fields on your documents score at or above the review threshold you choose.
5. **Adapt triage.** "Rewrite the tier descriptions and `TIER_SKILLS` to match our routing guidelines, and show where the AI tier disagrees with past decisions in `APP.CLAIM_ACTIONS`."
   Done when disagreements are explained and a supervisor signs off on the descriptions.
6. **Validate.** Run the checks below before anyone relies on it.

## Map your data

| Pack table.column | Meaning | Your source | Notes |
|---|---|---|---|
| `POLICIES.policy_number`, `inception_date`, `expiration_date` | Policy and term | | Active-on-loss-date and days since inception |
| `POLICIES.collision_deductible`, `comprehensive_deductible`, `full_glass` | Physical damage terms | | Drive the deductible rule |
| `POLICIES.bi_limit_per_person`, `med_pay_limit`, `pd_limit` | Liability and med pay limits | | Compared with medical totals |
| `CLAIMS.claim_id`, `policy_number`, `loss_type`, `loss_date`, `reported_date`, `status`, `assigned_adjuster` | Claim header | | `loss_type` values set the coverage part |
| `DOCUMENTS.doc_id`, `claim_id`, `file_name`, `received_at`, `source` | Intake manifest | | Links each staged file to a claim |
| `LOSS_HISTORY.policy_number`, `loss_date`, `prior_carrier`, `loss_type`, `paid_amount` | Prior losses from a loss-history report | | Counted as prior losses |
| `ADJUSTERS.adjuster_id`, `skills`, `capacity`, `open_claims` | Adjuster roster | | Skills must match `TIER_SKILLS` |
| `CLOSED_CLAIMS.tier`, `reported_date`, `closed_date` | Closed claims | | Only cycle time uses it |

## Validate

- **Reconcile extraction.** Key 20 documents by hand and compare field by field with `DOC_FIELDS`, then set the review threshold from what you see.
- **Check the rules.** For a set of claims with known outcomes, confirm the coverage part, deductible, and flags in `CLAIM_FACTS` match how your adjusters would rule.
- **Check access.** Confirm the app's role reads only the claims schema and writes only to `APP.CLAIM_ACTIONS`, and decide whether adjusters need row-level separation.
- **Review the limitations.** Read the README's Known limitations, especially that tiers and routing are suggestions and the search index lags by up to an hour.
