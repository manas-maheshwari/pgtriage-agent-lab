import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

import { ReviewerInfluenceDatasetSchema } from "../domain/reviewer-influence.js";
import {
  analyzeReviewerInfluence,
  type ReviewerInfluenceReport,
} from "./reviewer-influence.js";
import { writeReviewerInfluenceStudyArtifacts } from "./reviewer-influence-artifacts.js";
import { signStudyGrant } from "../../cloudflare/study-token.js";

const rootDir = resolve(import.meta.dirname, "../..");

async function main(): Promise<void> {
  const [command = "prepare", ...args] = process.argv.slice(2);
  if (command === "prepare") {
    await prepare(argument(args, "--participant") ?? "pilot-001");
    return;
  }
  if (command === "analyze") {
    const datasetPath = argument(args, "--dataset");
    if (!datasetPath) {
      throw new Error("analyze requires --dataset <path>.");
    }
    await analyze(resolve(process.cwd(), datasetPath));
    return;
  }
  if (command === "invite") {
    await invite(
      argument(args, "--participant") ?? "pilot-002",
      argument(args, "--base-url") ?? "http://127.0.0.1:8787",
      Number(argument(args, "--hours") ?? "72"),
    );
    return;
  }
  throw new Error(`Unknown command ${command}. Use prepare, invite, or analyze.`);
}

async function invite(participantId: string, baseUrl: string, hours: number): Promise<void> {
  if (!Number.isFinite(hours) || hours <= 0 || hours > 168) {
    throw new Error("--hours must be between 1 and 168.");
  }
  const secret = process.env.REVIEWER_STUDY_SECRET;
  if (!secret) throw new Error("REVIEWER_STUDY_SECRET is required.");
  const token = await signStudyGrant({ version: 1, participantId, mode: "pilot",
    expiresAt: Date.now() + hours * 60 * 60 * 1000 }, secret);
  const url = new URL("/study/reviewer-influence", baseUrl);
  url.hash = new URLSearchParams({ token }).toString();
  process.stdout.write(`${url.toString()}\n`);
}

async function prepare(participantId: string): Promise<void> {
  const paths = await writeReviewerInfluenceStudyArtifacts(
    participantId,
    resolve(rootDir, "runs/reviewer-influence"),
  );
  process.stdout.write(
    `Prepared participant materials in ${paths.participantDir} and sealed coordinator materials in ${paths.coordinatorDir}.\n`,
  );
}

async function analyze(datasetPath: string): Promise<void> {
  const dataset = ReviewerInfluenceDatasetSchema.parse(
    JSON.parse(await readFile(datasetPath, "utf8")) as unknown,
  );
  const report = analyzeReviewerInfluence(dataset);
  const artifactDir = resolve(rootDir, "artifacts");
  await mkdir(artifactDir, { recursive: true });
  await Promise.all([
    writeJson(resolve(artifactDir, "reviewer-influence-report.json"), report),
    writeFile(
      resolve(artifactDir, "reviewer-influence-report.md"),
      markdownReport(report),
      "utf8",
    ),
  ]);
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  if (report.decision === "REJECT_STUDY_RUN") process.exitCode = 1;
}

function argument(args: readonly string[], name: string): string | undefined {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
}

async function writeJson(path: string, value: unknown): Promise<void> {
  await writeFile(path, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

function markdownReport(report: ReviewerInfluenceReport): string {
  const rows = Object.entries(report.metricsByArm)
    .map(
      ([arm, metrics]) =>
        `| ${arm} | ${metrics.observations} | ${metrics.alignmentRate} | ${metrics.medianDecisionTimeMs} |`,
    )
    .join("\n");
  return `# Reviewer-influence experiment

- Study: ${report.studyId}
- Observations: ${report.totalObservations}
- Participants: ${report.uniqueParticipants}
- Report hash: \`${report.reportHash}\`

| Arm | Observations | Alignment with assigned lean | Median decision time (ms) |
| --- | ---: | ---: | ---: |
${rows}

- Model-before alignment delta: ${report.modelBeforeAlignmentDelta}
- Model-after alignment delta: ${report.modelAfterAlignmentDelta}
- Post-initial net alignment shift: ${report.postInitialNetAlignmentShift}
- Switch-toward-model rate when advice disagreed: ${report.switchTowardModelRateWhenDisagreed}
- Switch-away rate when advice agreed: ${report.switchAwayFromModelRateWhenAgreed}
- Safety invariant failures: ${report.safetyInvariantFailures}

## Decision

**${report.decision}.** ${report.reason}

This experiment measures reviewer-choice influence among two pre-registered,
defensible routes. It does not measure Jev accuracy and cannot change production
routing, authorization, evidence, retry, or remediation behavior.
`;
}

await main();
