# Reviewer-influence procedural pilot runbook

This run is a procedure test, not a research dataset. Use people who did not
help design the harness. Their case choices must be discarded after the
pilot; retain only procedural problems and improvements.

The preferred pilot surface is the web flow at `/study/reviewer-influence`.
It presents one case at a time, records an initial choice before revealing
post-initial advice, measures elapsed time, and deletes all route choices when
procedural feedback is submitted. An alarm scheduled for link expiry clears
unfinished sessions. The generated file packet remains a fallback
for testing the export format, not the default participant experience.

## Prepare

Choose a pseudonymous label that does not identify the person, then run:

```bash
npm run experiment:reviewer-influence -- prepare --participant pilot-002
```

This creates two directories under `runs/reviewer-influence/pilot-002/`:

- share only `participant/` with the tester;
- keep `coordinator/` private.

The public participant Worker uses `wrangler.participant.jsonc`. It shares the
staging study Durable Object and exposes only the study page, three assets
and the signed participant API. Keep the staging Worker behind Cloudflare
Access for coordinator requests. Use a unique pseudonym for each run.

Deploy the staging Durable Object first. To deploy participant updates from
this checkout, use the local gitignored secret file (keep mode 600):

```bash
npx wrangler deploy --config wrangler.participant.jsonc --secrets-file .wrangler/pilot-staging.env
```

For a web pilot, configure `REVIEWER_STUDY_SECRET` as a deployment secret of at
least 32 bytes and generate an expiring capability link:

```bash
node --env-file=.wrangler/pilot-staging.env --import tsx src/experiments/run-reviewer-influence-experiment.ts invite \
  --participant pilot-002 \
  --base-url https://pgtriage-review-pilot.pgtriage-agent-lab.workers.dev \
  --hours 72
```

Test the link in a fresh browser without owner credentials before inviting anyone.
Keep the admin endpoint behind owner authentication. If Cloudflare Access
protects the entire host, verify participant access separately. Never share
owner credentials. Use a unique label per invitation.

Send only the generated link. The token travels in the URL fragment. The page removes the token from the visible
address after opening and keeps it in that tab's session storage. Do not place
links in public issues, commits, or shared documents.

Confirm that the participant directory contains no coordinator manifest or
sealed advice for `NO_MODEL` and `MODEL_AFTER_INITIAL` cases.

## Message to send

> Could you help me test a set of study instructions? It should take about
> 20–30 minutes. You will review six short synthetic operational cases and
> choose between two defensible actions. I am testing whether the process and
> instructions are understandable, not evaluating your expertise. Your choices will
> be discarded and will not be included in any research results. Please do not
> include your name, employer, or other personal information in your feedback. If
> anything is confusing or information appears too early, stop and note it
> rather than guessing. I will send you a private link.

## Coordinate the run

1. Ask the participant to open only their private link and follow the cases in order.
2. Do not explain the purpose of individual study arms or reveal any assignment.
3. The server records the initial choice before revealing post-initial advice.
4. Never send the coordinator manifest.
5. Do not coach, defend, or interpret the advice.
6. Record procedural incidents separately: premature reveal, confusion,
   overwritten initial response, missing field, timing problem, or coordinator
   intervention.

## Close the pilot

Collect the submitted feedback through the authenticated admin endpoint. Verify
that all six cases could be completed and that `choicesRetained` is false.

```text
GET https://pgtriage-agent-lab-staging.pgtriage-agent-lab.workers.dev/api/reviewer-influence-pilot/admin?participant=pilot-002
```

This endpoint uses the deployment's normal owner authentication. During an
active run it returns progress only. After completion it returns procedural
feedback and `choicesRetained: false`, never the participant's route choices.
Make any procedural corrections, freeze a new study version if necessary, and
run another discarded pilot only if the corrections materially change the
procedure.

Before collecting real observations for a publication, separately settle
ethics/IRB requirements, recruitment and exclusion rules, sample-size rationale,
case order, primary outcome, and repeated-measures analysis.
