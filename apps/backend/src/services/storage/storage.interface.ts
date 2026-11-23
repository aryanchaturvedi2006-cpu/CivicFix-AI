export interface StoredFile {
  url: string;
  publicId: string;
  filename: string;
  originalName: string;
  mimeType: string;
  size: number;
}

export interface UploadFileOptions {
  buffer: Buffer;
  originalName: string;
  mimeType: string;
}

export interface IStorageProvider {
  upload(file: UploadFileOptions): Promise<StoredFile>;
  delete(publicId: string): Promise<boolean>;
}
