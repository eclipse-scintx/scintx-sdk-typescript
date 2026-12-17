// Copyright (c) 2026 Contributors to the Eclipse Foundation
// SPDX-License-Identifier: EPL-2.0
import { openAsBlob } from "node:fs";
import { basename } from "node:path";
import * as constants from "./constants.js";
import { ProtocolError, type UploadSourceError } from "./errors.js";
import type { SubmissionCreate } from "./generated-models.js";
import { encodeContent } from "./upload-source.js";
import { nonempty, object } from "./wire-model.js";

type Fields = Record<string, unknown>;

/** Requests support SHA-2. A stored artifact can carry a future algorithm. */
export interface Digest<Algorithm extends string = "sha256" | "sha384" | "sha512"> {
  algorithm: Algorithm;
  value: string;
}
export interface PurlArtifact {
  purl: string;
  digest?: never;
  content?: never;
  filename?: never;
  mediaType?: never;
}
export interface DigestArtifact {
  digest: Digest;
  purl?: never;
  content?: never;
  filename?: never;
  mediaType?: never;
}
export interface ContentArtifact {
  content: Blob | Uint8Array | ReadableStream<Uint8Array> | NodeByteStream;
  filename?: string;
  mediaType?: string;
  purl?: never;
  digest?: never;
}
export type ArtifactInput = PurlArtifact | DigestArtifact | ContentArtifact;

/** Structural type for a binary Node Readable, including fs.ReadStream. */
export interface NodeByteStream extends AsyncIterable<Uint8Array> {
  read(size?: number): Uint8Array | null;
  pause(): this;
}
export interface ContentMetadata extends Fields {
  sha256: string;
  sizeBytes: number;
  filename?: string;
  mediaType?: string;
}
export interface Artifact extends Fields {
  purl?: string;
  submittedPurl?: string;
  digest?: Digest<string>;
  contentMeta?: ContentMetadata;
}

const lengths = {
  sha256: constants.SHA256_HEX_LENGTH,
  sha384: constants.SHA384_HEX_LENGTH,
  sha512: constants.SHA512_HEX_LENGTH,
};
const algorithms = Object.keys(lengths) as (keyof typeof lengths)[];
const contentHash = new RegExp("^[0-9a-f]{" + constants.SHA256_HEX_LENGTH + "}$", "i");

export const artifacts = {
  /** A bare or algorithm-prefixed (`sha256:…`) SHA-256, SHA-384 or SHA-512 hex digest. */
  fromHex(text: string): DigestArtifact {
    const value = text.trim().toLowerCase();
    const colon = value.lastIndexOf(":");
    const digits = colon < 0 ? value : value.slice(colon + 1);
    const algorithm = algorithms.find((name) => lengths[name] === digits.length);
    if (
      !algorithm ||
      !/^[0-9a-f]+$/.test(digits) ||
      (colon >= 0 && value.slice(0, colon) !== algorithm)
    )
      throw new TypeError("Expected a SHA-256, SHA-384 or SHA-512 hexadecimal digest");
    return { digest: { algorithm, value: digits } };
  },
  async fromFile(
    path: string,
    mediaType: string = constants.DEFAULT_MEDIA_TYPE,
  ): Promise<ContentArtifact> {
    return {
      content: await openAsBlob(path),
      filename: basename(path),
      mediaType,
    };
  },
};

interface EncodedArtifact {
  body: NonNullable<RequestInit["body"]>;
  contentType?: string;
  closeUpload?: () => Promise<void>;
  sourceFailure?: (error: unknown) => UploadSourceError | undefined;
}

function jsonArtifact(artifact: SubmissionCreate["artifact"]): EncodedArtifact {
  return {
    body: JSON.stringify({ artifact } satisfies SubmissionCreate),
    contentType: constants.JSON_MEDIA_TYPE,
  };
}

function encodeDigest(input: Digest): EncodedArtifact {
  const { algorithm, value } = input;
  if (
    Object.keys(input).length !== 2 ||
    !Object.hasOwn(input, "algorithm") ||
    !Object.hasOwn(input, "value") ||
    typeof algorithm !== "string" ||
    !Object.hasOwn(lengths, algorithm) ||
    typeof value !== "string" ||
    value.length !== lengths[algorithm] ||
    !/^[\da-f]+$/i.test(value)
  )
    throw new TypeError("Expected a SHA-256, SHA-384 or SHA-512 hexadecimal digest");
  return jsonArtifact({ digest: { algorithm, value } });
}

export function encodeArtifact(input: ArtifactInput): EncodedArtifact {
  if (!object(input))
    throw new TypeError("Expected a PURL, digest or content artifact");
  const fields = Object.keys(input);
  if (fields.length === 1 && fields[0] === "purl" && nonempty(input.purl))
    return jsonArtifact({ purl: input.purl });
  if (fields.length === 1 && fields[0] === "digest" && object(input.digest))
    return encodeDigest(input.digest);
  if (
    fields.includes("content") &&
    fields.every((k) => ["content", "filename", "mediaType"].includes(k))
  )
    return encodeContent(input);
  throw new TypeError("Expected exactly one artifact input: purl, digest or content");
}

/** Validate every response artifact, including those nested in policy and evidence. */
export function checkArtifact({ purl, submittedPurl, digest, contentMeta }: Artifact) {
  const selectors = [purl, digest, contentMeta].filter((v) => v !== undefined);
  if (selectors.length !== 1 || (submittedPurl !== undefined && purl === undefined))
    throw new ProtocolError("Invalid artifact selector");
  if (purl !== undefined && !/^pkg:\/*[a-z][a-z0-9.-]*\/.+/i.test(purl))
    throw new ProtocolError("Invalid artifact PURL");
  if (digest) {
    const { algorithm, value } = digest;
    if (
      !nonempty(algorithm) ||
      !/^[\da-f]+$/i.test(value) ||
      (Object.hasOwn(lengths, algorithm) &&
        value.length !== lengths[algorithm as keyof typeof lengths])
    )
      throw new ProtocolError("Invalid artifact digest");
  }
  if (
    contentMeta &&
    (contentMeta.sizeBytes < 1 || !contentHash.test(contentMeta.sha256))
  )
    throw new ProtocolError("Invalid artifact content metadata");
}
