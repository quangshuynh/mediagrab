// Types for package-check.mjs, which runs under plain Node.

export declare const EXPECTED_MANIFEST: {
  permissions: string[];
  optional_permissions: string[];
  optional_host_permissions: string[];
};
export declare const RUNTIME_FILES: string[];
export declare const MAX_UNPACKED_BYTES: number;

export declare function readZip(archive: Uint8Array): Map<string, Buffer>;
export declare function checkPackage(
  files: Map<string, Uint8Array>,
  options: { version: string },
): string[];
export declare function sha256(data: Uint8Array): string;
export declare function checkChecksums(sums: string, packages: Map<string, Uint8Array>): string[];
