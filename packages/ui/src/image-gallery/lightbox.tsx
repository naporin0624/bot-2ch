import { memo, useCallback, useEffect } from 'react';
import type { CSSProperties, MouseEvent } from 'react';
import { Button, Dialog, Link, Modal, ModalOverlay } from 'react-aria-components';
import type { GalleryImage } from './image';
import * as styles from './styles.css';

type LightboxProps = {
  readonly image: GalleryImage;
  readonly index: number;
  readonly count: number;
  readonly hasPrevious: boolean;
  readonly hasNext: boolean;
  readonly onMove: (step: 1 | -1) => void;
  readonly onClose: () => void;
};

const STEP_BY_KEY: ReadonlyMap<string, 1 | -1> = new Map([
  ['ArrowRight', 1],
  ['ArrowLeft', -1],
]);

const useArrowKeys = (onMove: (step: 1 | -1) => void): void => {
  useEffect(() => {
    // USEEFFECT_JUSTIFICATION: subscribe to the arrow keys while the dialog is open; focus may sit on any control in it.
    const handleKeyDown = (event: KeyboardEvent): void => {
      const step = STEP_BY_KEY.get(event.key);
      if (step === undefined) return;
      event.preventDefault();
      onMove(step);
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onMove]);
};

const ratioOf = (image: GalleryImage): CSSProperties | undefined => {
  if (image.width === undefined || image.height === undefined) return undefined;
  return { '--gallery-ratio': image.width / image.height } as CSSProperties;
};

type StepButtonProps = { readonly label: string; readonly isAvailable: boolean; readonly onPress: () => void; readonly children: string };

// An end stays focusable (aria-disabled, not disabled): disabling the focused button would drop focus out of the modal.
const StepButton = ({ label, isAvailable, onPress, children }: StepButtonProps) => (
  <Button className={styles.step} aria-label={label} aria-disabled={isAvailable ? undefined : 'true'} data-end={isAvailable ? undefined : ''} onPress={onPress}>
    {children}
  </Button>
);

/** The image in a stage that closes the gallery when its empty area is clicked. */
const Stage = ({ image, onClose }: { readonly image: GalleryImage; readonly onClose: () => void }) => {
  const handleClick = useCallback(
    (event: MouseEvent<HTMLElement>) => {
      if (event.target === event.currentTarget) onClose();
    },
    [onClose],
  );
  return (
    // oxlint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-noninteractive-element-interactions -- a pointer shortcut; Esc and the Close button are the keyboard path
    <figure className={styles.stage} onClick={handleClick}>
      <img
        key={image.id}
        className={styles.image}
        src={image.src}
        alt={image.alt ?? image.filename}
        width={image.width}
        height={image.height}
        decoding="async"
        // oxlint-disable-next-line react/forbid-dom-props -- the aspect ratio is a per-image value the stage sizes the box from
        style={ratioOf(image)}
      />
    </figure>
  );
};

const TopBar = ({ index, count }: { readonly index: number; readonly count: number }) => (
  <div className={styles.topBar}>
    <span className={styles.counter} aria-live="polite">{`${index + 1} / ${count}`}</span>
    <Button className={styles.close} slot="close" aria-label="Close">
      ×
    </Button>
  </div>
);

const BottomBar = ({ image }: { readonly image: GalleryImage }) => (
  <div className={styles.bottomBar}>
    <span className={styles.filename}>{image.filename}</span>
    <Link className={styles.original} href={image.originalHref} target="_blank" rel="noopener">
      Open original ↗
    </Link>
  </div>
);

/** Full-screen view of one gallery image: counter and close on top, prev / next beside, filename and original below. */
export const Lightbox = memo(({ image, index, count, hasPrevious, hasNext, onMove, onClose }: LightboxProps) => {
  const handleOpenChange = useCallback(
    (isOpen: boolean) => {
      if (!isOpen) onClose();
    },
    [onClose],
  );
  const handlePrevious = useCallback(() => onMove(-1), [onMove]);
  const handleNext = useCallback(() => onMove(1), [onMove]);
  useArrowKeys(onMove);

  return (
    <ModalOverlay className={styles.overlay} isOpen isDismissable onOpenChange={handleOpenChange}>
      <Modal className={styles.modal}>
        <Dialog className={styles.root} aria-label={image.filename}>
          <TopBar index={index} count={count} />
          <StepButton label="Previous image" isAvailable={hasPrevious} onPress={handlePrevious}>
            ←
          </StepButton>
          <Stage image={image} onClose={onClose} />
          <StepButton label="Next image" isAvailable={hasNext} onPress={handleNext}>
            →
          </StepButton>
          <BottomBar image={image} />
        </Dialog>
      </Modal>
    </ModalOverlay>
  );
});
Lightbox.displayName = 'Lightbox';
