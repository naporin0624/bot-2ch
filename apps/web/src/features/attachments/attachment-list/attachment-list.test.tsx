// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { FILE_ID, IMAGE_ID, fileAttachment, imageAttachment } from '../../../server/attachment.fixture';
import { AttachmentList } from './index';

afterEach(cleanup);

describe('AttachmentList', () => {
  it('renders nothing without attachments', () => {
    const { container } = render(<AttachmentList attachments={[]} />);
    expect(container.innerHTML).toBe('');
  });

  it('shows an image inline, lazy and sized, linking to the file', () => {
    render(<AttachmentList attachments={[imageAttachment]} />);
    const image = screen.getByRole('img', { name: 'a cat' });
    expect([image.getAttribute('src'), image.getAttribute('width'), image.getAttribute('height'), image.getAttribute('loading')]).toEqual([`/files/${IMAGE_ID}`, '640', '480', 'lazy']);
    expect(screen.getByRole('link', { name: '画像を開く: cat.png' }).getAttribute('href')).toBe(`/files/${IMAGE_ID}`);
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

  it('labels the list', () => {
    render(<AttachmentList attachments={[imageAttachment, fileAttachment]} />);
    expect(screen.getByRole('list', { name: '添付' }).children).toHaveLength(2);
  });
});
