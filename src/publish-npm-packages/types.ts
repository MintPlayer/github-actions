export interface RegistryInput {
    url: string;
    /** Missing, null or "" leaves auth to npm: trusted publishing (OIDC) on registry.npmjs.org. */
    token?: string | null;
    access?: 'public' | 'restricted';
    skipDuplicate?: boolean;
    provenance?: boolean;
}

export interface Registry {
    url: string;
    /** undefined: no token, npm authenticates itself (trusted publishing). */
    token?: string;
    access: 'public' | 'restricted';
    skipDuplicate: boolean;
    provenance: boolean;
}

export interface DiscoveredPackage {
    name: string;
    version: string;
    manifestPath: string;
    packageDir: string;
    peerDependencies: Record<string, string>;
    dependencies: Record<string, string>;
}

export type PublishStatus = 'published' | 'skipped' | 'failed';

export interface PublishResult {
    name: string;
    version: string;
    registry: string;
    status: PublishStatus;
    detail?: string;
}

export interface RunInputs {
    folder: string;
    registries: Registry[];
    order?: string[][];
    concurrency: number;
    dryRun: boolean;
}
