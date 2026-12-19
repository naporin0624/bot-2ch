// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { FILE_ID, IMAGE_ID, SECOND_IMAGE_ID, VIDEO_ID, fileAttachment, imageAttachment, videoAttachment } from '../../../server/attachment.fixture';
import { AttachmentList } from './index';

afterEach(cleanup);

describe('AttachmentList', () => {
  it('renders nothing without attachments', () => {
    const { container } = render(<AttachmentList attachments={[]} />);
    expect(container.innerHTML).toBe('');
  });

  it('shows an image inline, lazy and sized, as a button that opens it', () => {
    render(<AttachmentList attachments={[imageAttachment]} />);
    const image = screen.getByRole('img', { name: 'a cat' });
    expect([image.getAttribute('src'), image.getAttribute('width'), image.getAttribute('height'), image.getAttribute('loading')]).toEqual([`/files/${IMAGE_ID}`, '640', '480', 'lazy']);
    expect(screen.getByRole('button', { name: 'Open image: cat.png' })).toBeDefined();
    expect(screen.queryByRole('link', { name: 'Open image: cat.png' })).toBeNull();
  });

  it("opens the post's images in one gallery, leaving videos and files out", () => {
    const dog = { ...imageAttachment, id: SECOND_IMAGE_ID, filename: 'dog.png', alt: 'a dog' };
    render(<AttachmentList attachments={[imageAttachment, videoAttachment, dog, fileAttachment]} />);
    fireEvent.click(screen.getByRole('button', { name: 'Open image: cat.png' }));
    const dialog = screen.getByRole('dialog', { name: 'cat.png' });
    expect(dialog.textContent).toContain('1 / 2');
    expect(screen.getByRole('link', { name: /Open original/ }).getAttribute('href')).toBe(`/files/${IMAGE_ID}`);
    fireEvent.click(screen.getByRole('button', { name: 'Next image' }));
    expect(screen.getByRole('dialog', { name: 'dog.png' }).textContent).toContain('2 / 2');
  });

  it('uses an empty alt for an image without one', () => {
    const { container } = render(<AttachmentList attachments={[{ ...imageAttachment, alt: null }]} />);
    expect(container.querySelector('img')?.getAttribute('alt')).toBe('');
  });

  it('shows a file as a download chip with kind, name and size', () => {
    render(<AttachmentList attachments={[fileAttachment]} />);
    const chip = screen.getByRole('link');
    expect(chip.getAttribute('href')).toBe(`/files/${FILE_ID}`);
    expect(chip.getAttribute('download')).toBe(fileAttachment.filename);
    expect(chip.textContent).toBe(`HTML${fileAttachment.filename}99 B`);
  });

  it('plays a video in place: controls, metadata only, inline on phones, never autoplay', () => {
    const { container } = render(<AttachmentList attachments={[videoAttachment]} />);
    const video = container.querySelector('video');
    expect([
      video?.getAttribute('src'),
      video?.hasAttribute('controls'),
      video?.getAttribute('preload'),
      video?.hasAttribute('playsinline'),
      video?.hasAttribute('autoplay'),
      video?.getAttribute('width'),
      video?.getAttribute('height'),
      video?.getAttribute('aria-label'),
    ]).toEqual([`/files/${VIDEO_ID}`, true, 'metadata', true, false, '1280', '720', 'Video: demo.mp4']);
  });

  it('offers the video as a download below the player, with its name and size', () => {
    render(<AttachmentList attachments={[videoAttachment]} />);
    const link = screen.getByRole('link', { name: 'Download: demo.mp4 (38.2 MB)' });
    expect([link.getAttribute('href'), link.getAttribute('download'), link.textContent]).toEqual([`/files/${VIDEO_ID}`, 'demo.mp4', 'demo.mp4 (38.2 MB)⬇']);
    expect(link.closest('figcaption')?.previousElementSibling?.tagName).toBe('VIDEO');
  });

  it('lets a video without a known size size itself', () => {
    const { container } = render(<AttachmentList attachments={[{ ...videoAttachment, width: null, height: null }]} />);
    const video = container.querySelector('video');
    expect([video?.hasAttribute('width'), video?.hasAttribute('height')]).toEqual([false, false]);
  });

  it('labels the list', () => {
    render(<AttachmentList attachments={[imageAttachment, videoAttachment, fileAttachment]} />);
    expect(screen.getByRole('list', { name: 'Attachments' }).children).toHaveLength(3);
  });
});
