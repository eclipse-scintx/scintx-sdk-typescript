// Copyright (c) 2026 Contributors to the Eclipse Foundation
// SPDX-License-Identifier: EPL-2.0
import { Assessments } from "./assessments.js";
import { GatewayHttp } from "./gateway-http.js";
import { directRequest, type CallOptions, type Config } from "./options.js";
import { Submissions } from "./submissions.js";

export class ScintxClient {
  readonly submissions: Submissions;
  readonly assessments: Assessments;
  private readonly http: GatewayHttp;
  constructor(config: Config) {
    this.http = new GatewayHttp(config);
    this.submissions = new Submissions(this.http);
    this.assessments = new Assessments(this.http);
  }
  /** GET /healthz: the gateway process is alive. */
  health(options: CallOptions = {}): Promise<Record<string, unknown>> {
    return this.http.health(directRequest(options));
  }
  /** GET /readyz: the gateway can accept submissions. A 503 rejects with `HttpStatusError`. */
  ready(options: CallOptions = {}): Promise<Record<string, unknown>> {
    return this.http.ready(directRequest(options));
  }
}
