# Eclipse SCINTX TypeScript SDK

This package exports `VERSION` for JavaScript and TypeScript
consumers. It requires Node.js 22 or later and an ES module import.

## Build and test

```sh
npm ci
npm test
npm run test:package
npm pack
```

Install the resulting archive with `npm install /path/to/eclipse-scintx-sdk-0.0.1.tgz`.
Import the SDK as `@eclipse-scintx/sdk`. Packing runs the TypeScript compiler.
The package test builds from a clean source copy and checks both JavaScript
and TypeScript consumers, including a project using only Node types.

## Generate the gateway bindings

Use Bash, JDK 17 and the
[OpenAPI Generator CLI 7.28.0 JAR](https://repo.maven.apache.org/maven2/org/openapitools/openapi-generator-cli/7.28.0/openapi-generator-cli-7.28.0.jar).

Set `SCINTX_SPEC` to the gateway's `openapi/scintx.openapi.yaml` and
`OPENAPI_GENERATOR_JAR` to the downloaded JAR. The script verifies
[both checksums](codegen/inputs.sha256), renders the [templates](codegen/)
and checks the model guards against the supplied contract.

```sh
out=$(mktemp -d)
bash scripts/generate.sh --spec "$SCINTX_SPEC" --output-dir "$out"
bash scripts/generate.sh --spec "$SCINTX_SPEC" --output-dir "$out" --check
```

The generated operations depend on the SDK transport and response decoders.
Keep this preview outside `src/` when building the version-only package.

[Eclipse contribution guide](CONTRIBUTING.md) · [EPL-2.0 license](LICENSE)
