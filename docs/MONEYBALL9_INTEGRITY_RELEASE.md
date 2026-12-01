# OMEGA publication and private results adapters

This PR is a bounded integrity release, not a calibrated predictive upgrade.
No private league identifiers or results belong in this repository.

## Producer

Forecast and Role are critical. A failure prevents the publishing commit.
Optional context/baseline failures are retained as historical artifacts but
not staged as new outputs; the new receipt marks PARTIAL. The producer receipt
links the exact compressed source, forecast and role using hashes, source
cutoff, target week, run ID, attempt and input commit. The input commit is
not the output publication commit. Hashes prove bundle consistency, not a
signature or independent certification of NFL data completeness.

After review/merge, run the existing feed workflow on main and inspect logs,
receipt and output commit. Existing pre-receipt files are not retroactively
certified. The consumer must not mark a stale previous receipt as current.

## Private Apps Script

The installed private OMEGA Code.gs is intentionally absent. Do not replace
it with the public legacy extension. Back it up; add the two independent
.gs adapters to the same project. After a successful production publish,
run probarReciboMoneyball9. It does not write sheets. Wire mb9FetchPublication_
into the private OMEGA pre-write gate, using the already verified decoded
forecast and role; retain the current private rollback and schedule checks.
No production consumer integration is claimed by this PR.

To retrieve a previous completed week, call mb9ReadLeagueWeek_(leagueId,week,
closureEvidence) in the private script, or mb9ArchiveLeagueWeek_(leagueId,
folderId,week,closureEvidence) with an explicitly verified private folder.
Create a small private wrapper with those arguments; do not commit it.
The closure record is an assertion by the caller, not a proof inferred from
NFL rollover. The adapter saves a versioned JSON and checks its content.
Standings may lag completed matchups; do not silently overwrite official
record/PF. Missing individual points stay null. The explicit week is limited
to the 14-game regular fantasy season. The private document/dashboard hook
still needs deployment and live validation.

Python moneyball8_results.py supplies equivalent snapshot and reconciliation
functions, explicit exact-key scoring components, immutable local archive
creation outside the repo. Actual scoring depends on verified league settings
and complete official component mapping, including K/DEF and bonuses.

## Rollback

Leave main and the installed script unchanged until CI passes and a live
publication succeeds. Revert the merge commit if production fails; retain
all historical files and the prior valid private checkpoint.

## Candidate matrix and catalog

The existing exact nine-slot optimizer now supports locked bench IDs. The new waiver matrix compares all explicit cuts, no move and optional two-add combinations on supplied weekly projections. It reports missing-slot coverage separately from point deltas. The catalog adapter requires dated independent NFL identity/status evidence; it adds all 32 DST entries and never infers claimability from ownership. Neither module is wired to the private script or populated with live inputs by this PR.
