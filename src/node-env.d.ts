// Minimal Node.js ambient declarations for trusted-worker modules so TypeScript
// strict checking works cleanly with .orca/types/tsconfig.json (without requiring @types/node).

declare module 'node:child_process' {
  export interface ExecFileOptions {
    signal?: AbortSignal
    timeout?: number
    maxBuffer?: number
    encoding?: string
    env?: Record<string, string | undefined>
  }
  export interface ExecFileException extends Error {
    code?: string | number | null
    killed?: boolean
    signal?: string | null
  }
  export function execFile(
    file: string,
    args: readonly string[],
    options: ExecFileOptions,
    callback: (error: ExecFileException | null, stdout: string, stderr: string) => void
  ): { stdin?: { on(event: 'error', callback: () => void): void; end(value: string): void }; kill?: (signal?: string) => void }
}

declare module 'node:fs' {
  // Only existence checks are synchronous.
  export function existsSync(path: string): boolean
}

declare const process: {
  env: Record<string, string | undefined>
}

declare module 'node:crypto' {
  export function createHash(name: string): { update(data: string): { digest(encoding: 'hex'): string } }
}

declare module 'node:fs/promises' {
  export function readFile(path: string, encoding: 'utf8'): Promise<string>
}
declare module 'node:os' {
  export function homedir(): string
}

declare module 'node:zlib' {
  export function gzipSync(value: string): { toString(encoding: 'base64'): string }
  export function gunzipSync(input: Uint8Array, options: { maxOutputLength: number }): { toString(encoding: 'utf8'): string }
}
declare module 'node:buffer' {
  export const Buffer: { from(value: string, encoding: 'base64'): Uint8Array }
}
