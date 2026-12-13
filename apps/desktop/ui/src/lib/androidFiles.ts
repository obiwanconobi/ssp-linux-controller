/**
 * Android document-picker bridge.
 *
 * Tauri's dialog plugin returns `content://` URIs. The Rust uploader reads
 * normal filesystem paths, so MainActivity exposes a small synchronous bridge
 * that copies picked content into app cache and copies app-cache outputs back
 * into a selected content URI.
 */
interface AndroidFileBridge {
  resolveFileUri(uri: string): string;
  cachePathForName(name: string): string;
  copyFileToUri(sourcePath: string, uri: string): boolean;
  pickCaptureFolder?(): boolean;
  selectedCaptureTree?(): string;
  scanCaptureTree?(uri: string): string;
}

declare global {
  interface Window {
    StompAndroid?: AndroidFileBridge;
    __stompOnCaptureFolder?: (uri: string) => void;
  }
}

export interface AndroidScanFile {
  name: string;
  relative: string;
  kind: 'nam' | 'pnam' | 'ir' | 'vxamp';
  size: number;
  uri: string;
}

export interface AndroidScan {
  root: string;
  files: AndroidScanFile[];
  truncated: boolean;
  error?: string;
}

const CAPTURE_EXTENSIONS = new Set(['nam', 'pnam', 'wav', 'vxamp', 'vxam']);
const CAPTURE_KINDS = new Set(['nam', 'pnam', 'ir', 'vxamp']);

export const hasAndroidUsb = (): boolean =>
  typeof window !== 'undefined' && Boolean(window.StompAndroid);

export const hasAndroidSaf = (): boolean => {
  const candidate = typeof window !== 'undefined' ? window.StompAndroid : undefined;
  return Boolean(candidate?.pickCaptureFolder && candidate?.scanCaptureTree);
};

/** Validate the Kotlin tree scan and drop anything that is not a capture. */
export const parseAndroidScan = (raw: string): AndroidScan => {
  const parsed = JSON.parse(raw) as {
    root?: unknown;
    files?: unknown;
    truncated?: unknown;
    error?: unknown;
  };
  const files: AndroidScanFile[] = [];
  if (Array.isArray(parsed.files)) {
    for (const entry of parsed.files) {
      if (!entry || typeof entry !== 'object') continue;
      const file = entry as Record<string, unknown>;
      const name = typeof file.name === 'string' ? file.name : '';
      const relative = typeof file.relative === 'string' ? file.relative : name;
      const kind = typeof file.kind === 'string' ? file.kind : '';
      const uri = typeof file.uri === 'string' ? file.uri : '';
      const size = typeof file.size === 'number' ? file.size : 0;
      const extension = name.includes('.') ? name.split('.').pop()?.toLowerCase() : '';
      if (!name || !uri || !CAPTURE_KINDS.has(kind) || !CAPTURE_EXTENSIONS.has(extension ?? '')) {
        continue;
      }
      files.push({
        name,
        relative,
        kind: kind as AndroidScanFile['kind'],
        size,
        uri,
      });
    }
  }
  return {
    root: typeof parsed.root === 'string' && parsed.root ? parsed.root : 'Android folder',
    files,
    truncated: parsed.truncated === true,
    error: typeof parsed.error === 'string' && parsed.error ? parsed.error : undefined,
  };
};

/** Ask Android for a document tree and resolve the URI from the JS callback. */
export const pickAndroidCaptureFolder = (): Promise<string> => {
  const pick = typeof window !== 'undefined'
    ? window.StompAndroid?.pickCaptureFolder
    : undefined;
  if (!pick) {
    return Promise.reject(new Error('Android folder picker is unavailable'));
  }
  return new Promise<string>((resolve, reject) => {
    window.__stompOnCaptureFolder = (uri) => {
      window.__stompOnCaptureFolder = undefined;
      resolve(uri);
    };
    if (!pick()) {
      window.__stompOnCaptureFolder = undefined;
      reject(new Error('Android folder picker did not start'));
    }
  });
};

export const isAndroidContentUri = (path: string): boolean =>
  /^content:\/\//i.test(path);

const bridge = (): AndroidFileBridge => {
  const candidate = typeof window !== 'undefined' ? window.StompAndroid : undefined;
  if (!candidate) {
    throw new Error(
      'Android file bridge is unavailable; rebuild/restart the app to enable the picker',
    );
  }
  return candidate;
};

/** Turn a picked content:// URI into a readable cache path. */
export const resolvePickedFile = (path: string): string => {
  if (!isAndroidContentUri(path)) return path;
  const resolved = bridge().resolveFileUri(path);
  if (!resolved) {
    throw new Error('Could not copy the selected file into app storage');
  }
  return resolved;
};

export interface SaveTarget {
  /** Path passed to the Rust download/export command. */
  rustPath: string;
  /** Content URI to copy into after the Rust command succeeds. */
  contentUri?: string;
}

/** Choose the path the Rust side should write, and remember the content URI. */
export const prepareAndroidSaveTarget = (
  selected: string,
  cacheFileName: string,
): SaveTarget => {
  if (!isAndroidContentUri(selected)) return { rustPath: selected };
  const rustPath = bridge().cachePathForName(cacheFileName);
  if (!rustPath) {
    throw new Error('Could not allocate a temporary save file');
  }
  return { rustPath, contentUri: selected };
};

/** Copy the finished cache file into the user-selected content URI. */
export const commitAndroidSaveTarget = (target: SaveTarget): void => {
  if (!target.contentUri) return;
  if (!bridge().copyFileToUri(target.rustPath, target.contentUri)) {
    throw new Error('Could not save the file to the selected location');
  }
};
