# GitHub Actions
This repository contains several GitHub Actions to help organize git repositories.

## delay
### Usage

    - uses: MintPlayer/github-actions/delay@main
      with:
        milliseconds: '1000'

## cherry-pick-action
### Usage

    - uses: MintPlayer/github-actions/cherry-pick@main
      with:
        milliseconds: '1000'


## compile-ts-action
The TypeScript → single `index.js` pipeline every node action in this org needs, as one
composite action. Callers supply where and what, never how.

Two modes, one code path. They differ only in the last step, so a green `verify` on a pull
request is real evidence that the later `push` produces the same bytes:

| mode | behaviour |
|---|---|
| `verify` | rebuild, and fail if the committed bundle differs. For pull requests. |
| `push` | rebuild, commit the bundle, push, and move the tags consumers pin. |

### Usage — verify on a pull request

    - uses: MintPlayer/github-actions/compile-ts-action@main
      with:
        working-directory: apps/CodeCoverage/action
        node-version: 20.x
        mode: verify

### Usage — publish on a push to the default branch

    - uses: actions/checkout@v4
      with:
        fetch-depth: 0
        fetch-tags: true

    - uses: MintPlayer/github-actions/compile-ts-action@main
      with:
        working-directory: apps/CodeCoverage/action
        mode: push
        commit-message: 'build: repack the coverage-upload bundle'
        major-tag: coverage-upload-v1
        version-tag-from: apps/CodeCoverage/action/package.json
        version-tag-prefix: coverage-upload-v

The job needs `permissions: contents: write` in `push` mode.

### Inputs

| Input | Default | Notes |
|---|---|---|
| `working-directory` | `.` | Directory holding the action package (its own `package.json` and lockfile). |
| `output-dir` | `dist` | Bundle directory, relative to `working-directory`. |
| `node-version` | `20.x` | Used to build. Should match the action's `runs.using` runtime. |
| `install-command` | `npm ci` | `npm ci` enforces the lockfile; `npm install` does not. |
| `test-command` | `npm test` | Runs **before** the build, so a failing suite cannot produce a published bundle. Empty string skips it — explicitly. |
| `build-command` | `npm run build` | Must write the bundle into `output-dir`. |
| `mode` | `verify` | `verify` or `push`. |
| `commit-message` | `build: repack the action bundle` | `push` mode only. |
| `major-tag` | — | Moving tag force-updated to the commit just pushed, e.g. `coverage-upload-v1`. This is what consumers pin. Empty means do not tag. |
| `version-tag-from` | — | `package.json` whose `version` mints an immutable tag. Relative to the **repository root**, not to `working-directory`. |
| `version-tag-prefix` | `v` | e.g. `coverage-upload-v` → `coverage-upload-v1.2.0`. |
| `token` | `${{ github.token }}` | Applied as a git extraheader, so `push` mode works regardless of the caller's `persist-credentials` setting. |

### Outputs

| Output | Notes |
|---|---|
| `changed` | `true` when the rebuild produced a bundle different from the committed one. |
| `version-tag` | The immutable tag created, or empty. |

### Two tag levels, only one of which moves

| Tag | Moves? | Who uses it |
|---|---|---|
| `coverage-upload-v1.2.0` | never; cut once, on one commit | anyone needing a reproducible pin |
| `coverage-upload-v1` | force-updated to the latest compatible commit | all consumers, by default |

`push` mode **refuses** to move an existing version tag — an immutable tag that moves is
worse than no tag, because anything pinned to it stops being reproducible. Bump the version
instead. The major tag is the only ref that is ever force-pushed.

### Notes

- `install-command`, `test-command` and `build-command` are arbitrary shell, by design.
  Never wire an untrusted value (a PR title, a branch name, an issue body) into them — in
  `push` mode this action holds `contents: write`.
- `push` mode only runs on a branch. On a tag-triggered run `GITHUB_REF_NAME` is the tag
  name, and pushing `HEAD` to it would create a branch named after a tag.
- The drift check fails **closed**: a missing checkout, a typo'd `output-dir`, or a
  gitignored bundle is an error, not a silent pass. `git status --porcelain` exits 0 with
  empty output for a pathspec that matches nothing, so the naive check reports "no drift"
  in exactly the cases where it knows least.

