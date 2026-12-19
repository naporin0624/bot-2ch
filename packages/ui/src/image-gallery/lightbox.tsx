import { memo, useCallback, useEffect } from 'react';
import { Button, Dialog, Link, Modal, ModalOverlay } from 'react-aria-components';
import type { GalleryImage } from './image';
import * as styles from './styles.css';

type LightboxProps = {
  readonly image: GalleryImage;
  readonly index: number;
  readonly count: number;
  readonly onMove: (step: 1 | -1) => void;
  readonly onClose: () => void;
};

const STEP_BY_KEY: ReadonlyMap<string, 1 | -1> = new Map([
  ['ArrowRight', 1],
  ['ArrowLeft', -1],
]);

/** Full-screen view of one gallery image: counter and close on top, prev / next beside, filename and original below. */
export const Lightbox = memo(({ image, index, count, onMove, onClose }: LightboxProps) => {
  const handleOpenChange = useCallback(
    (isOpen: boolean) => {
      if (!isOpen) onClose();
    },
    [onClose],
  );
  const handlePrevious = useCallback(() => onMove(-1), [onMove]);
  const handleNext = useCallback(() => onMove(1), [onMove]);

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

  return (
    <ModalOverlay className={styles.overlay} isOpen isDismissable onOpenChange={handleOpenChange}>
      <Modal className={styles.modal}>
        <Dialog className={styles.root} aria-label={image.filename}>
          <div className={styles.topBar}>
            <span className={styles.counter}>{`${index + 1} / ${count}`}</span>
            <Button className={styles.close} slot="close" aria-label="Close">
              ×
            </Button>
          </div>
          <Button className={styles.step} aria-label="Previous image" isDisabled={index === 0} onPress={handlePrevious}>
            ←
          </Button>
          <figure className={styles.stage}>
            <img key={image.id} className={styles.image} src={image.src} alt={image.alt === '' ? image.filename : image.alt} width={image.width} height={image.height} decoding="async" />
          </figure>
          <Button className={styles.step} aria-label="Next image" isDisabled={index === count - 1} onPress={handleNext}>
            →
          </Button>
          <div className={styles.bottomBar}>
            <span className={styles.filename}>{image.filename}</span>
            <Link className={styles.original} href={image.originalHref} target="_blank" rel="noopener">
              Open original ↗
            </Link>
          </div>
        </Dialog>
      </Modal>
    </ModalOverlay>
  );
});
Lightbox.displayName = 'Lightbox';
