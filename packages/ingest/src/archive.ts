export type ArchiveEntry = { path: string; bytes: Buffer };

export type ArchiveReadResult = {
  entries: ArchiveEntry[];
  /** Entries the reader refused, with the reason, so a compound drop can report what it did not read. */
  skipped: { path: string; reason: string }[];
};

const EOCD_SIGNATURE = 0x06054b50;
const CENTRAL_SIGNATURE = 0x02014b50;
const LOCAL_SIGNATURE = 0x04034b50;

export function isZipFile(filename: string, mediaType: string, bytes?: Buffer): boolean {
  if (bytes && bytes.length >= 4 && bytes.readUInt32LE(0) === LOCAL_SIGNATURE) return true;
  const type = mediaType.toLowerCase();
  return filename.toLowerCase().endsWith(".zip") || type === "application/zip" || type === "application/x-zip-compressed";
}

/**
 * Reads a ZIP archive from its central directory. Only the two compression methods every
 * archiver emits (stored, deflate) are supported; anything else is reported as skipped rather
 * than guessed at. Entries are bounded so a hostile archive cannot inflate the ledger.
 */
// zlib is loaded on first use so this module can sit in a bundle shared with the browser workbench,
// which never reads archives itself.
export async function readZip(bytes: Buffer, options?: { maxEntries?: number; maxEntryBytes?: number; maxTotalBytes?: number }): Promise<ArchiveReadResult> {
  const { inflateRawSync } = await import("node:zlib");
  const maxEntries = options?.maxEntries ?? 400;
  const maxEntryBytes = options?.maxEntryBytes ?? 2 * 1024 * 1024;
  const maxTotalBytes = options?.maxTotalBytes ?? 128 * 1024 * 1024;
  const entries: ArchiveEntry[] = [];
  const skipped: { path: string; reason: string }[] = [];
  let totalBytes = 0;

  const eocd = findEndOfCentralDirectory(bytes);
  if (eocd < 0) throw new Error("Not a ZIP archive: the end-of-central-directory record is missing.");
  const count = bytes.readUInt16LE(eocd + 10);
  const centralOffset = bytes.readUInt32LE(eocd + 16);
  let cursor = centralOffset;

  for (let index = 0; index < count; index += 1) {
    if (cursor + 46 > bytes.length || bytes.readUInt32LE(cursor) !== CENTRAL_SIGNATURE) break;
    const method = bytes.readUInt16LE(cursor + 10);
    const compressedSize = bytes.readUInt32LE(cursor + 20);
    const uncompressedSize = bytes.readUInt32LE(cursor + 24);
    const nameLength = bytes.readUInt16LE(cursor + 28);
    const extraLength = bytes.readUInt16LE(cursor + 30);
    const commentLength = bytes.readUInt16LE(cursor + 32);
    const localOffset = bytes.readUInt32LE(cursor + 42);
    const path = bytes.subarray(cursor + 46, cursor + 46 + nameLength).toString("utf8");
    cursor += 46 + nameLength + extraLength + commentLength;

    if (path.endsWith("/")) continue;
    if (entries.length >= maxEntries) {
      skipped.push({ path, reason: `archive limit of ${maxEntries} files reached` });
      continue;
    }
    if (uncompressedSize > maxEntryBytes) {
      skipped.push({ path, reason: `${Math.round(uncompressedSize / 1024)} KB exceeds the ${Math.round(maxEntryBytes / 1024)} KB per-file limit` });
      continue;
    }
    if (method !== 0 && method !== 8) {
      skipped.push({ path, reason: `compression method ${method} is not supported` });
      continue;
    }
    if (localOffset + 30 > bytes.length || bytes.readUInt32LE(localOffset) !== LOCAL_SIGNATURE) {
      skipped.push({ path, reason: "local header is missing or corrupt" });
      continue;
    }
    const localNameLength = bytes.readUInt16LE(localOffset + 26);
    const localExtraLength = bytes.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLength + localExtraLength;
    const compressed = bytes.subarray(dataStart, dataStart + compressedSize);
    // The declared size above is the archive's own word. The limits are enforced on what comes out:
    // inflation stops at the per-file limit, and the running total stops the archive as a whole.
    const overLimit = `unpacks to more than the ${Math.round(maxEntryBytes / 1024)} KB per-file limit (the archive declared ${uncompressedSize} bytes)`;
    let data: Buffer;
    try {
      data = method === 0 ? Buffer.from(compressed) : inflateRawSync(compressed, { maxOutputLength: maxEntryBytes });
    } catch (error) {
      const tooLarge = (error as { code?: unknown } | null)?.code === "ERR_BUFFER_TOO_LARGE";
      skipped.push({ path, reason: tooLarge ? overLimit : `could not inflate: ${error instanceof Error ? error.message : String(error)}` });
      continue;
    }
    if (data.length > maxEntryBytes) {
      skipped.push({ path, reason: overLimit });
      continue;
    }
    if (totalBytes + data.length > maxTotalBytes) {
      skipped.push({ path, reason: `archive limit of ${Math.round(maxTotalBytes / (1024 * 1024))} MB of unpacked data reached` });
      continue;
    }
    totalBytes += data.length;
    entries.push({ path: normalizeArchivePath(path), bytes: data });
  }
  return { entries, skipped };
}

function findEndOfCentralDirectory(bytes: Buffer): number {
  const floor = Math.max(0, bytes.length - 22 - 65_535);
  for (let index = bytes.length - 22; index >= floor; index -= 1) {
    if (bytes.readUInt32LE(index) === EOCD_SIGNATURE) return index;
  }
  return -1;
}

/** Strips a leading "./", backslashes, and any ".." segments so archive paths cannot escape their root. */
export function normalizeArchivePath(path: string): string {
  return path
    .replace(/\\/g, "/")
    .split("/")
    .filter((segment) => segment && segment !== "." && segment !== "..")
    .join("/");
}
