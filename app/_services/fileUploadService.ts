
export interface UploadResult {
  success: boolean;
  url?: string;
  error?: string;
  path?: string;
}

export interface UploadProgress {
  loaded: number;
  total: number;
  percentage: number;
}

/**
 * Uploads a file to Supabase storage bucket
 * @param file - The file to upload
 * @param bucket - The bucket name (default: 'myunilab')
 * @param folder - The folder path within the bucket (default: 'certificate-templates')
 * @param onProgress - Optional progress callback
 * @returns Promise with upload result
 */
export async function uploadFileToSupabase(
  file: File,
  bucket: string = 'myunilab',
  folder: string = 'certificate-templates',
  clerkUserId?: string,
): Promise<UploadResult> {
  try {
    // Certificate template assets are written through the authenticated server
    // API. The browser must not depend on storage RLS or a second DB client.
    if (bucket !== 'myunilab' || folder !== 'certificate-templates') {
      return {
        success: false,
        error: 'Desteklenmeyen yükleme hedefi',
      };
    }
    void clerkUserId;
    const body = new FormData();
    body.append('file', file);
    const response = await fetch('/api/certificates/templates/upload', {
      method: 'POST',
      body,
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok || !payload.url) {
      return {
        success: false,
        error: payload.error || 'Dosya yüklenirken hata oluştu',
      };
    }
    return {
      success: true,
      url: payload.url,
      path: payload.path,
    };

  } catch (error) {
    console.error('Upload service error:', error);
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Bilinmeyen hata oluştu'
    };
  }
}

/**
 * Deletes a file from Supabase storage
 * @param filePath - The path of the file to delete
 * @param bucket - The bucket name (default: 'myunilab')
 * @returns Promise with deletion result
 */
export async function deleteFileFromSupabase(
  filePath: string,
  bucket: string = 'myunilab'
): Promise<{ success: boolean; error?: string }> {
  void filePath;
  void bucket;
  return { success: false, error: 'Dosya silme işlemi sunucu API üzerinden desteklenmiyor' };
}

/**
 * Validates file before upload
 * @param file - The file to validate
 * @param maxSize - Maximum file size in MB (default: 10)
 * @param allowedTypes - Allowed MIME types (default: image types)
 * @returns Validation result
 */
export function validateFile(
  file: File,
  maxSize: number = 10,
  allowedTypes: string[] = ['image/jpeg', 'image/jpg', 'image/png', 'image/svg+xml', 'image/webp']
): { isValid: boolean; error?: string } {
  // Check file size
  if (file.size > maxSize * 1024 * 1024) {
    return {
      isValid: false,
      error: `Dosya boyutu ${maxSize}MB'dan büyük olamaz`
    };
  }

  // Check file type
  if (!allowedTypes.includes(file.type)) {
    return {
      isValid: false,
      error: 'Desteklenmeyen dosya formatı. PNG, JPG, SVG veya WebP formatında dosya yükleyin'
    };
  }

  return { isValid: true };
}
