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

## Verify binding generation

Use Node.js, Bash, JDK 17, and the
[OpenAPI Generator CLI 7.28.0 JAR](https://repo.maven.apache.org/maven2/org/openapitools/openapi-generator-cli/7.28.0/openapi-generator-cli-7.28.0.jar).

Export `OPENAPI_GENERATOR_JAR` with the path to the downloaded JAR.
This checkout includes an [offline copy](codegen/scintx.openapi.yaml) of the
[gateway OpenAPI document](https://github.com/eclipse-scintx/scintx/blob/9b540673d9b9d8d069ba841a85b24f0a90b28551/openapi/scintx.openapi.yaml)
under EPL-2.0.

Generate into a temporary directory and compare the output with a fresh run.
The bindings depend on the SDK client runtime. Keep these preview files
outside the package build.

```sh
out=$(mktemp -d)
bash scripts/generate.sh --spec codegen/scintx.openapi.yaml --output-dir "$out"
bash scripts/generate.sh --spec codegen/scintx.openapi.yaml --output-dir "$out" --check
bash tests/codegen/check-models.sh codegen/scintx.openapi.yaml "$out"
```

The last command tests the model checker against the generated output.
The generator verifies [both checksums](codegen/inputs.sha256) and runs the
[configured generator](openapi-generator.json) with the SDK's
[templates](codegen/).

[Eclipse contribution guide](CONTRIBUTING.md) | [EPL-2.0 license](LICENSE)
