import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import { encode } from 'blurhash';

// A BlurHash is about 28 characters that the app paints as a soft blur of the image
// while the real one loads, so cards never flash grey.
const MAX_LOOKUPS_PER_RUN = 120;
const CONCURRENCY = 6;
const TIMEOUT_MS = 8000;
const MAX_IMAGE_BYTES = 4 * 1024 * 1024;
const SAMPLE_SIZE = 32;
const COMPONENTS_X = 4;
const COMPONENTS_Y = 3;

async function readImage(response) {
  const reader = response.body.getReader();
  const chunks = [];
  let bytes = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    bytes += value.length;
    if (bytes > MAX_IMAGE_BYTES) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

/** The BlurHash of an image, or null when it can't be read. */
export async function blurhashFromImage(buffer) {
  try {
    const { data, info } = await sharp(buffer, { failOn: 'none' })
      .resize(SAMPLE_SIZE, SAMPLE_SIZE, { fit: 'inside' })
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    return encode(new Uint8ClampedArray(data), info.width, info.height, COMPONENTS_X, COMPONENTS_Y);
  } catch {
    return null;
  }
}

async function lookup(url, userAgent) {
  try {
    const response = await fetch(url, {
      redirect: 'follow',
      signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: { 'User-Agent': userAgent, Accept: 'image/*' },
    });
    if (!response.ok || !response.body) return null;
    const buffer = await readImage(response);
    return buffer ? await blurhashFromImage(buffer) : null;
  } catch {
    return null;
  }
}

/**
 * Adds image_blurhash to stories with images, most important first. Results, including
 * misses, are cached by image URL so each image is only downloaded once.
 */
export async function enrichPreviews(stories, cachePath, userAgent) {
  let cache = {};
  try {
    cache = JSON.parse(await readFile(cachePath, 'utf8'));
  } catch {
    // First run, or the cache was evicted
  }

  const withImages = [...stories].filter(story => story.image_url).sort((a, b) => (b.score ?? 0) - (a.score ?? 0));
  const pendingUrls = [...new Set(withImages.map(story => story.image_url).filter(url => !(url in cache)))];
  const queue = pendingUrls.slice(0, MAX_LOOKUPS_PER_RUN);

  let next = 0;
  await Promise.all(
    Array.from({ length: CONCURRENCY }, async () => {
      while (next < queue.length) {
        const url = queue[next];
        next += 1;
        cache[url] = await lookup(url, userAgent);
      }
    })
  );

  for (const story of withImages) {
    if (cache[story.image_url]) story.image_blurhash = cache[story.image_url];
  }

  const live = new Set(withImages.map(story => story.image_url));
  const pruned = Object.fromEntries(Object.entries(cache).filter(([url]) => live.has(url)));
  await mkdir(path.dirname(cachePath), { recursive: true });
  await writeFile(cachePath, JSON.stringify(pruned));

  return { looked_up: queue.length, found: queue.filter(url => cache[url]).length };
}
