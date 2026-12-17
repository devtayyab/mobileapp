/**
 * Shrinks a photo in the browser before it is uploaded.
 *
 * Suppliers pick photos straight off a camera or a design tool — 2–15 MB
 * each — and the file was stored exactly as chosen. Nothing on the site draws
 * a product photo wider than ~1600px, so anything larger is resized and
 * re-encoded as WebP first. That makes the upload itself faster and keeps the
 * stored original small for every screen that reads it (the mobile app loads
 * these URLs directly).
 *
 * Returns the original file untouched when it is already small, is a format
 * that must not be flattened (GIF, SVG), or when anything goes wrong — a
 * failed optimization must never block a product from being saved.
 */

const MAX_EDGE = 1600;
const QUALITY = 0.82;
/** Below this, a file already inside MAX_EDGE is left alone. */
const SMALL_ENOUGH_BYTES = 300 * 1024;

export async function compressImage(file: File): Promise<File> {
  if (!/^image\/(jpeg|png|webp)$/.test(file.type)) return file;

  try {
    const bitmap = await createImageBitmap(file);
    const scale = Math.min(1, MAX_EDGE / Math.max(bitmap.width, bitmap.height));

    if (scale === 1 && file.size <= SMALL_ENOUGH_BYTES) {
      bitmap.close();
      return file;
    }

    const width = Math.round(bitmap.width * scale);
    const height = Math.round(bitmap.height * scale);

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d');
    if (!context) {
      bitmap.close();
      return file;
    }
    context.drawImage(bitmap, 0, 0, width, height);
    bitmap.close();

    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, 'image/webp', QUALITY)
    );

    // Browsers without WebP encoding hand back a PNG; and a tiny source can
    // come out larger. Either way the original is the better file.
    if (!blob || blob.type !== 'image/webp' || blob.size >= file.size) return file;

    const name = file.name.replace(/\.[^.]+$/, '') + '.webp';
    return new File([blob], name, { type: 'image/webp' });
  } catch {
    return file;
  }
}
