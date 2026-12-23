// The few Node APIs used here, so `tsc` needs no downloaded typings.
declare module 'node:crypto' {
  interface Hash {
    update(text: string): Hash
    digest(as: 'hex'): string
  }
  export function createHash(name: 'sha256'): Hash
}
declare module 'node:os' {
  export function homedir(): string
}
declare module 'node:path' {
  export function join(...parts: string[]): string
}
declare module 'node:fs/promises' {
  export interface FileHandle {
    read(into: Uint8Array, offset: number, length: number, position: number): Promise<{ bytesRead: number }>
    stat(): Promise<{ size: number; ino: number; mtimeMs: number; isFile(): boolean }>
    close(): Promise<void>
  }
  export function open(path: string, flags: number): Promise<FileHandle>
  export function readdir(path: string, o: { withFileTypes: true }): Promise<{ name: string; isDirectory(): boolean }[]>
  export function readFile(path: URL, encoding: 'utf8'): Promise<string>
  export function lstat(path: string): Promise<{ size: number; ino: number; mtimeMs: number; isFile(): boolean }>
}
declare module 'node:fs' {
  export const constants: { O_RDONLY: number; O_NOFOLLOW?: number }
}
interface Buffer extends Uint8Array {
  copy(into: Uint8Array, at: number, from: number, to: number): number
  subarray(from?: number, to?: number): Buffer
  indexOf(byte: number, from?: number): number
  lastIndexOf(what: number | string, from?: number): number
  toString(encoding?: 'utf8', from?: number, to?: number): string
}
declare const Buffer: {
  alloc(size: number): Buffer
  from(data: string | Uint8Array): Buffer
  concat(parts: Uint8Array[]): Buffer
  byteLength(text: string): number
}
