# Contributing to the Eclipse SCINTX TypeScript SDK

This SDK follows the contribution rules of the gateway repository. Read
[CONTRIBUTING.md in eclipse-scintx/scintx](https://github.com/eclipse-scintx/scintx/blob/main/CONTRIBUTING.md)
first: it covers the Eclipse Contributor Agreement, AI disclosure, IP due
diligence and pull request review. Report issues in the
[gateway issue tracker](https://github.com/eclipse-scintx/scintx/issues).

## In this repository

- Start source and test files with the following two lines. Use `#` in shell and Python files.
  Keep any shebang first. Preserve generation notices below the header.

  ```text
  // Copyright (c) 2026 Contributors to the Eclipse Foundation
  // SPDX-License-Identifier: EPL-2.0
  ```

- List each dependency and its license in [DEPENDENCIES](DEPENDENCIES) in the
  same change that adds it to `package.json`, and commit the updated
  `package-lock.json`.
- Keep each commit focused, with a short imperative
  [Conventional Commit](https://www.conventionalcommits.org/) subject.
- Sign off every commit (`git commit -s`) and sign commits that target `main`
  (`-S`).
- Update [CHANGELOG.md](CHANGELOG.md), the README and the tests when the
  public API changes.

## Local checks

```sh
npm ci
npm test
npm run test:package
```

## Dependency and contribution review

Check the resolved versions, source URLs and integrity hashes in
[`package-lock.json`](package-lock.json). The TypeScript compiler and Node
type declarations are development dependencies. The Node declarations
also pull in `undici-types`. Check the published tarball separately for
unintended dependencies, license files and notices.

The [generator pins](codegen/inputs.sha256) identify the CLI and the gateway
contract. Review the templates and generated diff together when either pin
changes. Include direct and transitive dependencies in Eclipse Dash review
and record any outstanding project content, IP or contributor checks before
release.
