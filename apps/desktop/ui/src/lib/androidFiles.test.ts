// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  commitAndroidSaveTarget,
  hasAndroidUsb,
  parseAndroidScan,
  pickAndroidCaptureFolder,
  prepareAndroidSaveTarget,
  resolvePickedFile,
} from './androidFiles';

afterEach(() => {
  delete window.StompAndroid;
});

describe('Android document bridge', () => {
  it('copies content URIs into a readable cache path', () => {
    window.StompAndroid = {
      resolveFileUri: vi.fn(() => '/data/cache/picked-files/Amp.nam'),
      cachePathForName: vi.fn(() => '/data/cache/picked-files/out.zip'),
      copyFileToUri: vi.fn(() => true),
    };
    expect(resolvePickedFile('content://com.android.providers.downloads/Amp')).toBe(
      '/data/cache/picked-files/Amp.nam',
    );
    expect(resolvePickedFile('/tmp/Amp.nam')).toBe('/tmp/Amp.nam');
    expect(window.StompAndroid.resolveFileUri).toHaveBeenCalledTimes(1);
  });

  it('rejects a failed content copy', () => {
    window.StompAndroid = {
      resolveFileUri: () => '',
      cachePathForName: () => '',
      copyFileToUri: () => false,
    };
    expect(() => resolvePickedFile('content://x')).toThrow(
      'Could not copy the selected file',
    );
  });

  it('saves through a cache file and copies it into the chosen URI', () => {
    window.StompAndroid = {
      resolveFileUri: vi.fn(),
      cachePathForName: vi.fn(() => '/data/cache/picked-files/preset-1.zip'),
      copyFileToUri: vi.fn(() => true),
    };
    const target = prepareAndroidSaveTarget(
      'content://com.android.providers.downloads/preset',
      'preset-1.zip',
    );
    expect(target).toEqual({
      rustPath: '/data/cache/picked-files/preset-1.zip',
      contentUri: 'content://com.android.providers.downloads/preset',
    });
    commitAndroidSaveTarget(target);
    expect(window.StompAndroid.copyFileToUri).toHaveBeenCalledWith(
      '/data/cache/picked-files/preset-1.zip',
      'content://com.android.providers.downloads/preset',
    );
  });

  it('leaves normal desktop paths alone', () => {
    const target = prepareAndroidSaveTarget('/tmp/preset.zip', 'preset.zip');
    expect(target).toEqual({ rustPath: '/tmp/preset.zip' });
    commitAndroidSaveTarget(target);
  });

  it('parses and filters an Android tree scan', () => {
    const parsed = parseAndroidScan(
      JSON.stringify({
        root: 'Captures',
        truncated: false,
        files: [
          {
            name: 'Amp.nam',
            relative: 'Amp/Amp.nam',
            kind: 'nam',
            size: 12,
            uri: 'content://tree/Amp.nam',
          },
          {
            name: 'note.txt',
            relative: 'Amp/note.txt',
            kind: 'nam',
            size: 1,
            uri: 'content://tree/note.txt',
          },
          {
            name: 'Cab.wav',
            relative: 'Amp/Cab.wav',
            kind: 'ir',
            size: 8192,
            uri: 'content://tree/Cab.wav',
          },
        ],
      }),
    );
    expect(parsed.root).toBe('Captures');
    expect(parsed.files.map((file) => file.name)).toEqual(['Amp.nam', 'Cab.wav']);
    expect(parsed.files[0]).toMatchObject({ kind: 'nam', uri: 'content://tree/Amp.nam' });
  });

  it('surfaces a revoked or unreadable SAF tree as an error', () => {
    const parsed = parseAndroidScan(
      JSON.stringify({
        root: 'Android folder',
        files: [],
        truncated: false,
        error: 'Could not read the selected folder: access denied',
      }),
    );
    expect(parsed.files).toHaveLength(0);
    expect(parsed.error).toContain('access denied');
  });

  it('detects the Android bridge as USB-capable', () => {
    expect(hasAndroidUsb()).toBe(false);
    window.StompAndroid = {
      resolveFileUri: () => '',
      cachePathForName: () => '',
      copyFileToUri: () => true,
    };
    expect(hasAndroidUsb()).toBe(true);
  });

  it('resolves the folder callback from the Android bridge', async () => {
    window.StompAndroid = {
      resolveFileUri: () => '',
      cachePathForName: () => '',
      copyFileToUri: () => true,
      pickCaptureFolder: () => {
        window.__stompOnCaptureFolder?.('content://tree/root');
        return true;
      },
      scanCaptureTree: () => '',
    };
    await expect(pickAndroidCaptureFolder()).resolves.toBe('content://tree/root');
  });
});
