import * as core from '@actions/core';
import { defaultProvenance } from './publish';
import { Registry, RegistryInput, RunInputs } from './types';

// Lives apart from index.ts, which runs the action the moment it is loaded: a test can import
// this module without publishing anything.

export function parseInputs(): RunInputs {
    const folder = core.getInput('folder', { required: true });

    const registriesRaw = core.getInput('registries', { required: true });
    let parsed: unknown;
    try {
        parsed = JSON.parse(registriesRaw);
    } catch (e) {
        throw new Error(`'registries' is not valid JSON: ${(e as Error).message}`);
    }
    if (!Array.isArray(parsed)) {
        throw new Error(`'registries' must be a JSON array`);
    }
    const registries: Registry[] = parsed.map((r, i) => validateRegistry(r, i));
    // An empty string must not reach setSecret: there is nothing to mask.
    for (const r of registries) if (r.token) core.setSecret(r.token);

    let order: string[][] | undefined;
    const orderRaw = core.getInput('order');
    if (orderRaw) {
        let parsedOrder: unknown;
        try {
            parsedOrder = JSON.parse(orderRaw);
        } catch (e) {
            throw new Error(`'order' is not valid JSON: ${(e as Error).message}`);
        }
        if (!Array.isArray(parsedOrder) || !parsedOrder.every(g => Array.isArray(g) && g.every(s => typeof s === 'string'))) {
            throw new Error(`'order' must be a JSON array of string arrays`);
        }
        order = parsedOrder as string[][];
    }

    const concurrencyRaw = core.getInput('concurrency') || '4';
    const concurrency = parseInt(concurrencyRaw, 10);
    if (!Number.isFinite(concurrency) || concurrency < 1) {
        throw new Error(`'concurrency' must be a positive integer, got '${concurrencyRaw}'`);
    }

    const dryRun = (core.getInput('dry-run') || 'false').toLowerCase() === 'true';

    return { folder, registries, order, concurrency, dryRun };
}

export function validateRegistry(raw: unknown, i: number): Registry {
    if (!raw || typeof raw !== 'object') {
        throw new Error(`registries[${i}] must be an object`);
    }
    const r = raw as Partial<RegistryInput>;
    if (typeof r.url !== 'string' || !/^https?:\/\//.test(r.url)) {
        throw new Error(`registries[${i}].url must be an http(s) URL`);
    }
    // Optional since #14: without a token, npm exchanges the job's OIDC token itself.
    const rawToken: unknown = r.token;
    if (rawToken !== undefined && rawToken !== null && typeof rawToken !== 'string') {
        throw new Error(`registries[${i}].token must be a string when given`);
    }
    // "" is what `"${{ secrets.X }}"` becomes for a missing secret: treat it as no token.
    const token = typeof rawToken === 'string' && rawToken !== '' ? rawToken : undefined;
    const access = r.access ?? 'public';
    if (access !== 'public' && access !== 'restricted') {
        throw new Error(`registries[${i}].access must be 'public' or 'restricted'`);
    }
    return {
        url: r.url,
        token,
        access,
        skipDuplicate: r.skipDuplicate ?? true,
        provenance: r.provenance ?? defaultProvenance(r.url),
    };
}
