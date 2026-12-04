import test from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { isBlurhashValid } from 'blurhash';
import { blurhashFromImage } from '../src/previews.js';

test('turns an image into a valid BlurHash', async () => {
  const image = await sharp({ create: { width: 120, height: 80, channels: 3, background: { r: 20, g: 120, b: 200 } } }).jpeg().toBuffer();
  const hash = await blurhashFromImage(image);
  assert.equal(isBlurhashValid(hash).result, true);
  assert.ok(hash.length < 40);
});

test('gives up quietly on something that is not an image', async () => {
  assert.equal(await blurhashFromImage(Buffer.from('<html>not an image</html>')), null);
});
