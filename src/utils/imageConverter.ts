/**
 * Converts AVIF images to PNG format for OpenAI compatibility
 */
export const convertAvifToPng = async (file: File): Promise<File> => {
  // Only convert AVIF files
  if (!file.type.includes('avif')) {
    return file;
  }

  return new Promise((resolve, reject) => {
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    const img = new Image();

    img.onload = () => {
      try {
        // Set canvas dimensions to match image
        canvas.width = img.naturalWidth;
        canvas.height = img.naturalHeight;

        // Draw the image on canvas
        ctx?.drawImage(img, 0, 0);

        // Convert canvas to PNG blob
        canvas.toBlob((blob) => {
          if (blob) {
            // Create new File object with PNG format
            const originalName = file.name.replace(/\.(avif|AVIF)$/, '');
            const pngFile = new File([blob], `${originalName}.png`, {
              type: 'image/png',
              lastModified: Date.now()
            });
            resolve(pngFile);
          } else {
            reject(new Error('Failed to convert AVIF to PNG'));
          }
        }, 'image/png', 0.9);
      } catch (error) {
        reject(error);
      }
    };

    img.onerror = () => {
      reject(new Error('Failed to load AVIF image'));
    };

    // Create object URL for the AVIF file
    img.src = URL.createObjectURL(file);
  });
};

/**
 * Process and convert multiple files if needed
 */
export const processImageFiles = async (files: File[]): Promise<File[]> => {
  const processedFiles: File[] = [];
  
  for (const file of files) {
    try {
      const convertedFile = await convertAvifToPng(file);
      processedFiles.push(convertedFile);
    } catch (error) {
      console.error(`Failed to process file ${file.name}:`, error);
      // Fallback to original file if conversion fails
      processedFiles.push(file);
    }
  }
  
  return processedFiles;
};
/**
 * Shrink a photo before it goes to storage: longest side at most `maxEdge`,
 * re-encoded as WebP. Returns the original file when the browser cannot
 * decode or encode it, or when the result would not be smaller.
 *
 * Every byte stored is served again on each uncached view, and Supabase's free
 * plan caps egress. Building heroes were uploaded straight from cameras -
 * up to 2.9 MB for a card a few hundred pixels wide (2026-12-09).
 */
export const shrinkForUpload = async (
  file: File,
  maxEdge = 1600,
  quality = 0.82,
): Promise<File> => {
  if (!file.type.startsWith('image/') || file.type.includes('gif') || file.type.includes('svg')) {
    return file;
  }
  try {
    const bitmap = await createImageBitmap(file);
    const scale = Math.min(1, maxEdge / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    const ctx = canvas.getContext('2d');
    if (!ctx) return file;
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close();
    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, 'image/webp', quality),
    );
    // Safari before 16 silently falls back to PNG for an unsupported type.
    if (!blob || blob.type !== 'image/webp' || blob.size >= file.size) return file;
    const base = file.name.replace(/\.[^.]+$/, '') || 'image';
    return new File([blob], `${base}.webp`, { type: 'image/webp', lastModified: Date.now() });
  } catch (error) {
    console.warn(`shrinkForUpload: kept ${file.name} as is:`, error);
    return file;
  }
};
