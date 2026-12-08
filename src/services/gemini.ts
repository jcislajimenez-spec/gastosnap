// La lectura con Gemini se hace en el servidor (/api/ocr).
// Aquí solo se prepara la foto: se reduce a JPEG para no superar el límite de subida de Vercel.

export interface ReceiptData {
  merchant: string;
  amount: number;
  date: string;
  category: string;
}

export interface OcrImage {
  image: string; // base64 sin prefijo data:
  mimeType: string;
}

const MAX_SIDE = 1600;
// Debe coincidir con MAX_IMAGE_BYTES de api/ocr.ts
const MAX_UPLOAD_BYTES = 3 * 1024 * 1024;
const ORIGINAL_ALLOWED = ['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif'];

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve((reader.result as string).split(',')[1] ?? '');
    reader.onerror = () => reject(reader.error ?? new Error('No se pudo leer la imagen'));
    reader.readAsDataURL(blob);
  });
}

async function resizeToJpeg(file: File): Promise<Blob> {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode(); // el navegador aplica la orientación EXIF
    const scale = Math.min(1, MAX_SIDE / Math.max(img.naturalWidth, img.naturalHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas no disponible');
    // JPEG no tiene transparencia: sin fondo, las zonas transparentes de un PNG salen negras
    // y el texto oscuro desaparece. Se pinta blanco antes de dibujar.
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    try {
      for (const quality of [0.8, 0.6]) {
        const blob = await new Promise<Blob | null>(r => canvas.toBlob(r, 'image/jpeg', quality));
        if (blob && blob.size <= MAX_UPLOAD_BYTES) return blob;
      }
      throw new Error('Imagen demasiado grande');
    } finally {
      canvas.width = 0; canvas.height = 0; // libera memoria en móviles
    }
  } finally {
    URL.revokeObjectURL(url);
  }
}

export async function prepareImage(file: File): Promise<OcrImage> {
  try {
    const jpeg = await resizeToJpeg(file);
    return { image: await blobToBase64(jpeg), mimeType: 'image/jpeg' };
  } catch {
    // El navegador no puede decodificarla (p. ej. HEIC en Android/Chrome): se envía tal cual si cabe
    const type = (file.type || '').toLowerCase();
    if (ORIGINAL_ALLOWED.includes(type) && file.size <= MAX_UPLOAD_BYTES) {
      return { image: await blobToBase64(file), mimeType: type };
    }
    throw new Error('Imagen no compatible');
  }
}
