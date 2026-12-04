import * as exec from '@actions/exec';
import { Registry } from './types';

// npm swallows every trusted-publishing (OIDC) failure: its exchange never throws and logs only at
// `verbose`, so a tokenless publish that cannot work fails as a bare ENEEDAUTH/E404. This module
// says why, before publishing (warnings) and on each failure (the hint). It warns and never refuses:
// npm owns these preconditions and may change them, and a re-run of already-published versions or a
// dry-run needs no auth at all (PRD-publish-npm-packages-oidc.md §5.3).

/** npm's first version with trusted publishing. */
export const MIN_OIDC_NPM = '11.5.1';
const NPMJS_HOST = 'registry.npmjs.org';
const GITHUB_PACKAGES_HOST = 'npm.pkg.github.com';

export interface PublishEnvironment {
    /** `npm --version` of the npm on PATH, the one the library spawns; undefined if unreadable. */
    npmVersion?: string;
    /** The job may request an OIDC token, i.e. it has `permissions: id-token: write`. */
    idToken: boolean;
    /** owner/repo, as a trusted publisher on npmjs names it. */
    repository?: string;
    /** The workflow file a trusted publisher names: the caller's, also for a reusable workflow. */
    workflowFile?: string;
}

export async function detectNpmVersion(): Promise<string | undefined> {
    try {
        const out = await exec.getExecOutput('npm', ['--version'], { silent: true, ignoreReturnCode: true });
        const version = out.stdout.trim();
        return out.exitCode === 0 && version ? version : undefined;
    } catch {
        return undefined;
    }
}

export function describeEnvironment(env: NodeJS.ProcessEnv, npmVersion: string | undefined): PublishEnvironment {
    return {
        npmVersion,
        idToken: !!env.ACTIONS_ID_TOKEN_REQUEST_URL,
        repository: env.GITHUB_REPOSITORY || undefined,
        workflowFile: workflowFileOf(env.GITHUB_WORKFLOW_REF),
    };
}

/** `owner/repo/.github/workflows/publish-master.yml@refs/heads/master` → `publish-master.yml`. */
export function workflowFileOf(ref: string | undefined): string | undefined {
    return ref?.match(/\/\.github\/workflows\/([^@/]+)@/)?.[1];
}

/** Compares major.minor.patch; a prerelease suffix is ignored. */
export function versionAtLeast(version: string, min: string): boolean {
    const parse = (v: string) => v.trim().split('-')[0].split('.').map(n => parseInt(n, 10) || 0);
    const a = parse(version);
    const b = parse(min);
    for (let i = 0; i < 3; i++) {
        const x = a[i] ?? 0;
        const y = b[i] ?? 0;
        if (x !== y) return x > y;
    }
    return true;
}

export function registryHost(url: string): string {
    try {
        return new URL(url).host;
    } catch {
        return url;
    }
}

/**
 * One warning per reason a tokenless entry cannot publish. Only registry.npmjs.org has trusted
 * publishing and GitHub Packages never works without a token; any other registry may legitimately
 * need no auth (Verdaccio in e2e tests), so it is not checked. Silent in dry-run: npm only warns
 * when a dry-run has no auth.
 */
export function tokenlessWarnings(registries: Registry[], env: PublishEnvironment, dryRun: boolean): string[] {
    if (dryRun) return [];
    const warnings: string[] = [];
    registries.forEach((r, i) => {
        if (r.token) return;
        const host = registryHost(r.url);
        const subject = `registries[${i}] (${host}) has no token`;
        if (host === GITHUB_PACKAGES_HOST) {
            warnings.push(`${subject}, but GitHub Packages has no trusted publishing. Pass "token": "\${{ github.token }}".`);
            return;
        }
        if (host !== NPMJS_HOST) return;
        const oidc = `${subject}, so npm has to use trusted publishing (OIDC)`;
        if (!env.idToken) {
            warnings.push(`${oidc}, but this job cannot request an OIDC token. Grant it \`permissions: id-token: write\`.`);
        }
        if (!env.npmVersion) {
            warnings.push(`${oidc}, but \`npm --version\` failed. Trusted publishing needs npm ${MIN_OIDC_NPM} or newer on PATH.`);
        } else if (!versionAtLeast(env.npmVersion, MIN_OIDC_NPM)) {
            warnings.push(`${oidc}, but npm ${env.npmVersion} on PATH is older than ${MIN_OIDC_NPM}. Use actions/setup-node with node-version 24, or run \`npm install -g npm@latest\`.`);
        }
    });
    return warnings;
}

/** Appended to a failed tokenless publish: the facts npm's swallowed OIDC failure depends on. */
export function tokenlessHint(pkgName: string, registry: Registry, env: PublishEnvironment): string | undefined {
    if (registry.token) return undefined;
    const host = registryHost(registry.url);
    if (host === GITHUB_PACKAGES_HOST) {
        return 'This registry has no token, and GitHub Packages has no trusted publishing: pass "token": "${{ github.token }}".';
    }
    if (host !== NPMJS_HOST) return undefined;
    return [
        'This registry has no token, so npm tried trusted publishing (OIDC). Check:',
        `- permissions: id-token: write (this job: ${env.idToken ? 'granted' : 'MISSING'})`,
        `- npm ${MIN_OIDC_NPM} or newer on PATH (this job: ${env.npmVersion ?? 'unknown'})`,
        `- a trusted publisher on npmjs for ${pkgName}, naming repository ${env.repository ?? '<owner>/<repo>'} and workflow ${env.workflowFile ?? '<file>.yml'}`,
    ].join('\n');
}
