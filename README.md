# Eclipse SCINTX TypeScript SDK

Unreleased package scaffold for Node.js 22 or later. The package name is
`@eclipse-scintx/sdk`.

## Project layout

- `package.json` defines the package and `tsconfig.json` configures the compiler.
- The gateway client will live in [client.ts](src/client.ts) and its request and response models in [models.ts](src/models.ts).
- `tests/version.test.mjs` checks the SDK version and npm metadata.
- `tests/package/check-version.mts` imports the installed npm package and checks the expected version passed on the command line.

## Build and test

Build and test the package, then create a local npm archive.

```sh
npm ci
npm test
npm pack
```

[EPL-2.0 license](LICENSE) · [Notices](NOTICE.md)
