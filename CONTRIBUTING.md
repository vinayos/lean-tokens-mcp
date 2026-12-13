# Contributing

Bug reports, documentation improvements, and focused pull requests are welcome.
Contributions are distributed under the project's [MIT license](./LICENSE).

## Submit changes

Open a pull request from a branch or fork targeting `main`. Direct pushes to
`main` are blocked. Every pull request needs approval from `@vinayos`, the
repository's [code owner](./.github/CODEOWNERS). Changes pushed after approval
need a fresh review. The rule has no bypass: GitHub does not let authors approve
their own pull requests, so another contributor must open changes that
`@vinayos` needs to approve.

## Develop and test

Use Node.js 20 or newer (a currently supported LTS release is recommended) and npm.
Fork the repository for a pull request, then clone your fork:

```sh
git clone https://github.com/YOUR-USERNAME/lean-tokens-mcp.git
cd lean-tokens-mcp
npm ci
npm test
npm run pack:check
```

There is no build step. To connect your checkout to an MCP client, follow the
[quick start](./README.md#quick-start-from-source).

Keep changes scoped, add focused tests for behavior changes, and update related
documentation. Tests use Node's built-in test runner and isolate metrics in
temporary home directories. CI tests Windows, macOS, and Linux.

For a bug report, include your OS, Node version, MCP client/version, sanitized
inputs, expected behavior, and actual output. Do not include credentials,
proprietary code, private logs, or metrics containing sensitive file paths.

## Maintainer release checklist

Publishing requires rights to the `@vinay-projects` npm scope and the GitHub
repository. Making source public does not automatically publish an npm package.

1. Confirm that the repository URL, license, package name, version, and lockfile
   are correct. Run `npm ci`, `npm test`, and `npm run pack:check`.
2. For the first npm release, an authorized maintainer must authenticate with
   `npm login` and run `npm publish --access public`. Review the package contents
   before publishing; a published name/version cannot be reused.
3. In the npm package settings, configure a GitHub Actions trusted publisher:
   owner `vinayos`, repository `lean-tokens-mcp`, workflow filename `release.yml`.
   Allow direct `npm publish`. The workflow uses GitHub-hosted runners, Node 24,
   and OIDC (`id-token: write`); it does not use an `NPM_TOKEN` secret.
   See [npm trusted publishing](https://docs.npmjs.com/trusted-publishers/).
4. For subsequent releases, have a contributor bump the version on a separate
   branch with `npm version patch --no-git-tag-version` (or `minor` or `major`),
   then commit the manifest and lockfile and open a pull request. Once
   `@vinayos` has approved the pull request and it has merged, tag the merged
   commit on `main`, using its SHA and the version in the manifest:

   ```sh
   git switch main
   git pull --ff-only
   git tag vX.Y.Z MERGED_COMMIT_SHA
   git push origin vX.Y.Z
   ```

The [release workflow](./.github/workflows/release.yml) rejects tags that do not
match the package version, runs tests, publishes to npm, then creates a GitHub
Release with a package archive. Do not push a release tag for a version already
published manually: npm will reject the duplicate. For the first manually
published version, create its GitHub Release separately if needed.

GitHub Packages is not a release target. Users should not need registry
credentials to install the public npm package. Never commit npm tokens or
credentials. After the first release, update the README's availability note and
verify the documented `npx` command from a clean environment.
