/**
 * Browser-side image downscaling, shared by the operator report form and the
 * public citizen intake form.
 *
 * Doing this in the browser rather than on the server is what keeps uploads
 * inside the platform's request body limit and off the slow path: a modern
 * phone photo is 3-6MB, and the vision model gains nothing from the extra
 * resolution. It also bounds what the in-memory store holds per report to tens
 * of kilobytes rather than megabytes.
 *
 * Drawing through a canvas strips EXIF as a side effect, which matters more on
 * the public form — a photo taken in the field otherwise carries GPS
 * coordinates the city has no reason to receive.
 */

/** Longest edge of the uploaded image, in pixels. */
export const MAX_EDGE = 1280;
export const JPEG_QUALITY = 0.82;

/** Guard before we even try to read the file, so a mistake fails fast. */
export const MAX_INPUT_BYTES = 12 * 1024 * 1024;

export async function toScaledDataUrl(file: File): Promise<string> {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, MAX_EDGE / Math.max(bitmap.width, bitmap.height));
  const width = Math.round(bitmap.width * scale);
  const height = Math.round(bitmap.height * scale);

  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;

  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("This browser could not process the image.");
  ctx.drawImage(bitmap, 0, 0, width, height);
  bitmap.close();

  return canvas.toDataURL("image/jpeg", JPEG_QUALITY);
}

/**
 * Validates a picked file and returns a scaled data URL, or an error message
 * suitable for showing directly to whoever picked it.
 */
export async function readImageFile(
  file: File
): Promise<{ dataUrl: string; error: null } | { dataUrl: null; error: string }> {
  if (!file.type.startsWith("image/")) {
    return { dataUrl: null, error: "That file is not an image." };
  }
  if (file.size > MAX_INPUT_BYTES) {
    return {
      dataUrl: null,
      error: "That image is too large. Please choose one under 12MB.",
    };
  }

  try {
    return { dataUrl: await toScaledDataUrl(file), error: null };
  } catch (err) {
    return { dataUrl: null, error: (err as Error).message };
  }
}
