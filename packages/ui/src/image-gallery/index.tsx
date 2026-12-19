import { createContext, memo, use, useCallback, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import { Button } from 'react-aria-components';
import type { GalleryImage } from './image';
import { Lightbox } from './lightbox';
import { CLOSED, canMove, transition } from './state';
import type { GalleryEvent, GalleryState } from './state';
import * as styles from './styles.css';

export type { GalleryImage } from './image';

type GalleryContextValue = { readonly open: (imageID: string) => void };

const GalleryContext = createContext<GalleryContextValue | undefined>(undefined);

class MissingGalleryProviderError extends Error {
  override readonly name = 'MissingGalleryProviderError';
  constructor() {
    super('ImageGalleryTrigger must be rendered inside an ImageGalleryProvider');
  }
}

const useGallery = (): GalleryContextValue => {
  const gallery = use(GalleryContext);
  if (gallery === undefined) throw new MissingGalleryProviderError();
  return gallery;
};

type ProviderProps = { readonly images: readonly GalleryImage[]; readonly children: ReactNode };

type OpenLightboxProps = {
  readonly state: GalleryState;
  readonly images: readonly GalleryImage[];
  readonly dispatch: (event: GalleryEvent) => void;
};

const OpenLightbox = ({ state, images, dispatch }: OpenLightboxProps) => {
  const handleMove = useCallback((step: 1 | -1) => dispatch({ kind: 'moved', step }), [dispatch]);
  const handleClose = useCallback(() => dispatch({ kind: 'closed' }), [dispatch]);
  switch (state.kind) {
    case 'closed':
      return null;
    case 'open': {
      const image = images[state.index];
      if (image === undefined) return null;
      return (
        <Lightbox
          image={image}
          index={state.index}
          count={images.length}
          hasPrevious={canMove(state, -1, images.length)}
          hasNext={canMove(state, 1, images.length)}
          onMove={handleMove}
          onClose={handleClose}
        />
      );
    }
    default: {
      const _exhaustive: never = state;
      return _exhaustive;
    }
  }
};

/** Holds the images that can be stepped through together (one post's images) and shows the open one. */
export const ImageGalleryProvider = ({ images, children }: ProviderProps) => {
  const [state, setState] = useState<GalleryState>(CLOSED);
  const imageIDs = useMemo(() => images.map((image) => image.id), [images]);
  const dispatch = useCallback((event: GalleryEvent) => setState((current) => transition(current, event, imageIDs)), [imageIDs]);
  const open = useCallback((imageID: string) => dispatch({ kind: 'opened', imageID }), [dispatch]);
  const value = useMemo(() => ({ open }), [open]);
  return (
    <GalleryContext value={value}>
      {children}
      <OpenLightbox state={state} images={images} dispatch={dispatch} />
    </GalleryContext>
  );
};

type TriggerProps = {
  readonly imageID: string;
  readonly 'aria-label': string;
  readonly className?: string;
  readonly children: ReactNode;
};

/** Opens its image in the surrounding gallery; focus returns here when the gallery closes. */
export const ImageGalleryTrigger = memo(({ imageID, 'aria-label': label, className, children }: TriggerProps) => {
  const { open } = useGallery();
  const handlePress = useCallback(() => open(imageID), [open, imageID]);
  return (
    <Button className={className ?? styles.trigger} aria-label={label} onPress={handlePress}>
      {children}
    </Button>
  );
});
ImageGalleryTrigger.displayName = 'ImageGalleryTrigger';
