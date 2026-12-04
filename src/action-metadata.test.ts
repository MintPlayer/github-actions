import * as fs from 'fs';
import * as path from 'path';
import { parse } from 'yaml';

/**
 * The runner evaluates every `${{ }}` in an action.yml while it loads the file, which for a
 * remote action is at "Set up job", before the job's first step. A field without an
 * expression context fails the load, and with it the whole job:
 *
 *   Unrecognized named-value: 'github'. Located at position 1 within expression: github.token
 *
 * That is #17: an input description of publish-npm-packages said `pass "${{ github.token }}"
 * there`, so every job pinning publish-npm-packages-v1.2.0 failed. Nothing else in CI loads
 * these files the way the runner does: a local `uses: ./x` is loaded only when its step runs.
 *
 * The contexts below are those of the runner's schema for action.yml,
 * src/Runner.Worker/action_yaml.json in actions/runner. Every field it gives no context (name,
 * description, author, branding, every input field but `default`, `pre-if`, `post-if`, a
 * step's `id` and `uses`) takes no expression at all.
 */

const ROOT = path.join(__dirname, '..');

const INPUT_DEFAULT = ['github', 'strategy', 'matrix', 'job', 'runner', 'hashFiles'];
const OUTPUT_VALUE = ['github', 'strategy', 'matrix', 'steps', 'inputs', 'job', 'runner', 'env'];
const CONTAINER = ['inputs'];
const STEP = ['github', 'inputs', 'strategy', 'matrix', 'steps', 'job', 'runner', 'env', 'hashFiles'];
const STEP_IF = [...STEP, 'always', 'failure', 'cancelled', 'success'];
const STEP_FIELDS = new Set(['name', 'run', 'shell', 'working-directory', 'continue-on-error', 'env', 'with']);

/** Functions every expression may call, whatever its context. */
const BUILT_IN = ['contains', 'startsWith', 'endsWith', 'format', 'join', 'toJSON', 'fromJSON'];
const LITERALS = ['true', 'false', 'null', 'NaN', 'Infinity'];

/** The named values and functions allowed at `at`, or undefined where no expression is. */
function contextAt(at: (string | number)[]): string[] | undefined {
    const [section, , field] = at;
    if (section === 'inputs' && field === 'default' && at.length === 3) return INPUT_DEFAULT;
    if (section === 'outputs' && field === 'value' && at.length === 3) return OUTPUT_VALUE;
    if (section !== 'runs') return undefined;
    if (at[1] === 'args' || at[1] === 'env') return CONTAINER;
    if (at[1] === 'steps' && at.length >= 4) {
        if (at[3] === 'if') return STEP_IF;
        if (STEP_FIELDS.has(String(at[3]))) return STEP;
    }
    return undefined;
}

/** Named values (`github`) and called functions (`hashFiles`) of one expression. */
function identifiers(expression: string): string[] {
    // A string literal is data, and '' is an escaped quote inside one.
    const code = expression.replace(/'(?:[^']|'')*'/g, "''");
    // A name right after a '.' is a property, not a named value.
    return [...code.matchAll(/(^|[^.\w-])([A-Za-z_][\w-]*)/g)]
        .map((m) => m[2])
        .filter((name) => !LITERALS.some((literal) => literal.toLowerCase() === name.toLowerCase()));
}

function problems(file: string, text = fs.readFileSync(path.join(ROOT, file), 'utf8')): string[] {
    const found: string[] = [];

    const walk = (node: unknown, at: (string | number)[]) => {
        if (Array.isArray(node)) {
            node.forEach((item, i) => walk(item, [...at, i]));
        } else if (node !== null && typeof node === 'object') {
            Object.entries(node).forEach(([key, value]) => walk(value, [...at, key]));
        } else if (typeof node === 'string' && node.includes('${{')) {
            const where = `${file}: ${at.join('.')}`;
            const allowed = contextAt(at);
            if (!allowed) {
                found.push(`${where} takes no expression`);
                return;
            }
            const known = [...allowed, ...BUILT_IN].map((name) => name.toLowerCase());
            for (const [, expression] of node.matchAll(/\$\{\{([\s\S]*?)\}\}/g)) {
                for (const name of identifiers(expression)) {
                    if (!known.includes(name.toLowerCase())) found.push(`${where} cannot use '${name}'`);
                }
            }
        }
    };

    walk(parse(text), []);
    return found;
}

const actionFiles = fs.readdirSync(ROOT, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name !== 'node_modules')
    .flatMap((entry) => ['action.yml', 'action.yaml'].map((name) => `${entry.name}/${name}`))
    .filter((file) => fs.existsSync(path.join(ROOT, file)));

describe('every action.yml', () => {
    it('is found', () => {
        // Guards the scan itself: an empty list would pass every check below.
        expect(actionFiles).toEqual(expect.arrayContaining([
            'compile-ts-action/action.yml',
            'publish-npm-packages/action.yml',
        ]));
    });

    it.each(actionFiles)('%s uses expressions only where the runner allows them', (file) => {
        expect(problems(file)).toEqual([]);
    });
});

describe('the check itself', () => {
    it('rejects the description that broke publish-npm-packages-v1.2.0 (#17)', () => {
        const text = [
            'inputs:',
            '  registries:',
            '    description: |',
            '      GitHub Packages has no trusted publishing: pass "${{ github.token }}" there.',
        ].join('\n');

        expect(problems('action.yml', text)).toEqual(['action.yml: inputs.registries.description takes no expression']);
    });

    it('rejects a context the field does not have', () => {
        const text = 'inputs:\n  dir:\n    default: ${{ steps.build.outputs.dir }}\n';

        expect(problems('action.yml', text)).toEqual(["action.yml: inputs.dir.default cannot use 'steps'"]);
    });

    it('finds named values and functions, not properties', () => {
        expect(identifiers(" steps.build.outputs.dir || format('{0}', github.token) ")).toEqual(['steps', 'format', 'github']);
    });

    it('ignores literals and the text of string literals', () => {
        expect(identifiers(" inputs.mode == 'verify' && true || 'it''s github' ")).toEqual(['inputs']);
    });
});
