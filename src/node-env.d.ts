// Minimal Node.js ambient declarations for trusted-worker modules so TypeScript
// strict checking works cleanly with .orca/types/tsconfig.json (without requiring @types/node).

declare module 'node:child_process' {
  export interface ExecFileOptions {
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
  export function existsSync(path: string): boolean
}

declare const process: {
  env: Record<string, string | undefined>
}
