# Import two local review reports

Prepare the review in DOSAI and approve the exact patch and assignments in the
native dialog. Each handoff shows the ID that its reviewer must return. Keep the
IDs and report file local.

Create one plain text file ending in `.dosai-review`. It contains exactly five
lines. Separate each field with a literal tab and replace the placeholder values
with the approved candidate SHA, patch digest and matching handoff IDs.

```text
DOSAI-REVIEW-REPORTS/1
candidate	<CANDIDATE_COMMIT_SHA>
patch-sha256	<PATCH_SHA_256>
correctness	<CORRECTNESS_HANDOFF_ID>	No findings	0
test-coverage	<TEST_COVERAGE_HANDOFF_ID>	Incomplete	2
```

Use the exact verdict `No findings`, `Findings`, or `Incomplete` and a whole
number from 0 through 99. `No findings` requires 0. `Findings` requires a
positive count. Include only the fields above. The file may be up to 1,024 bytes.

While both reports are outstanding, click **Import both reports** and select the
file in the native picker. DOSAI checks both records against the active approved
review before recording either. The saved outcomes are marked **Operator
recorded**. Use **Stop review**, then quit and reopen DOSAI to see the read-only
results. The file stays where you selected it. You can remove it after intake if
you no longer need it. DOSAI restores the review from its local result store.

For a review with one result recorded already, use the existing form for the
remaining report. Each new review issues fresh handoff IDs.

## Run the offline fixture round trip

From the repository root with Node 24.18.0 selected, run:

```sh
"$HOME/.local/bin/codex-heavy" node --test tests/review/offline-review-roundtrip.test.mjs
```

The test uses simulated dialog responses and the shipping preload, intake and
SQLite code. Each fixture gets its lane and handoff ID from the approved sample
review. It generates a private report file with fixed synthetic outcomes. The
test rejects swapped handoff IDs, then imports the correct file. It checks both
exact outcomes after Stop and reopening the local store with the report files
removed. The fixture generator is outside the shipping app.

## Import a completed Gemma synthetic review

In **Gemma synthetic review**, choose **Import Gemma receipt** and select the
standalone pilot's `result.json` using the local file picker. The dashboard
accepts the completed first-or-zero plan from the v3 pilot and shows the
missing empty-input test as one coverage finding. It labels the source as
an unsigned synthetic receipt. The result has its own local journal and
provides no candidate, assignment, or approval for the two-agent patch
review.

The app saves the finding count and receipt fingerprint. Importing the same
receipt again leaves the saved entry intact. Stop cancels a pending receipt
selection and preserves the result if it was already saved. Quit and reopen
the app to view the saved result even if the selected file has been removed.

Offline QA on the built Electron dashboard used an isolated profile,
the production application protocol, and simulated local dialogs. It
imported the completed M1 receipt, stopped the sample handoff, removed
the QA input copy, and verified the finding and Stopped after a process
relaunch. The patch review had zero reports. QA issued zero model requests.
