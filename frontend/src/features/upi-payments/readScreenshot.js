/**
 * Runs OCR on a payment screenshot in the browser (nothing is uploaded to the server).
 * tesseract.js is imported lazily, so it is only downloaded when someone uploads a screenshot.
 * Note: tesseract.js fetches its worker and English language data from a CDN on first use.
 */
export async function readScreenshotText(file, onProgress) {
  const { createWorker } = await import('tesseract.js');
  const worker = await createWorker('eng', 1, {
    logger: (message) => {
      if (message.status === 'recognizing text' && onProgress) onProgress(message.progress);
    }
  });
  try {
    const { data } = await worker.recognize(file);
    return data.text || '';
  } finally {
    await worker.terminate();
  }
}
