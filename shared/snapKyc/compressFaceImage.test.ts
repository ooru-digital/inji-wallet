import {exists, moveFile, readFile, unlink, writeFile} from 'react-native-fs';
import {
  toDecodableImageBase64,
  allPortraitsUsable,
  hasInsecurePortraitLink,
  prefetchPortraits,
  resolvePortraitImages,
} from './compressFaceImage';

jest.mock('react-native-fs', () => ({
  CachesDirectoryPath: '/caches',
  exists: jest.fn().mockResolvedValue(false),
  mkdir: jest.fn().mockResolvedValue(undefined),
  moveFile: jest.fn().mockResolvedValue(undefined),
  readFile: jest.fn(),
  unlink: jest.fn().mockResolvedValue(undefined),
  writeFile: jest.fn().mockResolvedValue(undefined),
}));

// A PNG's first bytes, as base64.
const PNG_BASE64 = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]).toString(
  'base64',
);

const respondWith = (response: Partial<Response>) =>
  jest.fn().mockResolvedValue({ok: true, status: 200, ...response});

const pngBlob = {size: 7, type: 'image/png'};

// What the download reads as: a PNG unless a test says otherwise.
let downloadedDataUri = `data:image/png;base64,${PNG_BASE64}`;

class FakeFileReader {
  result: string | null = null;
  error: Error | null = null;
  onloadend: (() => void) | null = null;
  onerror: (() => void) | null = null;
  readAsDataURL() {
    this.result = downloadedDataUri;
    this.onloadend?.();
  }
}

const HTML_BASE64 = Buffer.from('<html>Sign in to Wi-Fi</html>').toString(
  'base64',
);

