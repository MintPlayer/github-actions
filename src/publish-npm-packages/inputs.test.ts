import * as core from '@actions/core';
import { parseInputs, validateRegistry } from './inputs';

jest.mock('@actions/core');
const mockedCore = core as jest.Mocked<typeof core>;

const NPMJS = 'https://registry.npmjs.org';

describe('validateRegistry', () => {
    it('accepts an entry without a token (#14)', () => {
        expect(validateRegistry({ url: NPMJS }, 0)).toEqual({
            url: NPMJS,
            token: undefined,
            access: 'public',
            skipDuplicate: true,
            provenance: true,
        });
    });

    // "" is what `"${{ secrets.X }}"` becomes when the secret does not exist.
    it.each([['an empty string', ''], ['null', null]])('treats %s as no token', (_, token) => {
        expect(validateRegistry({ url: NPMJS, token }, 0).token).toBeUndefined();
    });

    it('keeps a token', () => {
        expect(validateRegistry({ url: NPMJS, token: 'npm_tok' }, 0).token).toBe('npm_tok');
    });

    it.each([42, true, {}, ['tok']])('rejects a token of type %p', token => {
        expect(() => validateRegistry({ url: NPMJS, token }, 3)).toThrow('registries[3].token must be a string when given');
    });

    it('still rejects a non-http url', () => {
        expect(() => validateRegistry({ url: 'ftp://example.com' }, 0)).toThrow('registries[0].url must be an http(s) URL');
    });
});

describe('parseInputs', () => {
    beforeEach(() => jest.clearAllMocks());

    function givenInputs(inputs: Record<string, string>): void {
        mockedCore.getInput.mockImplementation((name: string) => inputs[name] ?? '');
    }

    it('masks only the tokens that are present', () => {
        givenInputs({
            folder: 'dist/libs',
            registries: JSON.stringify([
                { url: NPMJS },
                { url: 'https://npm.pkg.github.com', token: 'ghs_tok' },
                { url: 'https://example.com', token: '' },
            ]),
        });

        const inputs = parseInputs();

        expect(inputs.registries.map(r => r.token)).toEqual([undefined, 'ghs_tok', undefined]);
        expect(mockedCore.setSecret).toHaveBeenCalledTimes(1);
        expect(mockedCore.setSecret).toHaveBeenCalledWith('ghs_tok');
    });
});
