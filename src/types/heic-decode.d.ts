// heic-decode has no types of its own. Only what src/lib/pdf/files.ts uses.
declare module "heic-decode" {
  type Decoded = { width: number; height: number; data: Uint8ClampedArray };
  type Waiting = { width: number; height: number; decode: () => Promise<Decoded> };
  export function all(input: { buffer: Uint8Array }): Promise<Waiting[] & { dispose: () => void }>;
}
