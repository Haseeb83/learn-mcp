// Types for migrate.mjs, so the TypeScript test setup can import it.
export function migrate(connectionString: string, log?: (line: string) => void): Promise<void>;
