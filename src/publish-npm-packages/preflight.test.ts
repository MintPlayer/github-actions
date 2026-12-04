import * as exec from '@actions/exec';
import {
    describeEnvironment,
    detectNpmVersion,
    PublishEnvironment,
    tokenlessHint,
    tokenlessWarnings,
    versionAtLeast,
    workflowFileOf,
} from './preflight';
import { Registry } from './types';

jest.mock('@actions/exec');
const mockedExec = exec as jest.Mocked<typeof exec>;

function registry(url: string, token?: string): Registry {
    return { url, token, access: 'public', skipDuplicate: true, provenance: false };
}
const NPMJS = 'https://registry.npmjs.org';
const GITHUB_PACKAGES = 'https://npm.pkg.github.com';
const VERDACCIO = 'http://localhost:4873';

const good: PublishEnvironment = {
    npmVersion: '11.19.1',
    idToken: true,
    repository: 'MintPlayer/mintplayer-ng-bootstrap',
    workflowFile: 'publish-master.yml',
};
const bad: PublishEnvironment = { npmVersion: '10.9.9', idToken: false };

describe('workflowFileOf', () => {
    it('takes the file name out of GITHUB_WORKFLOW_REF', () => {
        expect(workflowFileOf('MintPlayer/mintplayer-ng-bootstrap/.github/workflows/publish-master.yml@refs/heads/master'))
            .toBe('publish-master.yml');
    });

    it.each([undefined, '', 'not a ref'])('returns undefined for %p', ref => {
        expect(workflowFileOf(ref)).toBeUndefined();
    });
});

describe('versionAtLeast', () => {
    it.each([
        ['11.5.1', true],
        ['11.19.1', true],
        ['12.0.0', true],
        ['11.5.0', false],
        ['10.9.9', false],
        ['11.5.1-pre.0', true],
    ])('%s >= 11.5.1 is %p', (version, expected) => {
        expect(versionAtLeast(version, '11.5.1')).toBe(expected);
    });
});

describe('describeEnvironment', () => {
    it('reads the facts a trusted publisher depends on', () => {
        expect(describeEnvironment({
            ACTIONS_ID_TOKEN_REQUEST_URL: 'https://pipelines.actions.githubusercontent.com/x',
            GITHUB_REPOSITORY: 'MintPlayer/mintplayer-ng-bootstrap',
            GITHUB_WORKFLOW_REF: 'MintPlayer/mintplayer-ng-bootstrap/.github/workflows/publish-master.yml@refs/heads/master',
        }, '11.19.1')).toEqual(good);
    });

    it('reports a job without id-token: write', () => {
        expect(describeEnvironment({}, undefined)).toEqual({
            npmVersion: undefined,
            idToken: false,
            repository: undefined,
            workflowFile: undefined,
        });
    });
});

describe('detectNpmVersion', () => {
    beforeEach(() => jest.clearAllMocks());

    it('returns the version npm prints', async () => {
        mockedExec.getExecOutput.mockResolvedValueOnce({ exitCode: 0, stdout: '11.19.1\n', stderr: '' });
        await expect(detectNpmVersion()).resolves.toBe('11.19.1');
    });

    it('returns undefined when npm fails', async () => {
        mockedExec.getExecOutput.mockResolvedValueOnce({ exitCode: 1, stdout: '', stderr: 'boom' });
        await expect(detectNpmVersion()).resolves.toBeUndefined();
    });

    it('returns undefined when npm is not on PATH', async () => {
        mockedExec.getExecOutput.mockRejectedValueOnce(new Error('Unable to locate executable file: npm'));
        await expect(detectNpmVersion()).resolves.toBeUndefined();
    });
});

describe('tokenlessWarnings', () => {
    it('is silent when trusted publishing can work', () => {
        expect(tokenlessWarnings([registry(NPMJS), registry(GITHUB_PACKAGES, 'ghs_tok')], good, false)).toEqual([]);
    });

    it('warns when the job cannot request an OIDC token', () => {
        const warnings = tokenlessWarnings([registry(NPMJS)], { ...good, idToken: false }, false);
        expect(warnings).toHaveLength(1);
        expect(warnings[0]).toContain('registries[0] (registry.npmjs.org) has no token');
        expect(warnings[0]).toContain('permissions: id-token: write');
    });

    it('warns when npm is too old for trusted publishing', () => {
        const warnings = tokenlessWarnings([registry(NPMJS)], { ...good, npmVersion: '10.9.9' }, false);
        expect(warnings).toEqual([expect.stringContaining('npm 10.9.9 on PATH is older than 11.5.1')]);
    });

    it('warns when the npm version is unknown', () => {
        const warnings = tokenlessWarnings([registry(NPMJS)], { ...good, npmVersion: undefined }, false);
        expect(warnings).toEqual([expect.stringContaining('`npm --version` failed')]);
    });

    it('warns about a tokenless GitHub Packages entry, with its index', () => {
        const warnings = tokenlessWarnings([registry(NPMJS), registry(GITHUB_PACKAGES)], good, false);
        expect(warnings).toEqual([expect.stringContaining('registries[1] (npm.pkg.github.com) has no token, but GitHub Packages has no trusted publishing')]);
    });

    it('ignores entries with a token, and registries that may need no auth', () => {
        expect(tokenlessWarnings([registry(NPMJS, 'npm_tok'), registry(VERDACCIO)], bad, false)).toEqual([]);
    });

    it('is silent in dry-run, which needs no auth', () => {
        expect(tokenlessWarnings([registry(NPMJS), registry(GITHUB_PACKAGES)], bad, true)).toEqual([]);
    });
});

describe('tokenlessHint', () => {
    it('is absent for an entry with a token, and for a registry without trusted publishing', () => {
        expect(tokenlessHint('a', registry(NPMJS, 'npm_tok'), good)).toBeUndefined();
        expect(tokenlessHint('a', registry(VERDACCIO), good)).toBeUndefined();
    });

    it('tells a tokenless GitHub Packages entry to pass github.token', () => {
        expect(tokenlessHint('a', registry(GITHUB_PACKAGES), good)).toContain('"token": "${{ github.token }}"');
    });

    it('names what a trusted publisher on npmjs must match', () => {
        expect(tokenlessHint('@mintplayer/ui-core', registry(NPMJS), good)).toBe([
            'This registry has no token, so npm tried trusted publishing (OIDC). Check:',
            '- permissions: id-token: write (this job: granted)',
            '- npm 11.5.1 or newer on PATH (this job: 11.19.1)',
            '- a trusted publisher on npmjs for @mintplayer/ui-core, naming repository MintPlayer/mintplayer-ng-bootstrap and workflow publish-master.yml',
        ].join('\n'));
    });

    it('falls back to placeholders outside GitHub Actions', () => {
        const hint = tokenlessHint('a', registry(NPMJS), { idToken: false });
        expect(hint).toContain('(this job: MISSING)');
        expect(hint).toContain('(this job: unknown)');
        expect(hint).toContain('naming repository <owner>/<repo> and workflow <file>.yml');
    });
});
