# PRD — tokenless (OIDC) publishing and failure logging for `publish-npm-packages`

**Status:** Implemented in #15, merged 2026-12-04 as `2e35488`. The decisions were grilled with the owner
on 2026-12-04 (§11), and spikes S1, S2 and S4 are done (§6.5). The tags and releases of §5.6 were created on
2026-12-04. Acceptance #2, the first tokenless mintplayer-ng-bootstrap release, waits for
MintPlayer/mintplayer-ng-bootstrap#476. The other callers are MintPlayer/mintplayer-ng-seo#32,
MintPlayer/mintplayer-ng-video-player#112 and MintPlayer/MintPlayer.Spark#748.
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
   `ENEEDAUTH`/`E404`, which is quieter than the expired token in #14. The action warns up front when
   trusted publishing cannot work, and it attaches a hint naming the facts to check to every tokenless
   failure.
2. **npm's error reaches `e.message`, but buried.** The bundled library keeps only npm's stderr and runs
   npm with `--json`. S2 measured that npm still writes its `npm error` lines to stderr. The action
   extracts those lines and drops the rest (§5.2).
3. **"Tag a release" has no machinery.** This action gets per-action tags, set by hand:
   `publish-npm-packages-v1.2.0` plus a moving `publish-npm-packages-v1`, which callers pin. Automating
   them needs versioning-action to learn GitHub Actions; that is filed as
   [MintPlayer.Spark#747](https://github.com/MintPlayer/MintPlayer.Spark/issues/747) (§5.6).

The proof is mintplayer-ng-bootstrap, the repository that raised #14. Its owner configured trusted
publishers for all of its packages on 2026-12-04. After this merges, one commit there switches it to
the new tag without a token (§8).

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
organization secret `PUBLISH_TO_NPMJS` had expired. Five packages failed on registry.npmjs.org;
GitHub Packages succeeded:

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
- Callers pin a named tag of this action.
- mintplayer-ng-bootstrap publishes to npmjs without a token.

## 3. Out of scope

- **Moving `runs.using` from `node20` to `node24`.** The library spawns `npm` from `PATH`
  (`call-npm-cli.js:9,50`), not under the action's runtime, so the runtime does not gate OIDC. This
  belongs in its own issue.
- **Doing the OIDC exchange in the action** (calling `/-/npm/v1/oidc/token/exchange/package/<name>`
  ourselves). The npm CLI owns that protocol, and copying it would freeze an npm-internal endpoint into
  this action. This is the fallback only if the mintplayer-ng-bootstrap run (acceptance #2) shows the
  CLI path cannot work.
- **Running npm at `verbose` log level** to surface npm's own OIDC reason (Q4). Nobody can check
  whether it prints a token without a canary run, and a token leaked into a public log cannot be taken
  back. The §5.3 hint covers the same facts.
- **A canary package** (Q4). The mintplayer-ng-bootstrap run is the proof.
- **Refusing to publish when trusted publishing cannot work** (Q8). The action warns instead; §5.3
  explains why.
- **Automating the tags** (Q7). This issue tags by hand. Two existing options were rejected:
  - `version-tag-from` exits 1 on any later push that does not bump the shared version.
  - `major-tag` in `publish.yml` would move the tag on every merge, whichever action changed.

  The automation is filed as
  [MintPlayer.Spark#747](https://github.com/MintPlayer/MintPlayer.Spark/issues/747): a GitHub
  Action package kind for versioning-action.
- **The repo-wide tags** `v1`, `v1.0.x`, `v2` and `v3`. Out of scope for #15. After the merge, the
  owner had them deleted (2026-12-04), along with `remove` and the empty `v1` release. No workflow or
  composite action in the MintPlayer organization referenced them.
- **OIDC for GitHub Packages.** GitHub Packages has no trusted publishing and still needs
  `github.token`.
- **The `strategy` no-op** `skipDuplicate ? 'all' : 'all'` at `publish.ts:28`. It does not change
  behaviour.
- **Deleting the `PUBLISH_TO_NPMJS` secret.** It is an organization secret, and four other repositories
  still use it.
- **Migrating the other callers** (mintplayer-ng-video-player, mintplayer-ng-seo, MintPlayer.Polyglot,
  MintPlayer.Spark). They pin `b08fbdd`, which gets the tag `publish-npm-packages-v1.1.0` (§5.6). That
  gives the dependency bot a version to compare against, so it can offer them the upgrade.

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
| The package already exists on npmjs (likely, since a trusted publisher is set on the package's own settings page) | a first publish by hand |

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
  - uses: MintPlayer/github-actions/publish-npm-packages@publish-npm-packages-v1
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
| once per failed check of a tokenless npmjs or GitHub Packages entry, outside dry-run | `core.warning` (§5.3) |
| each failure, at the moment it fails | `core.error(<npm's reason>, { title: '<name>@<version> → <registry host>' })` |
| each failure of a tokenless npmjs or GitHub Packages entry | the error additionally carries the hint (§5.3) |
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

The message is npm's reason, extracted from `e.message` (S2). The library's message is
`Call to "npm publish" exited with non-zero exit code N` followed by npm's stderr:
`npm notice` lines, then `npm error code <CODE>`, the summary and detail lines, and
`npm error A complete log of this run can be found in: <path>`. The action keeps the `npm error` lines
without their prefix and turns `code X` into an `X: ` prefix on the summary. It drops the
`A complete log …` line, because that path on the runner is gone once the job ends. A message with no
`npm error` line, such as the library's own errors or a network failure, is passed through whole.

The GitHub UI caps the number of annotations it shows per step. The log lines are complete
regardless, and the `setFailed` line lists every failure.

### 5.3 Making tokenless failures loud (M3)

npm attempts the OIDC exchange on every `npm publish` in GitHub Actions. It never throws, and every
failure reason ("Skipped because incorrect permissions for id-token", "Failed token exchange request
with body message …") is logged only at `verbose`/`silly`. So the action does three things:

1. **Logs the npm version** once, through `@actions/exec`.
2. **Warns about tokenless entries**, outside dry-run:
   - For a tokenless `registry.npmjs.org` entry, it warns when `ACTIONS_ID_TOKEN_REQUEST_URL` is
     absent (*the job lacks `permissions: id-token: write`*), and when npm is older than 11.5.1 or its
     version cannot be read (*use Node 24 or `npm install -g npm@latest`*). This needs a small version
     compare, not a new dependency.
   - For a tokenless `npm.pkg.github.com` entry: *GitHub Packages has no trusted publishing; pass
     `${{ github.token }}`*.
   - Any other tokenless registry is not checked, because it may need no auth at all (Verdaccio).
3. **Appends a hint to every tokenless failure on those two hosts.** On npmjs, the hint names the
   facts the caller has to check: `id-token` granted or missing, the npm version, and the trusted
   publisher npm expects (repository from `GITHUB_REPOSITORY`, workflow file from
   `GITHUB_WORKFLOW_REF`). On GitHub Packages, it says to pass `github.token`.

All of this lives in `preflight.ts`; `registryHost` moved there too, so `publish.ts` and
`preflight.ts` do not import each other.

npm's own OIDC reason stays at `verbose` (§3, Q4).

**Decision (Q8): warn, don't refuse.** The rejected alternative is to refuse to publish anything when
tokenless cannot work. Three reasons:
- The action would reimplement npm's preconditions. npm already accepts `NPM_ID_TOKEN` as a second
  ID-token source, so those preconditions do change, and a stale refusal would block a setup that
  works.
- A re-run where every version is already published needs no auth, and would go red. A `pull_request`
  dry-run needs no auth either (S2).
- An unauthenticated registry, such as Verdaccio in e2e tests, is a legitimate tokenless entry.

The partial state a refusal would prevent repairs itself: GitHub Packages ahead of npmjs, until the
cause is fixed and the run is repeated. *The trap:* warnings get skimmed, which is why the hint is
attached to the failure itself.

### 5.4 Token present: unchanged

The code path is today's, byte for byte: the same options reach `npmPublish`. Note what npm itself
already does. With npm ≥ 11.5.1 and `id-token: write`, it tries OIDC first and replaces the configured
token when the exchange succeeds. This PR does not introduce that behaviour. It means a configured but
expired token never helps once trusted publishing works, and it hides the real cause when trusted
publishing fails. That is why mintplayer-ng-bootstrap drops its token instead of keeping it as a
fallback (Q3).

### 5.5 Known limitations (documented, not fixed)

- **Brand-new packages.** A trusted publisher is configured on the package's settings page on npmjs.
  So the first publish likely needs a human or a token. A tokenless run for a new package fails with
  the §5.3 hint.
- **Tokenless + `access: restricted` costs one rejected publish per version.** The library's
  already-published check is `npm view` (`compare-and-publish.js:31-33`). OIDC covers only `publish`
  and `dist-tag`, so for a private package `npm view` returns E404. The library then treats the
  version as unpublished and tries to publish it. npm rejects that, and the rejection is reported as
  `skipped`, because `isAlreadyPublishedError` (`publish.ts`) also matches `cannot publish over` and
  `previously published`, not only EEXIST/EPUBLISHCONFLICT. (An earlier draft of this PRD said
  otherwise; reading the code corrected it.) Public packages are unaffected.
- **An empty secret now means tokenless.** `"${{ secrets.X }}"` resolves to `""` when the secret is
  deleted, or on a fork PR. That used to fail validation; now the run goes tokenless. The §5.3
  warnings cover this case.

### 5.6 Release (Q5, Q6, Q7)

This action gets its own tags, like the actions in MintPlayer.Spark (`versioning-v1.1.0`,
`versioning-v1`, `dependency-update-v1`, `coverage-upload-v1`). Callers pin the **name**, not the SHA.

| Tag | Points at | Kind |
|---|---|---|
| `publish-npm-packages-v1.1.0` | `b08fbdd` ("Add publish-npm-packages action (v1.1.0)", on `main`). Every caller pins this commit today. | exact, set after the fact |
| `publish-npm-packages-v1.2.0` | `2e35488`, #15's squashed commit on `main` | exact, never moves |
| `publish-npm-packages-v1` | the newest `publish-npm-packages-v1.x.y` | moving; this is what callers pin |

Plus one GitHub Release per exact tag.

- **The version lives in the tag.** The root `package.json` (1.1.0) is shared by six actions, so it
  stays as it is.
- **Each release is three manual steps:** create the exact tag, force-move `-v1`, and create the
  GitHub Release. Force-moving a tag needs the owner's word at the time. Until
  [MintPlayer.Spark#747](https://github.com/MintPlayer/MintPlayer.Spark/issues/747) automates it,
  *the trap* is a forgotten `-v1` move, which leaves every caller silently on the old version.
- **Why per-action, not repo-wide `v1.2.0`:** all six actions share this repo's tag namespace. A
  `v1.2.0` would read as a new `delay` and `cherry-pick` too, and the dependency bot, which reads tags
  and releases, would offer their callers pointless upgrades.
- **Why the after-the-fact `-v1.1.0`:** it gives the four other callers' bare `b08fbdd` pins a version
  the bot can compare against.
- **Why the moving `-v1` (Q6, owner's choice):** fixes reach the callers without a commit in each
  repo. That trades away a per-caller review of what this action, which runs with `id-token: write`,
  does next. Optionally, enable GitHub's "immutable releases" so the exact tags cannot move.
- The PR contains the rebuilt `dist`, because the `verify` job in `pull-request.yml` requires it. So
  `publish.yml` adds no "Pack…" commit after the merge, and the squashed commit is the one to tag.

## 6. Spikes

Each spike has a question, a method, an exit criterion and the milestone it feeds. Results go into
§6.5 as they land. S3, the canary, was dropped (Q4).

### S1 — What npm and Node does `ubuntu-latest` give a job without `setup-node`? (feeds M3, §4.2, §8)

`publish-libs` and `publish-snippets` in mintplayer-ng-bootstrap have no `setup-node`, so they use the
image's preinstalled toolchain. #14 claims npm 11.19 on `ubuntu-26.04`. The research only found the
`ubuntu-24.04` image README, which lists Node 22.23.5 and npm 10.9.9; that is too old.
**Method:** read the actions/runner-images README for the `ubuntu-26.04` image, version 20261129 or
later. No run is needed.
**Exit:** the npm and Node versions are recorded. If npm < 11.5.1 or Node < 22.14.0, the §8 commit adds
`setup-node` with Node 24 to both publish jobs. Timebox: 15 min.

### S2 — Where does npm's failure reason land under the library's `--json` call? (feeds M2)

The library builds its error as `Call to "npm <cmd>" exited with non-zero exit code N` plus stderr
(`errors.js:93-98`). npm 11 may put the `--json` error object on stdout, which the library drops.
**Method:** run the bundled library locally (Node 24, npm 11) against a throwaway Verdaccio
(`npx verdaccio`), so nothing is written to a real registry. Cases:
- no token (`ENEEDAUTH`);
- a bad token (`E401`);
- a republished version (`EPUBLISHCONFLICT`);
- a user without publish rights (`E403`);
- `dry-run: true` with no token. This must stay green, because mintplayer-ng-bootstrap's
  `pull-request.yml` dry-runs go tokenless (§8).

Record `e.message` for each.
**Exit:** for each case, either `e.message` contains npm's code and summary, or one fallback is chosen:
- (a) the debug-log path npm prints to stderr ("A complete log of this run can be found in: …"),
  read the tail of that log;
- (b) upstream a fix that keeps stdout in the library error.

The recorded messages become M4's test fixtures. Timebox: 1 h.

### S4 — Do mintplayer-ng-bootstrap's packages match their trusted publishers? (feeds §8)

The owner configured the trusted publishers. Trusted publishing also requires each `package.json`'s
`repository.url` to match `https://github.com/MintPlayer/mintplayer-ng-bootstrap` exactly. A mismatch
fails at publish time, during the real release.
**Method:** read-only. Read `repository.url` of every package published from `publish-master.yml`:
the 12 under `dist/libs` and `mintplayer-ng-bootstrap-snippets`. Then check that their latest npmjs
versions carry provenance; if they do, `repository.url` already passed npm's check.
**Exit:** every package matches, or the §8 commit fixes the mismatches. Timebox: 30 min.

### 6.5 Spike results (2026-12-04)

**S1 — the runner has what OIDC needs.** The actions/runner-images README for `ubuntu-26.04`, image
20261122.9.1 (last changed 2026-11-27), lists Node.js 24.22.3 and npm 11.19.1, both above the minimums
(npm 11.5.1, Node 22.14.0). The README also confirms that `ubuntu-latest` moved to 26.04 in November
2026. Run 47317079738 ran on the slightly newer 20261129.15.1. **§8 needs no `setup-node`.**

**S2 — npm's reason is in `e.message`; nothing needs a fallback.** Setup:
- the bundled `@jsdevtools/npm-publish` 4.1.5;
- local npm 11.12.1 on Node 24.15.0;
- Verdaccio 6.11.4 on `localhost:4873`, with `@locked/*` publishable only by `alice`;
- `strategy: 'all'`, `provenance: false`.

Every failure threw `NpmCallError`, with no `code` property. Its message:

| Case | `e.message` after the `Call to "npm publish" exited with non-zero exit code 1` line |
|---|---|
| no token | `npm error code ENEEDAUTH` / `npm error need auth This command requires you to be logged in to http://localhost:4873/` / `npm error need auth You need to authorize this machine using \`npm adduser\`` / `npm error A complete log of this run can be found in: …` |
| `token: ""` | identical to no token. The empty `${NODE_AUTH_TOKEN}` expands cleanly; there is no config error. |
| bad token | `npm notice Publishing to … with tag latest and public access` / `npm error code E401` / `npm error Unable to authenticate, your authentication token seems to be invalid.` / `npm error To correct this please try logging in again with:` / `npm error   npm login` / `npm error A complete log …` |
| no publish rights | `npm notice Publishing to …` / `npm error code E403` / `npm error 403 403 Forbidden - PUT http://localhost:4873/@locked%2fthing - user bob is not allowed to publish package @locked/thing` / `npm error 403 In most cases, …` / `npm error A complete log …` |
| `dry-run`, no token | **succeeds** (`type: initial`, `dryRun: true`); stderr only warns `This command requires you to be logged in to … (dry-run)` |

The `--json` stdout carries the same error as `{ error: { code, summary, detail } }`, but the library
puts stdout into `core.debug` only. These messages are M4's fixtures. A republish conflict could not
be provoked: with `strategy: 'all'`, the library's `npm view` pre-check skips a version that already
exists, so `EPUBLISHCONFLICT` only occurs in a race, and the existing `skipDuplicate` path is
unchanged.

**S4 — mintplayer-ng-bootstrap is ready.** Every package published from `publish-master.yml` has
`repository.url` set to exactly `https://github.com/MintPlayer/mintplayer-ng-bootstrap`: the 12 under
`dist/libs` and `mintplayer-ng-bootstrap-snippets`. On every one, the latest npmjs version carries SLSA
provenance (`https://slsa.dev/provenance/v1`), so npm has already accepted that URL. **§8 needs no
`package.json` changes.** As of 2026-12-04, the five versions from §1.2 are still missing on npmjs.
The latest there are `ui-core@1.10.0`, `ng-bootstrap@22.35.0`, `react-bootstrap@19.33.0`,
`vue-bootstrap@3.34.0` and `web-components@3.8.0`.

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
README.md, PRD-publish-npm-packages.md (§4.1, §5.2, §5.4 → pointers here)
dist/publish-npm-packages/        rebuilt
```

The tests mock `@jsdevtools/npm-publish` and `@actions/core`. The library is ESM, but `publish.ts:9`
loads it with a dynamic `import()`, which ts-jest compiles to `require`, so `jest.mock` intercepts
it. Per the global rules, the tests are written in M4 and run once, at the end.

| M | Milestone | Commit |
|---|---|---|
| M0 | This PRD | `docs: PRD for tokenless publishing in publish-npm-packages (#14)` |
| S1, S2, S4 | Read-only and local spikes; results in §6.5 | `docs: record spike results (#14)` |
| M1 | `token` optional; `inputs.ts`; `setSecret` guard | `feat(publish-npm-packages): make registries[].token optional` |
| M2 | Failure logging, shaped by S2 | `feat(publish-npm-packages): log every failed publish with npm's reason` |
| M3 | npm version line, warnings, failure hint | `feat(publish-npm-packages): explain why trusted publishing cannot work` |
| M4 | Three test suites, then `npm test` once | `test(publish-npm-packages): cover tokenless validation, failure logging, preflight` |
| M5 | `action.yml`, README (with the §5.6 tag scheme), old-PRD pointers | `docs: document tokenless publishing and the action's tags` |
| M6 | `npm run all` | `build: rebuild dist/publish-npm-packages` |
| — | After the merge, with the owner's word: tag `-v1.1.0` on `b08fbdd`, `-v1.2.0` on the squashed commit, and `-v1`; two GitHub Releases | — |
| M7 | mintplayer-ng-bootstrap (§8) | in that repository |

## 8. Caller migration — mintplayer-ng-bootstrap (M7, Q1–Q3)

**Done on 2026-12-04:** the owner configured trusted publishers on npmjs for all of the repository's
packages. Workflow: `publish-master.yml`. It is a direct workflow, not `workflow_call`, and both
publish jobs already grant `id-token: write`.

**After the tags exist,** one commit lands on `master`. It must be a new commit, not a re-run: a re-run
executes the workflow file of its original commit (`a6d1d7d` for run 47317079738), which pins
`b08fbdd` and the expired token.

| File:line | Change |
|---|---|
| `publish-master.yml:313` (`publish-libs`), `:348` (`publish-snippets`) | `@b08fbdd…` → `@publish-npm-packages-v1` |
| `publish-master.yml:318`, `:353` | drop `"token": "${{ secrets.PUBLISH_TO_NPMJS }}"` from the npmjs entry |
| `pull-request.yml:372`, `:382` | `@b08fbdd…` → `@publish-npm-packages-v1` |
| `pull-request.yml:378`, `:388` | drop the token. These are dry-runs, which S2 showed stay green without one, and fork pull requests, whose secret is empty, stop failing validation. |

There is no `setup-node` (S1) and no `package.json` change (S4).

The `publish-master` run of that commit is acceptance #2. Whether it also republishes the five versions
missing from npmjs (§1.2) depends on versioning-action's plan for a commit that only touches workflows.
If it plans the same versions, they publish to npmjs and are skipped on GitHub Packages. If it bumps
them, those five versions never reach npmjs. That is a gap in npm's version history, not a breakage.
Check npmjs after the run.

## 9. Risks and mitigations

| Risk | Mitigation |
|---|---|
| npm swallows OIDC failures, so tokenless runs fail without a reason | §5.3: version line, warnings, per-failure hint |
| npm on the runner does not override the library's empty `_authToken`. This was read from npm/cli `main`, not the 11.x release that runs. | The §8 run shows it, and the logs say why. The fallback is §3's "Doing the OIDC exchange in the action", with a fresh token meanwhile. |
| The first tokenless publish is a production release (no canary, Q4) | A failure is no worse than today, where npmjs is already missing five versions, and it is now explained |
| An empty or deleted secret silently becomes tokenless | §5.3 warnings; §5.5 documents it |
| A caller's runner has npm older than 11.5.1. `ubuntu-24.04` ships 10.9.9; `ubuntu-26.04` (`ubuntu-latest`) is fine (S1). | The npm version is now logged, and the action warns |
| `-v1` is not moved after a release, so callers stay on the old version | The three-step release in §5.6; MintPlayer.Spark#747 automates it |
| The trusted publisher names the wrong workflow file (reusable workflows) | Docs say "the caller's file"; the hint prints the file from `GITHUB_WORKFLOW_REF` |
| A new trusted-publisher config may expire unused within about two days (one research source; unverified) | If the §8 run fails at the token exchange, check the npmjs settings first |
| The five missing versions never reach npmjs | §8: a version gap, not a breakage |
| An entry with a token changes behaviour by accident | M4 asserts the exact `npmPublish` options for a token entry |

## 10. Acceptance criteria

1. `{ "url": "https://registry.npmjs.org" }` passes validation, and so do `"token": ""` and
   `"token": null`. `"token": 42` fails with a clear message. *(the `inputs.test.ts` unit test)*
2. The `publish-master` run of the §8 commit publishes mintplayer-ng-bootstrap's npmjs packages through
   OIDC, with no token in its workflow.
3. An entry with a token passes `npmPublish` exactly the options it passes today, and its token is
   masked. *(`publish.test.ts`, `inputs.test.ts`)*
4. A failed publish prints `name@version`, the registry and npm's error text in the job log, as an
   error annotation. A tokenless failure also carries the trusted-publishing hint.
   *(`publish.test.ts` with S2's fixtures)*
5. The npm version on `PATH` appears in the job log.
6. `dist/publish-npm-packages` is rebuilt in the PR.
7. After the merge, the tags `publish-npm-packages-v1.1.0`, `-v1.2.0` and `-v1` exist, each exact tag
   has a GitHub Release, and mintplayer-ng-bootstrap pins `@publish-npm-packages-v1`.

## 11. Decisions — grilled with the owner on 2026-12-04

| Q | Question | Decision |
|---|---|---|
| Q1 | Is the mintplayer-ng-bootstrap migration part of this task? | Yes, as M7: one new commit on its `master` after this merges (§8) |
| Q2 | Re-run the failed run first, or wait? | Wait. A re-run would still execute the old pin, so the new commit is the test. |
| Q3 | Keep or drop that repository's npmjs token? | Drop it in the same commit. A kept, expired token only hides the real cause. |
| Q4 | Canary package (old S3)? `verbose` npm logging? | No canary and no `verbose`; the mintplayer-ng-bootstrap run is the proof |
| Q5 | Tag scheme? | Per action: `publish-npm-packages-v1.2.0`, plus `-v1.1.0` on `b08fbdd` after the fact; callers pin the tag name |
| Q6 | Exact tag or moving major? | A moving `publish-npm-packages-v1`, which callers pin; exact tags as well |
| Q7 | Automate the versioning? | Later, through versioning-action in MintPlayer.Spark#747; by hand for this issue |
| Q8 | Refuse to publish when OIDC cannot work? | No: warn, and put a hint on each failure (§5.3) |
