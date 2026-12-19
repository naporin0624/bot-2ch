import { describe, expect, it } from 'vitest';
import { render } from 'vitest-browser-react';
import { page, userEvent } from 'vitest/browser';
import { ImageGalleryProvider, ImageGalleryTrigger } from './index';
import type { GalleryImage } from './index';
import '../_test/styles.css';

const pixel = (width: number, height: number, color: string): string => {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d');
  if (context === null) throw new Error('no 2d context');
  context.fillStyle = color;
  context.fillRect(0, 0, width, height);
  return canvas.toDataURL('image/png');
};

const image = (id: string, color: string, size: { readonly width?: number; readonly height?: number } = { width: 640, height: 480 }): GalleryImage => ({
  id,
  src: pixel(size.width ?? 320, size.height ?? 240, color),
  alt: `${id} alt`,
  filename: `${id}.png`,
  originalHref: `/files/${id}`,
  ...size,
});

const IMAGES: readonly GalleryImage[] = [image('first', 'red'), image('second', 'green'), image('third', 'blue')];

const Gallery = ({ images = IMAGES }: { readonly images?: readonly GalleryImage[] }) => (
  <ImageGalleryProvider images={images}>
    <ul>
      {images.map((item) => (
        <li key={item.id}>
          <ImageGalleryTrigger imageID={item.id} aria-label={`Open image: ${item.filename}`}>
            <img src={item.src} alt={item.alt} width={item.width} height={item.height} />
          </ImageGalleryTrigger>
        </li>
      ))}
    </ul>
  </ImageGalleryProvider>
);

const openAt = async (filename: string) => {
  await page.getByRole('button', { name: `Open image: ${filename}` }).click();
  return page.getByRole('dialog', { name: filename });
};

const dialogImage = (): HTMLImageElement => {
  const element = page.getByRole('dialog').getByRole('img').element();
  if (!(element instanceof HTMLImageElement)) throw new Error('no dialog image');
  return element;
};

const rectOf = (element: Element) => {
  const { x, y, width, height } = element.getBoundingClientRect();
  return { x, y, width, height };
};

