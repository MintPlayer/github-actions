import * as core from '@actions/core';
import { parseInputs } from './inputs';
import { run } from './main';

async function main(): Promise<void> {
    try {
        const inputs = parseInputs();
        await run(inputs);
    } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        core.setFailed(msg);
    }
}

main();