describe('resolvePortraitImages', () => {
  const originalFetch = global.fetch;
  const originalFileReader = (global as any).FileReader;

  beforeEach(() => {
    jest.clearAllMocks();
    (global as any).FileReader = FakeFileReader;
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => {
    downloadedDataUri = `data:image/png;base64,${PNG_BASE64}`;
    global.fetch = originalFetch;
    (global as any).FileReader = originalFileReader;
    jest.restoreAllMocks();
  });

  it('passes image data through without downloading', async () => {
    global.fetch = jest.fn();
    const dataUri = `data:image/png;base64,${PNG_BASE64}`;

    await expect(resolvePortraitImages([dataUri, PNG_BASE64])).resolves.toEqual(
      [dataUri, PNG_BASE64],
    );
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it('downloads a photo given as an https link', async () => {
    global.fetch = respondWith({blob: async () => pngBlob as any});

    await expect(
      resolvePortraitImages(['https://storage.example/photo.png']),
    ).resolves.toEqual([PNG_BASE64]);
    expect(global.fetch).toHaveBeenCalledWith(
      'https://storage.example/photo.png',
      expect.anything(),
    );
  });

  it('leaves out, without downloading, a photo given as a plain http link', async () => {
    // Over http the photo could be swapped on the way; passed on as it is, it isn't image data and
    // the face check accepted liveness alone (credflow-api#5803).
    global.fetch = jest.fn();

    await expect(
      resolvePortraitImages(['http://storage.example/photo.png']),
    ).resolves.toEqual([]);
    await expect(
      resolvePortraitImages(['  HTTP://storage.example/photo.png ']),
    ).resolves.toEqual([]);
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it('leaves out a link that cannot be downloaded', async () => {
    global.fetch = respondWith({ok: false, status: 403});

    await expect(
      resolvePortraitImages(['https://storage.example/expired.png']),
    ).resolves.toEqual([]);
  });

  it('leaves out a photo that is too large', async () => {
    global.fetch = respondWith({
      blob: async () => ({size: 6 * 1024 * 1024, type: 'image/png'} as any),
    });

    await expect(
      resolvePortraitImages(['https://storage.example/huge.png']),
    ).resolves.toEqual([]);
  });

  it('downloads a photo once when several face checks ask for it together', async () => {
    global.fetch = respondWith({blob: async () => pngBlob as any});
    const url = 'https://storage.example/shared.png';

    prefetchPortraits([url, undefined, 'not a link']);
    const results = await Promise.all([
      resolvePortraitImages([url, url]),
      resolvePortraitImages([url]),
    ]);

    expect(results).toEqual([[PNG_BASE64], [PNG_BASE64]]);
    expect(global.fetch).toHaveBeenCalledTimes(1);
    // Written beside the cache file, then moved into place.
    const [tempPath] = (writeFile as jest.Mock).mock.calls[0];
    expect(tempPath).toMatch(/credential-portraits-v2\/[0-9a-f]{64}\.\d+\.tmp$/);
    // Saved as the image's bytes, so it is read back as base64 natively.
    expect(writeFile).toHaveBeenCalledWith(tempPath, PNG_BASE64, 'base64');
    expect(moveFile).toHaveBeenCalledWith(
      tempPath,
      tempPath.replace(/\.\d+\.tmp$/, ''),
    );
  });

  it('removes the partial file and still returns the photo when saving fails', async () => {
    global.fetch = respondWith({blob: async () => pngBlob as any});
    (writeFile as jest.Mock).mockRejectedValueOnce(new Error('disk full'));

    await expect(
      resolvePortraitImages(['https://storage.example/unsaved.png']),
    ).resolves.toEqual([PNG_BASE64]);
    const [tempPath] = (writeFile as jest.Mock).mock.calls[0];
    expect(unlink).toHaveBeenCalledWith(tempPath);
    expect(moveFile).not.toHaveBeenCalled();
  });

  it('leaves out, and does not save, a download that is not an image', async () => {
    global.fetch = respondWith({
      blob: async () => ({size: 30, type: 'text/html'} as any),
    });
    downloadedDataUri = `data:text/html;base64,${HTML_BASE64}`;

    await expect(
      resolvePortraitImages(['https://storage.example/portal.png']),
    ).resolves.toEqual([]);
    expect(writeFile).not.toHaveBeenCalled();
  });

  it('downloads again when the saved photo is not an image', async () => {
    global.fetch = respondWith({blob: async () => pngBlob as any});
    (exists as jest.Mock).mockResolvedValueOnce(true);
    (readFile as jest.Mock).mockResolvedValueOnce(HTML_BASE64);

    await expect(
      resolvePortraitImages(['https://storage.example/stale.png']),
    ).resolves.toEqual([PNG_BASE64]);
    expect(unlink).toHaveBeenCalledWith(
      expect.stringMatching(/credential-portraits-v2\/[0-9a-f]{64}$/),
    );
    expect(global.fetch).toHaveBeenCalledTimes(1);
  });

  it('reads a saved photo instead of downloading it again', async () => {
    global.fetch = jest.fn();
    (exists as jest.Mock).mockResolvedValueOnce(true);
    (readFile as jest.Mock).mockResolvedValueOnce(PNG_BASE64);

    await expect(
      resolvePortraitImages(['https://storage.example/saved.png']),
    ).resolves.toEqual([PNG_BASE64]);
    expect(global.fetch).not.toHaveBeenCalled();
    expect(readFile).toHaveBeenCalledWith(
      expect.stringMatching(/credential-portraits-v2\/[0-9a-f]{64}$/),
      'base64',
    );
  });
});

describe('toDecodableImageBase64', () => {
  const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49]);
  const JPEG_BASE64 = JPEG.toString('base64');

  it('keeps clean standard base64 of an image as it is', () => {
    expect(toDecodableImageBase64(JPEG_BASE64)).toBe(JPEG_BASE64);
    expect(toDecodableImageBase64(`data:image/jpeg;base64,${JPEG_BASE64}`)).toBe(
      JPEG_BASE64,
    );
  });

  it('turns base64url, unpadded or wrapped base64 into standard base64', () => {
    const bytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0xfb, 0xff]);
    const standard = bytes.toString('base64');
    const base64url = standard.replace(/\+/g, '-').replace(/\//g, '_');
    expect(toDecodableImageBase64(base64url.replace(/=+$/, ''))).toBe(standard);
    expect(toDecodableImageBase64(`${standard.slice(0, 4)}\n${standard.slice(4)}`)).toBe(
      standard,
    );
  });

  it('rejects base64 that is not an image', () => {
    expect(toDecodableImageBase64(HTML_BASE64)).toBeUndefined();
    expect(toDecodableImageBase64('')).toBeUndefined();
  });

  it('checks a photo-sized value without decoding all of it', () => {
    const photo = Buffer.concat([JPEG, Buffer.alloc(2 * 1024 * 1024, 7)]).toString(
      'base64',
    );
    const from = jest.spyOn(Buffer, 'from');

    expect(toDecodableImageBase64(photo)).toBe(photo);
    expect(from).toHaveBeenCalledTimes(1);
    expect((from.mock.calls[0][0] as string).length).toBeLessThan(32);
    from.mockRestore();
  });
});

describe('prefetchPortraits', () => {
  const originalFetch = global.fetch;

  beforeEach(() => jest.clearAllMocks());
  afterEach(() => {
    global.fetch = originalFetch;
  });

  // Reading every saved photo as the share screen opened froze the screen's taps for seconds.
  it('neither reads nor downloads a photo that is already saved', async () => {
    global.fetch = jest.fn();
    (exists as jest.Mock).mockResolvedValue(true);

    prefetchPortraits([
      'https://storage.example/saved.png',
      'https://storage.example/saved.png',
    ]);
    await new Promise(resolve => setTimeout(resolve, 0));

    expect(exists).toHaveBeenCalledTimes(1);
    expect(readFile).not.toHaveBeenCalled();
    expect(global.fetch).not.toHaveBeenCalled();
    (exists as jest.Mock).mockResolvedValue(false);
  });

  // Earlier versions saved photos as base64 text in `credential-portraits`. Taken for saved ones,
  // they were only replaced when the face check read them: it waited for the download, and had no
  // photo offline.
  it('looks only in the new folder, and removes the old folder once', async () => {
    let prefetch!: typeof prefetchPortraits;
    let fs!: {exists: jest.Mock; unlink: jest.Mock};
    // A fresh copy of the module, so the old folder has not been removed yet.
    jest.isolateModules(() => {
      prefetch = require('./compressFaceImage').prefetchPortraits;
      fs = require('react-native-fs');
    });
    global.fetch = jest.fn();
    fs.exists.mockResolvedValue(true);
    // The usual case: there is no old folder to remove.
    fs.unlink.mockRejectedValueOnce(new Error('no such file'));

    prefetch(['https://storage.example/a.png']);
    prefetch(['https://storage.example/b.png']);
    await new Promise(resolve => setTimeout(resolve, 0));

    expect(fs.exists).toHaveBeenCalledTimes(2);
    for (const [path] of fs.exists.mock.calls) {
      expect(path).toMatch(/^\/caches\/credential-portraits-v2\/[0-9a-f]{64}$/);
    }
    expect(fs.unlink).toHaveBeenCalledTimes(1);
    expect(fs.unlink).toHaveBeenCalledWith('/caches/credential-portraits');
  });
});

describe('hasInsecurePortraitLink', () => {
  // With several cards selected, one http photo stops the share even if another photo is good:
  // the selfie could match the good one and the other card would go out with it.
  it('is true when any of the photos is a plain http link', () => {
    expect(
      hasInsecurePortraitLink([
        `data:image/png;base64,${PNG_BASE64}`,
        ' http://storage.example/photo.png',
      ]),
    ).toBe(true);
  });

  it('is false for image data and https links', () => {
    expect(
      hasInsecurePortraitLink([
        `data:image/png;base64,${PNG_BASE64}`,
        'https://storage.example/photo.png',
      ]),
    ).toBe(false);
    expect(hasInsecurePortraitLink([])).toBe(false);
  });
});

// It used to stop only when no photo was usable: with several cards the selfie could match another
// card's photo, and a relative path or an SVG passed on liveness alone.
describe('allPortraitsUsable', () => {
  const IMG = `data:image/png;base64,${PNG_BASE64}`;

  it('is true when every supplied photo resolved to image data', () => {
    expect(
      allPortraitsUsable([IMG, 'https://x/p.png'], [IMG, PNG_BASE64]),
    ).toBe(true);
  });

  it('is false when one photo failed to download, even if another is fine', () => {
    expect(allPortraitsUsable([IMG, 'https://x/expired.png'], [IMG])).toBe(
      false,
    );
  });

  it('is false for a value that is not image data', () => {
    expect(allPortraitsUsable(['/photos/p.png'], ['/photos/p.png'])).toBe(
      false,
    );
    expect(
      allPortraitsUsable(
        ['data:image/svg+xml;base64,PHN2Zz4='],
        ['data:image/svg+xml;base64,PHN2Zz4='],
      ),
    ).toBe(false);
  });

  // CodeRabbit on #113: `face: ''` was dropped from the count, so liveness alone passed.
  it('is false when a supplied photo is empty', () => {
    expect(allPortraitsUsable([''], [])).toBe(false);
  });

  it('is true when no photo was supplied', () => {
    expect(allPortraitsUsable([], [])).toBe(true);
  });
});
