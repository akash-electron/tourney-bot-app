import { imageSize } from 'image-size';
import { createWorker } from 'tesseract.js';
import english from '@tesseract.js-data/eng';
import { check, UserError } from './core.js';

const LIMIT = 5 * 1024 * 1024;
const CDN = new Set(['cdn.discordapp.com', 'media.discordapp.net']);

export async function readScreenshot(attachment, downloader = fetch) {
  check(attachment.size > 0 && attachment.size <= LIMIT, 'Use a PNG or JPEG screenshot up to 5 MiB.');
  const url = new URL(attachment.url);
  check(url.protocol === 'https:' && CDN.has(url.hostname) && !url.port && !url.username && !url.password &&
    /^\/(?:ephemeral-)?attachments\//.test(url.pathname), 'Upload a screenshot directly to Discord.');
  let response;
  try { response = await downloader(url, { redirect: 'error', signal: AbortSignal.timeout(12_000) }); }
  catch { throw new UserError('Could not download the screenshot. Please re-upload it.'); }
  check(response.ok && response.body, 'Could not download the screenshot. Please re-upload it.');
  if (Number(response.headers.get('content-length')) > LIMIT) {
    await response.body.cancel();
    throw new UserError('Use a screenshot up to 5 MiB.');
  }
  const chunks = [];
  let size = 0;
  try {
    for await (const chunk of response.body) {
      size += chunk.length;
      check(size <= LIMIT, 'Use a screenshot up to 5 MiB.');
      chunks.push(chunk);
    }
  } catch (error) {
    if (error instanceof UserError) throw error;
    throw new UserError('Screenshot transfer failed. Please re-upload it.');
  }
  const bytes = Buffer.concat(chunks);
  const png = bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  const jpeg = bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  check(png || jpeg, 'Only PNG and JPEG screenshots are supported.');
  let shape;
  try { shape = imageSize(bytes); } catch { throw new UserError('The screenshot could not be opened.'); }
  check(shape.type === (png ? 'png' : 'jpg') && shape.width > 0 && shape.height > 0 &&
    shape.width <= 4096 && shape.height <= 4096 && shape.width * shape.height <= 9_000_000,
  'Use a screenshot no larger than 4096 pixels on either side and 9 megapixels total.');
  return { bytes, extension: png ? 'png' : 'jpg' };
}

export function parseRoom(text) {
  const id = /\broom\s*id[ \t]*[:#=]?[ \t\n]*([0-9]{5,16})(?!\d)/i.exec(text)?.[1];
  const password = /\b(?:room[ \t]+)?(?:password|passcode)[ \t]*[:#=]?[ \t\n]*([A-Za-z0-9_-]{1,32})(?=[\s]|$)/i.exec(text)?.[1];
  return id && password ? { id, password } : null;
}

let busy = false;
export async function readRoomImage(image) {
  check(!busy, 'The screenshot reader is busy. Retry in a moment, or use `/egt room set`.');
  busy = true;
  let worker;
  let expired = false;
  let timer;
  try {
    const work = (async () => {
      worker = await createWorker('eng', 1, { langPath: english.langPath, gzip: true, cacheMethod: 'none', errorHandler: () => {} });
      if (expired) { await worker.terminate(); return null; }
      const result = await worker.recognize(image.bytes);
      return parseRoom(result.data.text);
    })();
    const timeout = new Promise(resolve => { timer = setTimeout(() => { expired = true; resolve(null); }, 40_000); });
    return await Promise.race([work, timeout]);
  } catch { return null; }
  finally {
    clearTimeout(timer);
    try { if (worker) await worker.terminate(); } finally { busy = false; }
  }
}