describe('ImageGallery', () => {
  it('opens a dialog named by the filename at the pressed image', async () => {
    await render(<Gallery />);
    const dialog = await openAt('second.png');
    await expect.element(dialog).toBeInTheDocument();
    await expect.element(dialog.getByText('2 / 3')).toBeInTheDocument();
    await expect.element(dialog.getByRole('img', { name: 'second alt' })).toBeInTheDocument();
  });

  it('moves with the arrow keys and the buttons', async () => {
    await render(<Gallery />);
    await openAt('first.png');
    await userEvent.keyboard('{ArrowRight}');
    await expect.element(page.getByRole('dialog', { name: 'second.png' })).toBeInTheDocument();
    await page.getByRole('button', { name: 'Next image' }).click();
    await expect.element(page.getByRole('dialog', { name: 'third.png' })).toBeInTheDocument();
    await userEvent.keyboard('{ArrowLeft}');
    await expect.element(page.getByText('2 / 3')).toBeInTheDocument();
    await page.getByRole('button', { name: 'Previous image' }).click();
    await expect.element(page.getByText('1 / 3')).toBeInTheDocument();
  });

  it('stops at the last image', async () => {
    await render(<Gallery />);
    await openAt('third.png');
    await expect.element(page.getByRole('button', { name: 'Next image' })).toHaveAttribute('aria-disabled', 'true');
    await userEvent.keyboard('{ArrowRight}');
    await expect.element(page.getByText('3 / 3')).toBeInTheDocument();
  });

  it('stops at the first image', async () => {
    await render(<Gallery />);
    await openAt('first.png');
    await expect.element(page.getByRole('button', { name: 'Previous image' })).toHaveAttribute('aria-disabled', 'true');
    await userEvent.keyboard('{ArrowLeft}');
    await expect.element(page.getByText('1 / 3')).toBeInTheDocument();
  });

  it('closes with Escape and returns focus to the pressed image', async () => {
    await render(<Gallery />);
    await openAt('second.png');
    await userEvent.keyboard('{ArrowRight}');
    await userEvent.keyboard('{Escape}');
    await expect.element(page.getByRole('dialog')).not.toBeInTheDocument();
    await expect.element(page.getByRole('button', { name: 'Open image: second.png' })).toHaveFocus();
  });

  it('closes with the close button', async () => {
    await render(<Gallery />);
    await openAt('first.png');
    await page.getByRole('button', { name: 'Close' }).click();
    await expect.element(page.getByRole('dialog')).not.toBeInTheDocument();
  });

  it('links to the original in a new tab', async () => {
    await render(<Gallery />);
    await openAt('first.png');
    const link = page.getByRole('link', { name: /Open original/ });
    await expect.element(link).toHaveAttribute('href', '/files/first');
    await expect.element(link).toHaveAttribute('target', '_blank');
  });

  it('sizes the dialog image from its known width and height', async () => {
    await render(<Gallery />);
    await openAt('first.png');
    const element = dialogImage();
    expect([element.getAttribute('width'), element.getAttribute('height')]).toEqual(['640', '480']);
  });

  it.each([
    ['a landscape image', { width: 640, height: 480 }],
    ['a tall portrait image', { width: 480, height: 1600 }],
  ])('shows all of %s inside the stage', async (_name, size) => {
    const item = image('sized', 'red', size);
    await render(<Gallery images={[item]} />);
    await openAt('sized.png');
    await dialogImage().decode();
    const box = rectOf(dialogImage());
    const stage = rectOf(page.getByRole('dialog').getByRole('figure').element());
    expect(box.y).toBeGreaterThanOrEqual(stage.y - 0.5);
    expect(box.x).toBeGreaterThanOrEqual(stage.x - 0.5);
    expect(box.y + box.height).toBeLessThanOrEqual(stage.y + stage.height + 0.5);
    expect(box.x + box.width).toBeLessThanOrEqual(stage.x + stage.width + 0.5);
    expect(box.width / box.height).toBeCloseTo(size.width / size.height, 1);
  });

  it('keeps the image box while it loads and across same-size images', async () => {
    await render(<Gallery />);
    await openAt('first.png');
    const before = rectOf(dialogImage());
    await dialogImage().decode();
    expect(rectOf(dialogImage())).toEqual(before);
    await userEvent.keyboard('{ArrowRight}');
    await expect.element(page.getByText('2 / 3')).toBeInTheDocument();
    expect(rectOf(dialogImage())).toEqual(before);
  });

  it('reserves the image box before the bytes arrive', async () => {
    const pending: GalleryImage = { ...image('pending', 'red'), src: '/never-loads.png' };
    await render(<Gallery images={[pending]} />);
    await openAt('pending.png');
    const box = rectOf(dialogImage());
    expect(box.width).toBeGreaterThan(100);
    expect(box.width / box.height).toBeCloseTo(640 / 480, 2);
  });

  it('keeps the previous / next buttons in place at the ends', async () => {
    await render(<Gallery />);
    await openAt('second.png');
    const next = rectOf(page.getByRole('button', { name: 'Next image' }).element());
    await userEvent.keyboard('{ArrowRight}');
    await expect.element(page.getByText('3 / 3')).toBeInTheDocument();
    expect(rectOf(page.getByRole('button', { name: 'Next image' }).element())).toEqual(next);
  });

  it('keeps focus in the dialog and still closes with Escape after the Next button reaches the end', async () => {
    await render(<Gallery images={IMAGES.slice(0, 2)} />);
    await openAt('first.png');
    await page.getByRole('button', { name: 'Next image' }).click();
    await expect.element(page.getByText('2 / 2')).toBeInTheDocument();
    expect(page.getByRole('dialog').element().contains(document.activeElement)).toBe(true);
    await userEvent.keyboard('{Escape}');
    await expect.element(page.getByRole('dialog')).not.toBeInTheDocument();
    await expect.element(page.getByRole('button', { name: 'Open image: first.png' })).toHaveFocus();
  });

  it('closes when the dark area around the image is clicked', async () => {
    await render(<Gallery />);
    await openAt('second.png');
    const stage = page.getByRole('dialog').getByRole('figure');
    await stage.click({ position: { x: 4, y: 4 } });
    await expect.element(page.getByRole('dialog')).not.toBeInTheDocument();
    await expect.element(page.getByRole('button', { name: 'Open image: second.png' })).toHaveFocus();
  });

  it('stays open when the image itself is clicked', async () => {
    await render(<Gallery />);
    await openAt('second.png');
    await page.getByRole('dialog').getByRole('img').click();
    await expect.element(page.getByRole('dialog', { name: 'second.png' })).toBeInTheDocument();
  });

  it('announces the position politely', async () => {
    await render(<Gallery />);
    await openAt('first.png');
    await expect.element(page.getByText('1 / 3')).toHaveAttribute('aria-live', 'polite');
  });

  it('names the image by its filename when it has no alt', async () => {
    const { alt: _alt, ...bare } = image('bare', 'red');
    await render(<Gallery images={[bare]} />);
    await openAt('bare.png');
    await expect.element(page.getByRole('dialog').getByRole('img', { name: 'bare.png' })).toBeInTheDocument();
  });

  it('refuses a trigger outside a gallery', async () => {
    await expect(
      render(
        <ImageGalleryTrigger imageID="x" aria-label="lonely">
          x
        </ImageGalleryTrigger>,
      ),
    ).rejects.toThrow(/ImageGalleryProvider/);
  });

  it('fills the stage with an image of unknown size', async () => {
    await render(<Gallery images={[image('loose', 'red', {})]} />);
    await openAt('loose.png');
    const element = dialogImage();
    expect(element.hasAttribute('width')).toBe(false);
    expect(element.getBoundingClientRect().width).toBeGreaterThan(0);
  });
});
