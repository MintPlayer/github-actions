import * as core from '@actions/core';
import { npmPublish } from '@jsdevtools/npm-publish';
import { PublishEnvironment } from './preflight';
import { npmReason, publishOne } from './publish';
import { DiscoveredPackage, Registry } from './types';

jest.mock('@actions/core');
jest.mock('@jsdevtools/npm-publish', () => ({ npmPublish: jest.fn() }));
const mockedCore = core as jest.Mocked<typeof core>;
const mockedPublish = npmPublish as jest.MockedFunction<typeof npmPublish>;

// Recorded in spike S2 (PRD-publish-npm-packages-oidc.md §6.5): the message of the NpmCallError that
// @jsdevtools/npm-publish 4.1.5 throws when npm 11 fails under `--json`. Only the debug-log path
// is changed, to a runner-like one.
const ENEEDAUTH = [
    'Call to "npm publish" exited with non-zero exit code 1',
    'npm error code ENEEDAUTH',
    'npm error need auth This command requires you to be logged in to http://localhost:4873/',
    'npm error need auth You need to authorize this machine using `npm adduser`',
    'npm error A complete log of this run can be found in: /home/runner/.npm/_logs/2026-12-04T12_04_55_626Z-debug-0.log',
    '',
].join('\n');
const E401 = [
    'Call to "npm publish" exited with non-zero exit code 1',
    'npm notice Publishing to http://localhost:4873/ with tag latest and public access',
    'npm error code E401',
    'npm error Unable to authenticate, your authentication token seems to be invalid.',
    'npm error To correct this please try logging in again with:',
    'npm error   npm login',
    'npm error A complete log of this run can be found in: /home/runner/.npm/_logs/2026-12-04T12_04_59_670Z-debug-0.log',
    '',
].join('\n');
const E403 = [
    'Call to "npm publish" exited with non-zero exit code 1',
    'npm notice Publishing to http://localhost:4873/ with tag latest and public access',
    'npm error code E403',
    'npm error 403 403 Forbidden - PUT http://localhost:4873/@locked%2fthing - user bob is not allowed to publish package @locked/thing',
    'npm error 403 In most cases, you or one of your dependencies are requesting a package version that is forbidden by your security policy, or on a server you do not have access to.',
    'npm error A complete log of this run can be found in: /home/runner/.npm/_logs/2026-12-04T12_05_01_615Z-debug-0.log',
    '',
].join('\n');

describe('npmReason', () => {
    it('keeps npm\'s error lines, with the code as a prefix', () => {
        expect(npmReason(ENEEDAUTH)).toBe([
            'ENEEDAUTH: need auth This command requires you to be logged in to http://localhost:4873/',
            'need auth You need to authorize this machine using `npm adduser`',
        ].join('\n'));
    });

    it.each([['E401', E401], ['E403', E403]])('drops the call line, the notices and the log path (%s)', (code, message) => {
        const reason = npmReason(message);
        expect(reason.startsWith(`${code}: `)).toBe(true);
        expect(reason).not.toMatch(/Call to "npm publish"|npm notice|A complete log|npm error/);
    });

    it('passes a message without npm error lines through whole', () => {
        expect(npmReason('connect ECONNREFUSED 127.0.0.1:4873\n')).toBe('connect ECONNREFUSED 127.0.0.1:4873');
    });

    it('keeps a bare code when npm printed nothing else', () => {
        expect(npmReason('npm error code E500')).toBe('E500');
    });
});

describe('publishOne', () => {
    const pkg: DiscoveredPackage = {
        name: '@mintplayer/ui-core',
        version: '1.11.0',
        manifestPath: '/w/dist/libs/ui-core/package.json',
        packageDir: '/w/dist/libs/ui-core',
        peerDependencies: {},
        dependencies: {},
    };
    const tokenless: Registry = {
        url: 'https://registry.npmjs.org',
        token: undefined,
        access: 'public',
        skipDuplicate: true,
        provenance: true,
    };
    const withToken: Registry = { ...tokenless, token: 'npm_tok' };
    const env: PublishEnvironment = {
        npmVersion: '11.19.1',
        idToken: true,
        repository: 'MintPlayer/mintplayer-ng-bootstrap',
        workflowFile: 'publish-master.yml',
    };
    const title = { title: '@mintplayer/ui-core@1.11.0 → registry.npmjs.org' };

    beforeEach(() => jest.clearAllMocks());

    it('passes an entry with a token exactly the options it passed before #14', async () => {
        mockedPublish.mockResolvedValueOnce({ type: 'public' } as any);

        const result = await publishOne(pkg, withToken, false, env);

        expect(mockedPublish).toHaveBeenCalledTimes(1);
        expect(mockedPublish).toHaveBeenCalledWith({
            package: '/w/dist/libs/ui-core/package.json',
            registry: 'https://registry.npmjs.org',
            token: 'npm_tok',
            access: 'public',
            strategy: 'all',
            provenance: true,
            dryRun: false,
            logger: expect.any(Object),
        });
        expect(result.status).toBe('published');
    });

    it('passes no token for a tokenless entry, leaving auth to npm', async () => {
        mockedPublish.mockResolvedValueOnce({ type: 'public' } as any);

        await publishOne(pkg, tokenless, false, env);

        const options = mockedPublish.mock.calls[0][0];
        expect('token' in options && options.token !== undefined).toBe(false);
    });

    it('logs a failure as an error naming the package, the version, the registry and npm\'s reason', async () => {
        mockedPublish.mockRejectedValueOnce(new Error(E401));

        const result = await publishOne(pkg, withToken, false, env);

        expect(result).toEqual({
            name: '@mintplayer/ui-core',
            version: '1.11.0',
            registry: 'https://registry.npmjs.org',
            status: 'failed',
            detail: npmReason(E401),
        });
        expect(mockedCore.error).toHaveBeenCalledTimes(1);
        // A token entry gets no trusted-publishing hint: its failure is about the token.
        expect(mockedCore.error).toHaveBeenCalledWith(npmReason(E401), title);
    });

    it('adds the trusted-publishing hint to a tokenless failure', async () => {
        mockedPublish.mockRejectedValueOnce(new Error(ENEEDAUTH));

        await publishOne(pkg, tokenless, false, { ...env, idToken: false });

        const [message, properties] = mockedCore.error.mock.calls[0];
        expect(properties).toEqual(title);
        expect(message).toContain('ENEEDAUTH: need auth');
        expect(message).toContain('npm tried trusted publishing (OIDC)');
        expect(message).toContain('permissions: id-token: write (this job: MISSING)');
        expect(message).toContain('(this job: 11.19.1)');
        expect(message).toContain('for @mintplayer/ui-core, naming repository MintPlayer/mintplayer-ng-bootstrap and workflow publish-master.yml');
    });

    it('skips an already-published version without an error', async () => {
        mockedPublish.mockRejectedValueOnce(new Error('npm error code EPUBLISHCONFLICT\nnpm error Cannot publish over existing version.'));

        const result = await publishOne(pkg, tokenless, false, env);

        expect(result.status).toBe('skipped');
        expect(mockedCore.error).not.toHaveBeenCalled();
    });
});
