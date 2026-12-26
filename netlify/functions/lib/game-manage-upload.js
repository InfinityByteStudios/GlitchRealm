// Image upload helper shared by the update-request editor. Mirrors the
// cover-image pipeline in submit-game.js (same bucket, same thumbnailing)
// so edited covers/screenshots land in the same place as submitted ones.

const SUPABASE_URL = process.env.SUPABASE_URL || 'https://hkogcnxmrrkxggwcrqyh.supabase.co';
const SUPABASE_KEY = process.env.SUPABASE_SERVICE_KEY || 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Imhrb2djbnhtcnJreGdnd2NycXloIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NTcxOTA5MDQsImV4cCI6MjA3Mjc2NjkwNH0.mOrnXNJBQLgMg1oq4zW1ySvCMXAbo-ZNAMwx59NJyxM';
const SUPABASE_BUCKET = process.env.SUPABASE_BUCKET || 'game-covers';

async function uploadObject(objectPath, buffer, contentType) {
  const resp = await fetch(`${SUPABASE_URL}/storage/v1/object/${SUPABASE_BUCKET}/${objectPath}`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${SUPABASE_KEY}`,
      'Content-Type': contentType || 'application/octet-stream',
      'cache-control': 'max-age=31536000',
      'x-upsert': 'true',
    },
    body: buffer,
  });
  if (!resp.ok) {
    const text = await resp.text().catch(() => '');
    throw new Error(`Supabase upload failed (${resp.status}): ${text.slice(0, 300)}`);
  }
}

/** Decodes, re-encodes (strips metadata, caps dimensions) and uploads an image data URL. Returns the hosted URL + a thumbnail URL. */
async function uploadImageDataUrl(gameId, dataUrl, { maxWidth = 1920, folder = 'updates' } = {}) {
  const match = typeof dataUrl === 'string' && dataUrl.match(/^data:image\/(?:png|jpeg|webp);base64,([A-Za-z0-9+/]+={0,2})$/);
  if (!match) throw Object.assign(new Error('Expected a PNG, JPEG or WebP data URL'), { statusCode: 400 });
  const buffer = Buffer.from(match[1], 'base64');
  if (buffer.length > 5 * 1024 * 1024) throw Object.assign(new Error('Image exceeds 5MB'), { statusCode: 413 });

  const sharp = require('sharp');
  const image = sharp(buffer, { limitInputPixels: 12000000 });
  const metadata = await image.metadata();
  if (!['png', 'jpeg', 'webp'].includes(metadata.format)) {
    throw Object.assign(new Error('Unsupported image format'), { statusCode: 400 });
  }
  const encoded = await image.rotate().resize({ width: maxWidth, withoutEnlargement: true }).webp({ quality: 82 }).toBuffer();
  const thumb = await sharp(buffer, { failOn: 'none' }).rotate().resize({ width: 480, withoutEnlargement: true }).webp({ quality: 72, effort: 4 }).toBuffer();

  const stamp = Date.now();
  const rand = Math.random().toString(36).slice(2, 8);
  const objectPath = `${folder}/${gameId}/${stamp}_${rand}.webp`;
  const thumbPath = `${folder}/${gameId}/${stamp}_${rand}_thumb.webp`;

  await uploadObject(objectPath, encoded, 'image/webp');
  await uploadObject(thumbPath, thumb, 'image/webp');

  return {
    url: `${SUPABASE_URL}/storage/v1/object/public/${SUPABASE_BUCKET}/${objectPath}`,
    thumbUrl: `${SUPABASE_URL}/storage/v1/object/public/${SUPABASE_BUCKET}/${thumbPath}`,
  };
}

module.exports = { uploadImageDataUrl };
