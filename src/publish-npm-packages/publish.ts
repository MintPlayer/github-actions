import * as core from '@actions/core';
import { PublishEnvironment, registryHost, tokenlessHint } from './preflight';
import { DiscoveredPackage, PublishResult, Registry } from './types';

const NPMJS = 'https://registry.npmjs.org';

let cachedNpmPublish: any;
async function getNpmPublish(): Promise<(opts: any) => Promise<any>> {
    if (!cachedNpmPublish) {
        const mod: any = await import('@jsdevtools/npm-publish');
        cachedNpmPublish = mod.npmPublish;
    }
    return cachedNpmPublish;
}

export async function publishOne(
    pkg: DiscoveredPackage,
    registry: Registry,
    dryRun: boolean,
    env: PublishEnvironment,
): Promise<PublishResult> {
    const label = `${pkg.name}@${pkg.version} -> ${registry.url}`;
    try {
        const npmPublish = await getNpmPublish();
        const result = await npmPublish({
            package: pkg.manifestPath,
            registry: registry.url,
            token: registry.token,
            access: registry.access,
            strategy: registry.skipDuplicate ? 'all' : 'all',
            provenance: registry.provenance,
            dryRun,
            logger: {
                debug: (m: string) => core.debug(`[${label}] ${m}`),
                info: (m: string) => core.info(`[${label}] ${m}`),
                warn: (m: string) => core.warning(`[${label}] ${m}`),
                error: (m: string) => core.error(`[${label}] ${m}`),
            },
        });
        if (result.type === undefined) {
            return {
                name: pkg.name,
                version: pkg.version,
                registry: registry.url,
                status: 'skipped',
                detail: 'already published',
            };
        }
        return {
            name: pkg.name,
            version: pkg.version,
            registry: registry.url,
            status: 'published',
        };
    } catch (e: any) {
        const msg = e?.message ?? String(e);
        if (registry.skipDuplicate && isAlreadyPublishedError(msg)) {
            return {
                name: pkg.name,
                version: pkg.version,
                registry: registry.url,
                status: 'skipped',
                detail: 'already published',
            };
        }
        // Logged here, where it happens: until #14 a failure reached only the step summary and
        // the `failed` output, and the job log never named the package or npm's reason.
        const reason = npmReason(msg);
        const hint = tokenlessHint(pkg.name, registry, env);
        core.error(hint ? `${reason}\n${hint}` : reason, {
            title: `${pkg.name}@${pkg.version} → ${registryHost(registry.url)}`,
        });
        return {
            name: pkg.name,
            version: pkg.version,
            registry: registry.url,
            status: 'failed',
            detail: reason,
        };
    }
}

/**
 * npm's own reason, out of the library's error. The library's message is
 * `Call to "npm publish" exited with non-zero exit code N` followed by npm's stderr, which holds
 * `npm notice` lines, `npm error code <CODE>`, the summary and detail lines, and the path of a
 * debug log that is gone once the job ends. Keeps the `npm error` lines, turns the code into a
 * prefix and drops the log path. A message without `npm error` lines passes through whole.
 */
export function npmReason(message: string): string {
    const lines = message
        .split(/\r?\n/)
        .filter(l => l.startsWith('npm error'))
        .map(l => l.replace(/^npm error ?/, ''))
        .filter(l => !l.startsWith('A complete log of this run can be found in'));
    if (lines.length === 0) return message.trim();

    const codeAt = lines.findIndex(l => /^code \S+$/.test(l));
    if (codeAt >= 0) {
        const code = lines[codeAt].slice('code '.length);
        lines.splice(codeAt, 1);
        if (lines.length === 0) return code;
        lines[0] = `${code}: ${lines[0]}`;
    }
    return lines.join('\n');
}

function isAlreadyPublishedError(msg: string): boolean {
    const m = msg.toLowerCase();
    return (
        m.includes('eexists') ||
        m.includes('epublishconflict') ||
        m.includes('cannot publish over') ||
        m.includes('previously published')
    );
}

export function defaultProvenance(url: string): boolean {
    return url === NPMJS;
}
