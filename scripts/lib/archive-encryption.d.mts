export function decryptArchiveFile(inputPath: string, outputPath: string, passphrase: string): Promise<unknown>;
export function encryptArchiveFile(inputPath: string, outputPath: string, passphrase: string): Promise<unknown>;
export function isEncryptedArchiveFile(path: string): Promise<boolean>;
