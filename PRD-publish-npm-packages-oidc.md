# PRD — tokenless (OIDC) publishing and failure logging for `publish-npm-packages`

**Status:** Draft. Spikes S1–S4 are open.
**Author:** Pieterjan De Clippel
**Date:** 2026-12-04
**Repo:** `MintPlayer/github-actions`
**Tracking issue:** [#14](https://github.com/MintPlayer/github-actions/issues/14)
**Branch:** `feat/publish-npm-packages-oidc`
**Amends:** [PRD-publish-npm-packages.md](PRD-publish-npm-packages.md) §4.1 (the `token` contract), §5.2 (input parsing) and §5.4 (publishing engine)

---

## 0. Summary

`registries[].token` becomes optional. Without a token, the npm CLI authenticates itself: it exchanges
the job's OIDC token for a short-lived publish token (npm *trusted publishing*). Every failed publish
gets its own error line naming the package, the version, the registry and npm's reason.

The four steps in #14 stand. The investigation adds three things the issue does not cover:

1. **npm swallows every OIDC failure.** Its exchange code never throws, and it logs only at
   `verbose`/`silly` level (§5.3). A misconfigured tokenless publish therefore fails as a bare
   `ENEEDAUTH`/`E404`, which is quieter than the expired token in #14. The action must say *why*
   trusted publishing cannot work, both before publishing and at the failure itself.
2. **npm's error may not reach `e.message` at all.** The bundled library keeps only npm's stderr, and
   it runs npm with `--json`. Spike S2 settles where the reason actually lands.
3. **"Tag a release" has no machinery.** `publish.yml` cuts no tags. Wiring the existing
   `version-tag-from` input would turn every later push to `main` red unless it also bumps the version
   (§5.6).

## 1. Problem

### 1.1 The action demands a token that npm no longer needs

| Where | What |
|---|---|
| `src/publish-npm-packages/index.ts:66-68` | `validateRegistry` throws `registries[i].token is required` for a missing or empty token |
| `index.ts:30` | `core.setSecret(r.token)` runs for every registry, without a guard |
| `types.ts:3`, `types.ts:11` | `token: string` is required in both `RegistryInput` and `Registry` |
| `publish-npm-packages/action.yml:13` | documents `"token": string, # required` |

Below this action, nothing needs a token any more:
- `@jsdevtools/npm-publish` accepts a missing token since v4.1.0 (JS-DevTools/npm-publish#247; we
  bundle 4.1.5). `validateToken` (`normalize-options.js:36-41`) maps `undefined`/`null`/`""` to
  `undefined`. The temporary `.npmrc` still contains `//host/:_authToken=${NODE_AUTH_TOKEN}`, now with
  `NODE_AUTH_TOKEN=""` (`use-npm-environment.js:20-29`).
- npm ≥ 11.5.1 performs the OIDC exchange inside `npm publish` (`npm/cli lib/utils/oidc.js`, call site
  `lib/commands/publish.js:152-158`). When the exchange succeeds, it overwrites the configured
  `_authToken`, empty or not.

Meanwhile npm keeps tightening tokens:
- Classic tokens were revoked on 2025-12-09.
- Write-scoped granular tokens default to 2FA.
- Bypass-2FA granular tokens were deprecated and restricted in July 2026.
- Per #14, direct publishing with them is restricted from January 2027. Only a secondary source
  confirms that date.

### 1.2 The failure reason is thrown away

Seen in MintPlayer/mintplayer-ng-bootstrap `publish-master.yml`, run 47317079738, attempt 2, job
`publish-libs` (144994041932). The runner image was `ubuntu-26.04` 20261129.15.1, and the
`PUBLISH_TO_NPMJS` token had expired. Five packages failed on registry.npmjs.org; GitHub Packages
succeeded:

`@mintplayer/ui-core@1.11.0`, `@mintplayer/ng-bootstrap@22.36.0`, `@mintplayer/react-bootstrap@19.34.0`,
`@mintplayer/vue-bootstrap@3.35.0`, `@mintplayer/web-components@3.9.0`

The whole log says `Published: 0, skipped: 19, failed: 5` and `##[error]5 publish(es) failed`. Nowhere
does it show `ENEEDAUTH`, `E401` or `E403`. The detail is lost in these places:

| Where | What happens to the detail |
|---|---|
| `publish.ts:53-71` | `e.message` is stored in `PublishResult.detail` |
| `main.ts:54` | it reaches only the `failed` output |
| `summary.ts:11` | it reaches only the step summary, which needs a logged-in user |
| `publish.ts:35` | the `logger.error` hook is dead code: the library only ever calls `debug` and `info` |
| `call-npm-cli.js:57-58` (library) | npm's stderr goes to `core.debug` only |
| `main.ts:58`, `main.ts:61` | the only log output is the counts and the thrown `N publish(es) failed` |

The run log never prints the npm version either, so it does not show whether OIDC was even possible.

## 2. Goal

- A `registries` entry `{ "url": "https://registry.npmjs.org" }` publishes through npm trusted
  publishing.
- An entry with a token takes exactly today's code path.
- Every failure is in the job log as an error annotation: package, version, registry and npm's
  reason.
- A tokenless setup that cannot work says so, and names the missing piece.
- Callers have a tag to pin.

## 3. Out of scope

- **Moving `runs.using` from `node20` to `node24`.** The library spawns `npm` from `PATH`
  (`call-npm-cli.js:9,50`), not under the action's runtime, so the runtime does not gate OIDC. This
  belongs in its own issue.
- **Doing the OIDC exchange in the action** (calling `/-/npm/v1/oidc/token/exchange/package/<name>`
  ourselves). The npm CLI owns that protocol, and copying it would freeze an npm-internal endpoint into
  this action. This is the fallback only if S3 shows the CLI path cannot work.
- **OIDC for GitHub Packages.** GitHub Packages has no trusted publishing and still needs
  `github.token`.
- **Wiring `version-tag-from` into `publish.yml`**, and moving the major tags `v1`/`v2`/`v3` (§5.6).
  Both are repo-wide release policy.
- **The `strategy` no-op** `skipDuplicate ? 'all' : 'all'` at `publish.ts:28`. It does not change
  behaviour.
- **Tokenless + `access: restricted` re-runs** (§5.5). This is a documented limitation, not fixed here.
- **Configuring trusted publishers on npmjs.** Only the package owner can do it, with 2FA. §8 lists
  what needs configuring.
- **Migrating the other callers** (mintplayer-ng-video-player, mintplayer-ng-seo, MintPlayer.Polyglot,
  MintPlayer.Spark). They pin `b08fbdd` and keep working with tokens.

## 4. Public contract

### 4.1 `registries` entry

```
{ "url": string,                    # required, http(s)
  "token": string,                  # optional. Missing, null or "" means the npm CLI authenticates
                                    #   itself (trusted publishing / OIDC). See "Tokenless" below.
  "access": "public"|"restricted",  # unchanged, default "public"
  "skipDuplicate": boolean,         # unchanged, default true
  "provenance": boolean }           # unchanged, default true on registry.npmjs.org
```

Validation:
- A missing token, `null` or `""` normalizes to `undefined`.
- Any other non-string fails: `registries[i].token must be a string when given`.
- `core.setSecret` runs only for a non-empty token.
- `Registry.token` becomes `string | undefined` and is passed to the library as is.

**Tokenless requires** (documented in `action.yml` and the README):

| Requirement | Who provides it |
|---|---|
| `permissions: id-token: write` on the job; for a reusable workflow, on both caller and callee | caller workflow |
| npm ≥ 11.5.1 and Node ≥ 22.14.0 **on `PATH`** | runner image, or `actions/setup-node` with Node 24, which ships npm 11. Node 20 and 22 ship npm 10. |
| A trusted publisher per package on npmjs: owner, repo, workflow **filename** (the caller's file when the job is in a reusable workflow), optional environment | package owner, on npmjs.com |
| `repository.url` in each `package.json` matches the GitHub repo exactly | the package |
| A GitHub-hosted runner (self-hosted runners are not supported) | caller |
| The package already exists on npmjs (unverified, S3e) | a first publish by hand |

Provenance is generated automatically when both the repo and the package are public. That matches
today's default (`defaultProvenance`, `publish.ts:84`).

### 4.2 Caller example

```yaml
permissions:
  contents: read
  packages: write     # GitHub Packages entry
  id-token: write     # trusted publishing (and provenance)
steps:
  # Only when the runner's npm is older than 11.5.1 (S1): actions/setup-node with node-version: 24
  - uses: MintPlayer/github-actions/publish-npm-packages@v1.2.0
    with:
      folder: dist/libs
      registries: |
        [ { "url": "https://registry.npmjs.org" },
          { "url": "https://npm.pkg.github.com", "token": "${{ github.token }}" } ]
```

### 4.3 Log contract

| When | Output |
|---|---|
| once, before publishing | `core.info`: `npm <version> on PATH` |
| once per tokenless registry, outside dry-run, when a check fails | `core.warning` (§5.3) |
| each failure, at the moment it fails | `core.error(<npm's reason>, { title: '<name>@<version> → <registry host>' })` |
| each failure of a tokenless registry | the error additionally carries the trusted-publishing hint (§5.3) |
| end of the run, when anything failed | `setFailed('N publish(es) failed: <name>@<version> → <host>, …')` |

The outputs `published`, `skipped` and `failed`, and the step summary, are unchanged.

## 5. Behaviour and design decisions

### 5.1 Validation (M1)

`parseInputs` and `validateRegistry` move from `index.ts` to a new `inputs.ts`. `index.ts:82` calls
`main()` at module load, so a test that imported `index.ts` would run the action. `index.ts` keeps
only `main()`.

### 5.2 Failure logging (M2)

The `core.error` lives in the `catch` of `publishOne` (`publish.ts:53-71`), not in a loop at the end of
`main.ts`. Each error then sits in the log next to that package's own lines, and it appears even when
the run dies later.

The message is npm's reason as S2 finds it. If stderr carries `npm error code …` plus the summary,
`e.message` minus the library's `Call to "npm publish" exited with non-zero exit code N` prefix is
enough. If the reason is only in the `--json` stdout, S2 picks one of the options it lists.

The GitHub UI caps the number of annotations it shows per step. The log lines are complete
regardless, and the `setFailed` line lists every failure.

### 5.3 Making tokenless failures loud (M3)

npm attempts the OIDC exchange on every `npm publish` in GitHub Actions. It never throws, and every
failure reason ("Skipped because incorrect permissions for id-token", "Failed token exchange request
with body message …") is logged only at `verbose`/`silly`. So the action does three things:

1. **Logs the npm version** once, through `@actions/exec`.
2. **Warns per tokenless registry**, outside dry-run, when:
   - `ACTIONS_ID_TOKEN_REQUEST_URL` is absent: *the job lacks `permissions: id-token: write`*.
   - npm < 11.5.1: *npm X on PATH cannot do trusted publishing; use Node 24 or `npm i -g npm@latest`*.
     This needs a small version compare, not a new dependency.
   - The host is `npm.pkg.github.com`: *GitHub Packages has no trusted publishing; pass
     `${{ github.token }}`*.
3. **Appends a hint to every tokenless failure.** The hint names the facts the caller has to check:
   `id-token` present or missing, the npm version, and the trusted publisher npm expects (repo
   `GITHUB_REPOSITORY`, workflow file from `GITHUB_WORKFLOW_REF`).

If S3c shows it is safe, the action also runs npm with `NPM_CONFIG_LOGLEVEL=verbose` for tokenless
registries, so npm's own OIDC reason lands in the error.

**Decision: warn, don't fail fast.** The rejected alternative is to refuse to publish anything when
tokenless cannot work. Three reasons:
- A re-run where every version is already published needs no auth, and would go red.
- A `pull_request` dry-run needs no auth either; npm only warns in dry-run (S3d).
- An unauthenticated registry, such as Verdaccio in e2e tests, is a legitimate tokenless entry.

*The trap:* warnings get ignored. That is why the hint is attached to the failure itself.

### 5.4 Token present: unchanged

The code path is today's, byte for byte: the same options reach `npmPublish`. Note what npm itself
already does. With npm ≥ 11.5.1 and `id-token: write`, it tries OIDC first and replaces the configured
token when the exchange succeeds. This PR does not introduce that behaviour, but it does give callers
a migration path: keep the token, add trusted publishers, publish once, then drop the token.

### 5.5 Known limitations (documented, not fixed)

- **Brand-new packages.** A trusted publisher is configured on the package's settings page on npmjs.
  So the first publish likely needs a human or a token (S3e). A tokenless run for a new package fails
  with the §5.3 hint.
- **Tokenless + `access: restricted`.** The library's already-published check is `npm view`
  (`compare-and-publish.js:31-33`). OIDC covers only `publish` and `dist-tag`, so for a private package
  `npm view` returns E404. The library then treats the version as unpublished and re-publishes it. npm
  rejects that with an E403 "cannot publish over" (unverified), which `skipDuplicate`
  (`publish.ts:74-82`, EEXIST/EPUBLISHCONFLICT) does not match. Public packages are unaffected.
- **An empty secret now means tokenless.** `"${{ secrets.X }}"` resolves to `""` when the secret is
  deleted, or on a fork PR. That used to fail validation; now the run goes tokenless. The §5.3
  warnings cover this case.

### 5.6 Release

- `package.json` goes from `1.1.0` to `1.2.0` (a feature). Note that `1.1.0` was never tagged:
  callers pin `b08fbdd`, and the comment in mintplayer-ng-bootstrap says "v1.1.0" is "not pushed yet".
  The only release in this repo is `v1`, from 2023.
- `publish.yml:32-41` runs `compile-ts-action` in `mode: push` with neither `major-tag` nor
  `version-tag-from`, so no tag is ever cut. Wiring `version-tag-from: package.json` would cut
  `v1.2.0` automatically. But `compile-ts-action/publish.sh:109-117` exits 1 when the version tag
  already exists on another commit, so every later push to `main` that does not bump the shared root
  version would fail. That is a policy change for all six actions, so it is rejected here.
- **Chosen:** after the merge, tag the squashed commit on `main` as `v1.2.0` and create a GitHub
  release. Callers pin `@v1.2.0` or its SHA. The PR already contains the rebuilt `dist`, because the
  `verify` job in `pull-request.yml` requires it.

## 6. Spikes

Each spike has a question, a method, an exit criterion and the milestone it feeds. Results go into
§6.5 as they land.

### S1 — What npm and Node does `ubuntu-latest` give a job without `setup-node`? (feeds M3, §4.2, §8)

`publish-libs` in mintplayer-ng-bootstrap has no `setup-node`, so it uses the image's preinstalled
toolchain. #14 claims npm 11.19 on `ubuntu-26.04`. The research only found the `ubuntu-24.04` image
README, which lists Node 22.23.5 and npm 10.9.9; that is too old.
**Method:** read the actions/runner-images README for the `ubuntu-26.04` image, version 20261129 or
later. No run is needed.
**Exit:** the npm and Node versions are recorded. If npm < 11.5.1 or Node < 22.14.0, §4.2 and §8 make
`setup-node` with Node 24 mandatory for tokenless callers. Timebox: 15 min.

### S2 — Where does npm's failure reason land under the library's `--json` call? (feeds M2)

The library builds its error as `Call to "npm <cmd>" exited with non-zero exit code N` plus stderr
(`errors.js:93-98`). npm 11 may put the `--json` error object on stdout, which the library drops.
**Method:** run the bundled library locally (Node 24, npm 11) against a throwaway Verdaccio
(`npx verdaccio`), so nothing is written to a real registry. Cases: no token (`ENEEDAUTH`), a bad
token (`E401`), a republished version (`EPUBLISHCONFLICT`), and a user without publish rights
(`E403`). Record `e.message` for each.
**Exit:** for each case, either `e.message` contains npm's code and summary, or one fallback is chosen:
- (a) the debug-log path npm prints to stderr ("A complete log of this run can be found in: …"),
  read the tail of that log;
- (b) set `NPM_CONFIG_LOGLEVEL`, if stderr then carries the reason;
- (c) upstream a fix that keeps stdout in the library error.

The recorded messages become M4's test fixtures. Timebox: 1 h.

### S3 — Does OIDC work end to end through the library's spawn path? (feeds M3; it is acceptance #2)

**Questions:**
- (a) Does the exchanged token override the library's empty `_authToken=${NODE_AUTH_TOKEN}` line, so
  the publish succeeds? (Read from npm/cli `main`, not from the 11.5.1 tag.)
- (b) What does the job log show when it fails: no trusted publisher, and no `id-token`?
- (c) Does `NPM_CONFIG_LOGLEVEL=verbose` reach the spawned npm, that is, does
  `use-npm-environment.js` spread `process.env`? Does it put the OIDC reason into stderr without
  breaking the library's `--json` stdout parsing? Does it print no token? Grep the log for
  `npm_[A-Za-z0-9]{36}` and for the ID token.
- (d) Does `npm publish --dry-run` stay green with no token and no `id-token`?
- (e) Can a trusted publisher be added before the package's first publish, through the npmjs UI or
  `npm trust`? And is the reported "a new trusted publisher expires if it does not publish within two
  days" real?

**Method:**
- A public canary package, `@mintplayer/oidc-canary`.
- A temporary workflow `.github/workflows/spike-oidc.yml` on this branch. Trigger: push to this
  branch. Runner: `ubuntu-latest`, with `id-token: write`.
- Steps: `npm ci && npm run all`, then `uses: ./publish-npm-packages` with
  `[{ "url": "https://registry.npmjs.org" }]`.
- It runs after M1, which lets the entry pass validation.
- Variants: no trusted publisher, then with one; `id-token` removed; verbose on and off; `dry-run`.

**Owner prerequisites (2FA):** create the canary (try (e) first) and add the trusted publisher
`MintPlayer/github-actions` + `spike-oidc.yml`.

**Cleanup:**
- `spike-oidc.yml` is deleted on this branch before the PR is queued, so it never merges.
- The canary is unpublished within npm's 72-hour window, or deprecated.

**Exit:** (a)–(e) answered with run ids. If (a) fails, §3's "Doing the OIDC exchange in the action"
comes back for a decision. Timebox: 2 h, plus the owner's setup.

### S4 — Is mintplayer-ng-bootstrap ready for tokenless publishing? (feeds §8)

**Method:** read-only, with `gh api` and npmjs:
- The full list of packages published to npmjs from `publish-master.yml`: the 12 under `dist/libs`,
  plus `mintplayer-ng-bootstrap-snippets`, plus `@mintplayer/nx-component-compiler` if it publishes
  from there.
- Each package's `repository.url`.
- Whether the latest versions on npmjs already carry provenance. If they do, `repository.url` already
  passed npm's check.

**Exit:** the §8 checklist is complete with package names. Timebox: 30 min.

### 6.5 Spike results

*(filled in as each spike lands)*

## 7. Implementation plan

```
src/publish-npm-packages/
  inputs.ts           parseInputs + validateRegistry, out of index.ts   (§5.1)
  preflight.ts        npm version, tokenless warnings, failure hint     (§5.3)
  publish.ts          core.error per failure; hint for tokenless        (§5.2)
  main.ts             setFailed lists the failures
  types.ts            token?: string
  inputs.test.ts      validation matrix (§10.1, §10.3)
  publish.test.ts     error line per failure, from S2's fixtures; options unchanged with a token
  preflight.test.ts   warnings per missing piece; silent in dry-run
publish-npm-packages/action.yml   token optional; tokenless requirements
README.md, PRD-publish-npm-packages.md (§4.1, §5.2, §5.4 → pointers here), package.json 1.2.0
dist/publish-npm-packages/        rebuilt
```

The tests mock `@jsdevtools/npm-publish` and `@actions/core`. The library is ESM, but `publish.ts:9`
loads it with a dynamic `import()`, which ts-jest compiles to `require`, so `jest.mock` intercepts
it. Per the global rules, the tests are written in M4 and run once, at the end.

| M | Milestone | Commit |
|---|---|---|
| M0 | This PRD | `docs: PRD for tokenless publishing in publish-npm-packages (#14)` |
| S1, S2, S4 | Read-only and local spikes; results in §6.5 | `docs: record spike results S1, S2, S4 (#14)` |
| M1 | `token` optional; `inputs.ts`; `setSecret` guard | `feat(publish-npm-packages): make registries[].token optional` |
| S3 | Canary run through M1; results in §6.5; spike workflow deleted again | `docs: record spike S3 (#14)` |
| M2 | Failure logging, shaped by S2 | `feat(publish-npm-packages): log every failed publish with npm's reason` |
| M3 | Preflight, hint, and verbose only if S3c allows | `feat(publish-npm-packages): explain why trusted publishing cannot work` |
| M4 | Three test suites, then `npm test` once | `test(publish-npm-packages): cover tokenless validation, failure logging, preflight` |
| M5 | `action.yml`, README, old-PRD pointers, `package.json` 1.2.0 | `docs: document tokenless publishing` |
| M6 | `npm run all` | `build: rebuild dist/publish-npm-packages` |
| — | After merge, with the owner's word: tag `v1.2.0` and create a GitHub release | — |
| M7 | mintplayer-ng-bootstrap migration (§8), if in scope (Q3) | in that repo |

## 8. Caller migration — mintplayer-ng-bootstrap

The workflow is `.github/workflows/publish-master.yml`, a direct workflow, not `workflow_call`. Both
publishing jobs (`publish-libs` and the snippets job) already grant `id-token: write`.

1. **Owner, on npmjs:** add a trusted publisher to every package from S4. Repo:
   `MintPlayer/mintplayer-ng-bootstrap`. Workflow: `publish-master.yml`. No environment. Do it right
   before the release if S3e confirms the expiry.
2. **`publish-master.yml`:**
   - Pin `@v1.2.0`.
   - Drop `"token"` from the npmjs entry in both jobs.
   - Add `setup-node` (Node 24) to both jobs only if S1 says the image's npm is older than 11.5.1.
3. **After a release has published through OIDC,** delete the `PUBLISH_TO_NPMJS` secret. Optionally,
   set each package to "require 2FA and disallow tokens".

## 9. Risks and mitigations

| Risk | Mitigation |
|---|---|
| npm swallows OIDC failures, so tokenless runs fail without a reason | §5.3: version line, warnings, per-failure hint; verbose if S3c allows |
| An empty or deleted secret silently becomes tokenless | §5.3 warnings; §5.5 documents it |
| The runner's npm is older than 11.5.1 (`ubuntu-24.04` ships 10.9.9) | S1; the npm version is now logged; a warning |
| Verbose npm logging prints a token into a public log | S3c greps for it; verbose is enabled only if the log is clean |
| The trusted publisher names the wrong workflow file (reusable workflows) | Docs say "the caller's file"; the hint prints the file from `GITHUB_WORKFLOW_REF` |
| New packages cannot be published tokenless | §5.5; the hint; README says to publish once by hand |
| npm's OIDC behaviour was read from npm/cli `main`, not 11.5.1 | S3 runs the runner's real npm |
| An entry with a token changes behaviour by accident | M4 asserts the exact `npmPublish` options for a token entry |

## 10. Acceptance criteria

1. `{ "url": "https://registry.npmjs.org" }` passes validation, and so do `"token": ""` and
   `"token": null`. `"token": 42` fails with a clear message. *(the `inputs.test.ts` unit test)*
2. A tokenless publish succeeds through OIDC, from a workflow with `id-token: write`, for a package
   with a trusted publisher. *(S3 canary run; if M7 is in scope, also the next mintplayer-ng-bootstrap
   release.)*
3. An entry with a token passes `npmPublish` exactly the options it passes today, and its token is
   masked. *(`publish.test.ts`, `inputs.test.ts`)*
4. A failed publish prints `name@version`, the registry and npm's error text in the job log, as an
   error annotation. A tokenless failure also carries the trusted-publishing hint.
   *(`publish.test.ts` with S2's fixtures)*
5. The npm version on `PATH` appears in the job log.
6. `dist/publish-npm-packages` is rebuilt in the PR.
7. After the merge, tag `v1.2.0` and its GitHub release exist.

## 11. Open questions

1. **Release (§5.6):** a manual `v1.2.0` tag and release after the merge (recommended), or wire
   `version-tag-from` repo-wide? Should `b08fbdd` also get the `v1.1.0` tag that mintplayer-ng-bootstrap's
   comment expects?
   *Assumption: a manual `v1.2.0`, and no retroactive tag.*
2. **S3 canary:** may `@mintplayer/oidc-canary` be created on npmjs, with a temporary `spike-oidc.yml`
   on this branch? *Assumption: yes; the owner does the 2FA steps.*
3. **M7:** migrate mintplayer-ng-bootstrap within this task (recommended: it is the run that raised
   #14, and its next release is the real acceptance test), or leave it to that repo?
   *Assumption: in scope, gated on the owner's trusted-publisher setup.*
4. **Preflight (§5.3):** warnings (recommended) or fail-fast? *Assumption: warnings.*
