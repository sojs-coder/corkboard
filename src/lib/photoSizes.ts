export const PHOTO_SIZES = [320, 640, 1280] as const;
export type PhotoSize = (typeof PHOTO_SIZES)[number];

export function photoKey(id: string, size: PhotoSize) {
  return `${id}.photo1-${size}`;
}
