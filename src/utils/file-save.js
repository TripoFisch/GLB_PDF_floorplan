/**
 * Unified client-side file saving helper using the File System Access API
 * with an automatic anchor download fallback.
 */

/**
 * Saves a Blob to disk via showSaveFilePicker when available, otherwise downloads it.
 * @param {Blob} blob
 * @param {string} fileName
 * @param {{ mimeType: string, description: string, extension: string }} options
 * @returns {Promise<{ success: boolean, cancelled?: boolean, method?: 'filesystem'|'download' }>}
 */
export async function saveBlobFile(blob, fileName, { mimeType, description, extension }) {
  if (typeof window !== 'undefined' && 'showSaveFilePicker' in window) {
    try {
      const handle = await window.showSaveFilePicker({
        suggestedName: fileName,
        types: [{ description, accept: { [mimeType]: [extension] } }],
      });
      const writable = await handle.createWritable();
      await writable.write(blob);
      await writable.close();
      return { success: true, method: 'filesystem' };
    } catch (err) {
      if (err?.name === 'AbortError') {
        return { success: false, cancelled: true };
      }
    }
  }

  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
  return { success: true, method: 'download' };
}

/**
 * Saves UTF-8 text content (SVG, DXF, JSON) as a downloadable file.
 * @param {string} content
 * @param {string} fileName
 * @param {string} mimeType
 * @param {string} description
 * @param {string} extension
 */
export async function saveTextFile(content, fileName, mimeType, description, extension) {
  const blob = new Blob([content], { type: mimeType });
  return saveBlobFile(blob, fileName, { mimeType, description, extension });
}
