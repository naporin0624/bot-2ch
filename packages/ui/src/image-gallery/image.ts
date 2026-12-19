/** One image a gallery can show. width / height are the intrinsic size when known (they reserve the box). */
export type GalleryImage = {
  readonly id: string;
  readonly src: string;
  readonly alt?: string;
  readonly filename: string;
  readonly originalHref: string;
  readonly width?: number;
  readonly height?: number;
};
