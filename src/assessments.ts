// Copyright (c) 2026 Contributors to the Eclipse Foundation
// SPDX-License-Identifier: EPL-2.0
import type { ArtifactInput } from "./artifact.js";
import type { GatewayHttp } from "./gateway-http.js";
import {
  checkCompletionHandler,
  type CompletionOptions,
  type PollWaitOptions,
  type WaitOptions,
} from "./options.js";
import type { PolicyReport, PolicyVerdict } from "./policy.js";
import { checkFetchedPolicy } from "./policy-validation.js";
import { pollSubmission, checkCancellation } from "./polling.js";
import { isTerminalStatus, type Submission } from "./submission.js";
import { readPolicyReport, wait } from "./submissions.js";

/** A terminal snapshot together with the gateway's policy report for it. */
export interface Assessment {
  submission: Submission;
  policyReport: PolicyReport;
  /** Same as `policyReport.policyVerdict`. */
  verdict: PolicyVerdict;
}

export class Assessments {
  /** @internal */
  constructor(private readonly http: GatewayHttp) {}
  /** Create and wait under one deadline. Returns the terminal snapshot. */
  run(artifact: ArtifactInput, options: WaitOptions = {}) {
    return wait(
      this.http,
      async (o) => (await this.http.createSubmission(artifact, o)).snapshot,
      options,
    );
  }
  /** Create, wait and read policy within one deadline, then notify with the assessment. */
  async evaluate(
    artifact: ArtifactInput,
    { onComplete, ...options }: PollWaitOptions & CompletionOptions<Assessment> = {},
  ): Promise<Assessment> {
    checkCompletionHandler(onComplete);
    const assessment = await pollSubmission(
      options,
      async (o) => (await this.http.createSubmission(artifact, o)).snapshot,
      (id, o) => this.http.getSubmission(id, o),
      isTerminalStatus,
      async (submission, o) => {
        const policyReport = await readPolicyReport(this.http, submission.id, o);
        checkFetchedPolicy(submission, policyReport);
        return { submission, policyReport, verdict: policyReport.policyVerdict };
      },
    );
    checkCancellation(options.signal, assessment.submission);
    await onComplete?.(assessment);
    return assessment;
  }
}