## coverage-upload
Moved out of this repository. The action now lives beside the server it talks to, at
[`apps/CodeCoverage/action`](https://github.com/MintPlayer/MintPlayer.Spark/tree/master/apps/CodeCoverage/action)
in `MintPlayer/MintPlayer.Spark`, and is published as `coverage-upload-v1` (moving) and
`coverage-upload-v1.2.0` (immutable). Its inputs, outputs and usage are documented there.

    - uses: MintPlayer/MintPlayer.Spark/apps/CodeCoverage/action@coverage-upload-v1

Its bundle is still built by [`compile-ts-action`](#compile-ts-action) from this repository.

## publish-npm-packages
Auto-discovers every publishable `package.json` under a folder and publishes
each one to one or more npm-protocol registries. Honours peer-dependency
ordering, skips already-published versions, and reports per-(package,
registry) status in the step summary.

### Usage

    permissions:
      contents: read
      packages: write     # the GitHub Packages entry
      id-token: write     # trusted publishing on npmjs (and provenance)
    steps:
      - uses: MintPlayer/github-actions/publish-npm-packages@publish-npm-packages-v1
        with:
          folder: dist/libs
          registries: |
            [
              { "url": "https://registry.npmjs.org" },
              { "url": "https://npm.pkg.github.com", "token": "${{ github.token }}" }
            ]

### Versions
This action is tagged on its own: `publish-npm-packages-v1.2.0` and so on are immutable, and
`publish-npm-packages-v1` moves to the newest 1.x release. `publish-npm-packages-v1.1.0` marks
`b08fbdd`, the commit callers used to pin. `publish-npm-packages-v1.2.0` does not load: an input
description held a `${{ }}` expression, which the runner rejects at "Set up job" (#17). The test
`src/action-metadata.test.ts` now catches that in every `action.yml`. The repository-wide tags of 2023 (`v1`, `v1.0.4`–`v1.0.10`,
`v2`, `v3`) were deleted on 2026-12-04; nothing in the MintPlayer organization pinned them.

### Inputs
- `folder` (required) — folder to scan recursively for `package.json`.
- `registries` (required) — JSON array of `{ url, token?, access?, skipDuplicate?, provenance? }`.
- `order` (optional) — JSON array-of-arrays of package-name globs to override the
  computed topological order.
- `concurrency` (optional, default `4`) — max packages published in parallel per wave.
- `dry-run` (optional, default `false`).

`provenance` defaults to `true` on `https://registry.npmjs.org` and `false`
elsewhere (GitHub Packages does not currently accept Sigstore provenance).

### Publishing without a token (npm trusted publishing)
Leave `token` out (or pass `null` or `""`) and npm authenticates itself: it exchanges the
job's OIDC token for a short-lived publish token. On registry.npmjs.org that needs:

- `permissions: id-token: write` on the job; for a reusable workflow, on the caller and
  the callee;
- npm 11.5.1 or newer and Node 22.14.0 or newer on `PATH`. `ubuntu-latest` (26.04) ships
  npm 11.19; on older images use `actions/setup-node` with `node-version: 24`;
- a trusted publisher per package on npmjs, naming this repository and the workflow file
  (the caller's file when the job is in a reusable workflow);
- `repository.url` in each `package.json` matching the repository exactly;
- a GitHub-hosted runner.

A trusted publisher is configured on a package's own settings page, so a package's very
first publish needs a token or a human. GitHub Packages has no trusted publishing: keep
`"token": "${{ github.token }}"` there.

npm logs its own trusted-publishing failures only at `verbose` level. So the action logs
the npm version it finds, warns up front when a tokenless npmjs entry cannot work (no
`id-token` permission, npm too old), and adds to every tokenless failure the repository and
workflow file the trusted publisher must name. A dry-run needs no token at all.

### Failures
Each failed publish is logged as an error annotation titled `<name>@<version> → <registry>`
with npm's own reason, for example `E401: Unable to authenticate, your authentication token
seems to be invalid.`. The step fails at the end with the list of failed publishes; the
`failed` output and the step summary carry the same reasons.
