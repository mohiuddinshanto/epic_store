export function initialValidationState(archivePath: string): Record<string, unknown>;
export function stepValidation(state: Record<string, unknown>, options?: { budgetMs?: number; expectedSchemaFingerprint?: string | null }): Promise<Record<string, unknown>>;
export function validateArchive(path: string, options?: Record<string, unknown>): Promise<Record<string, unknown>>;
export function parseCentralDirectory(path: string): Promise<Array<Record<string, unknown>>>;
