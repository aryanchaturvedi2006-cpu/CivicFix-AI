import { Request, Response, NextFunction } from 'express';
import multer, { MulterError, FileFilterCallback } from 'multer';
import path from 'path';
import { ValidationError } from '../utils/errors.js';
import {
  validateFileSignature,
  matchesFileExtension,
} from '../utils/file-signature.util.js';

export const MAX_FILE_SIZE = 10 * 1024 * 1024; // 10MB per file
export const MAX_FILE_COUNT = 3;
export const ALLOWED_MIME_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
export const ALLOWED_EXTENSIONS = ['.jpg', '.jpeg', '.png', '.webp'];

const memoryStorage = multer.memoryStorage();

function defaultFileFilter(
  _req: Request,
  file: Express.Multer.File,
  cb: FileFilterCallback
): void {
  // 1. Initial MIME type whitelist check
  const normalizedMime = file.mimetype.toLowerCase();
  if (!ALLOWED_MIME_TYPES.includes(normalizedMime)) {
    return cb(
      new ValidationError(
        `Unsupported media format '${file.mimetype}'. Allowed formats are JPEG, PNG, and WEBP.`
      )
    );
  }

  // 2. Initial extension check
  const ext = path.extname(file.originalname).toLowerCase();
  if (!ALLOWED_EXTENSIONS.includes(ext)) {
    return cb(
      new ValidationError(
        `Invalid file extension '${ext}'. Allowed extensions are: ${ALLOWED_EXTENSIONS.join(', ')}`
      )
    );
  }

  cb(null, true);
}

export interface UploadOptions {
  fieldName?: string;
  maxCount?: number;
  maxFileSize?: number;
}

/**
 * Creates an upload middleware that buffers in memory and performs deep magic byte validation.
 */
export function createUploadMiddleware(options: UploadOptions = {}) {
  const fieldName = options.fieldName || 'images';
  const maxCount = options.maxCount ?? MAX_FILE_COUNT;
  const maxFileSize = options.maxFileSize ?? MAX_FILE_SIZE;

  const uploadInstance = multer({
    storage: memoryStorage,
    limits: {
      fileSize: maxFileSize,
      files: maxCount,
    },
    fileFilter: defaultFileFilter,
  });

  return (req: Request, res: Response, next: NextFunction): void => {
    const uploadHandler = uploadInstance.array(fieldName, maxCount);

    uploadHandler(req, res, (err: unknown) => {
      if (err) {
        if (err instanceof MulterError) {
          if (err.code === 'LIMIT_FILE_SIZE') {
            return next(
              new ValidationError(
                `File size exceeds the limit of ${Math.floor(maxFileSize / (1024 * 1024))}MB per image`
              )
            );
          }
          if (err.code === 'LIMIT_FILE_COUNT') {
            return next(
              new ValidationError(`Cannot upload more than ${maxCount} images`)
            );
          }
          if (err.code === 'LIMIT_UNEXPECTED_FILE') {
            return next(
              new ValidationError(
                `Unexpected field '${err.field || 'unknown'}'. Please submit files under the '${fieldName}' field with a maximum of ${maxCount} files.`
              )
            );
          }
          return next(new ValidationError(err.message));
        }

        // Pass along validation errors or other handled errors
        return next(err);
      }

      // Inspect actual magic bytes for every file present in req.files
      const files = req.files as Express.Multer.File[] | undefined;
      if (files && Array.isArray(files) && files.length > 0) {
        for (const file of files) {
          // 1. Inspect buffer signature (magic bytes)
          const signature = validateFileSignature(file.buffer);
          if (!signature.isValid || !signature.mimeType) {
            return next(
              new ValidationError(
                `File '${file.originalname}' has invalid or corrupt content. Only genuine JPEG, PNG, and WEBP images are accepted.`
              )
            );
          }

          // 2. Cross-verify detected signature with declared MIME type
          if (signature.mimeType.toLowerCase() !== file.mimetype.toLowerCase()) {
            return next(
              new ValidationError(
                `File '${file.originalname}' signature (${signature.mimeType}) does not match declared MIME type (${file.mimetype}).`
              )
            );
          }

          // 3. Cross-verify filename extension matches verified signature
          if (!matchesFileExtension(file.originalname, signature.mimeType)) {
            return next(
              new ValidationError(
                `File '${file.originalname}' extension does not match verified image format (${signature.mimeType}).`
              )
            );
          }
        }
      }

      next();
    });
  };
}

/**
 * Standard upload middleware for complaint images.
 * Accepts up to 3 files under the 'images' field, maximum 10MB each.
 */
export const uploadComplaintImages = createUploadMiddleware({
  fieldName: 'images',
  maxCount: MAX_FILE_COUNT,
  maxFileSize: MAX_FILE_SIZE,
});
