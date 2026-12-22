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
  export const constants: { O_RDONLY: number; O_NOFOLLOW: number; O_NONBLOCK: number; X_OK: number }
  export function realpathSync(path: string): string
  export function accessSync(path: string, mode: number): void
  export function statSync(path: string): { isFile(): boolean }
  export function existsSync(path: string): boolean
}

declare const process: {
  platform: string
  getuid?: () => number
  env: Record<string, string | undefined>
}

declare module 'node:crypto' {
  export function createHash(name: string): { update(data: string): { digest(encoding: 'hex'): string } }
}

declare module 'node:fs/promises' {
  export function open(path: string, flags: number): Promise<{
    stat(): Promise<{ isFile(): boolean; size: number; mode: number; uid: number }>
    read(buffer: Uint8Array, offset: number, length: number, position: null): Promise<{ bytesRead: number }>
    close(): Promise<void>
  }>
  export function mkdtemp(prefix: string): Promise<string>
  export function writeFile(path: string, data: string, options?: { mode?: number }): Promise<void>
  export function chmod(path: string, mode: number): Promise<void>
  export function symlink(target: string, path: string): Promise<void>
  export function rm(path: string, options: { recursive: boolean; force: boolean }): Promise<void>
  export function readFile(path: string, encoding: 'utf8'): Promise<string>
}
declare module 'node:os' {
  export function tmpdir(): string
  export function homedir(): string
}

declare module 'node:zlib' {
  export function gzipSync(value: string): { toString(encoding: 'base64'): string }
  export function gunzipSync(input: Uint8Array, options: { maxOutputLength: number }): { toString(encoding: 'utf8'): string }
}
declare module 'node:buffer' {
  export const Buffer: { from(value: string, encoding: 'base64'): Uint8Array }
}
