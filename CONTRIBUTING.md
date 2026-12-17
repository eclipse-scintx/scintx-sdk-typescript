# Contributing to the Eclipse SCINTX TypeScript SDK

This SDK follows the contribution rules of the gateway repository. Read
[CONTRIBUTING.md in eclipse-scintx/scintx](https://github.com/eclipse-scintx/scintx/blob/main/CONTRIBUTING.md)
first for the Eclipse Contributor Agreement, AI disclosure, IP due
diligence and pull request review. Report issues in the
[gateway issue tracker](https://github.com/eclipse-scintx/scintx/issues).

## In this repository

- Start source and test files with the following two lines. Use `#` in shell and Python files.
  Keep any shebang first. Preserve generation notices below the header.

  ```text
  // Copyright (c) 2026 Contributors to the Eclipse Foundation
  // SPDX-License-Identifier: EPL-2.0
  ```

- List each dependency and its license in [DEPENDENCIES](DEPENDENCIES)
  in the same change that adds it.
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

## Before contributing or distributing

- Review the generated diff against the pinned gateway document and check
  the source and licensing of any copied content. Review AI-assisted
  changes and disclose the assistance in the commit message.
- Commit the updated `package-lock.json`. Review source URLs and integrity
  hashes, including those for development tools and transitive dependencies
  such as `undici-types`. Use Eclipse Dash and inspect the npm archive for
  unintended dependencies, licenses and notices.
- Record the applicable Eclipse IP reviews and resolve outstanding questions
  with the project before distribution.
