import { afterEach, describe, expect, it } from 'vitest';
import { page } from 'vitest/browser';
import { render } from 'vitest-browser-react';
import '../../../styles.css';
import { LONG_TITLE, MARKS, MIXED_TITLE, PostWith, bracketGaps, branchesTo, elsewhere, here, spacesOf, tailGap } from './question-note.fixture';

const rectOf = (element: Element): DOMRect => element.getBoundingClientRect();

afterEach(async () => page.viewport(1280, 800));

describe('QuestionNote', () => {
  it.each([320, 375, 1280])('keeps a long thread title on the page at %i px, with the number in sight', async (width) => {
    await page.viewport(width, 800);
    await render(<PostWith links={{ question: { kind: 'answered', answeredBy: [here(25), elsewhere(1000, LONG_TITLE)] }, answers: [elsewhere(3, LONG_TITLE)] }} />);
    const numbers = [page.getByText('」>>1000', { exact: true }), page.getByText('」>>3', { exact: true })];

    await expect.element(page.getByText('回答済み', { exact: true })).toBeVisible();
    expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(width);
    expect(numbers.map((number) => rectOf(number.element())).filter(({ right, width: own }) => right > width || own === 0)).toEqual([]);
  });

  it.each([320, 375, 1280])('keeps five threads that left the post, and the number of the others, on the page at %i px', async (width) => {
    await page.viewport(width, 800);
    await render(<PostWith links={branchesTo([LONG_TITLE, MIXED_TITLE, 'D1', LONG_TITLE, 'メモ'], 1000)} />);

    await expect.element(page.getByText('ほか 1000 本', { exact: true })).toBeVisible();
    expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(width);
    const links = page
      .getByRole('link')
      .elements()
      .filter((link) => link.closest('article p') !== null);
    expect(links).toHaveLength(5);
    expect(links.map(rectOf).filter(({ right, height }) => right > width || height < 24)).toEqual([]);
  });

  it('puts the badge in the middle of the line of its links', async () => {
    await render(<PostWith links={{ question: { kind: 'answered', answeredBy: [here(25)] } }} />);
    const middleOf = (element: Element): number => (rectOf(element).top + rectOf(element).bottom) / 2;

    const badge = page.getByText('回答済み', { exact: true });
    await expect.element(badge).toBeVisible();
    expect(Math.abs(middleOf(badge.element()) - middleOf(page.getByRole('button', { name: '>>25' }).element()))).toBeLessThanOrEqual(2);
  });

  it('keeps a long title and what follows it on one line of a wide page', async () => {
    await page.viewport(1280, 800);
    await render(<PostWith links={{ answers: [elsewhere(3, LONG_TITLE)] }} />);
    const label = page.getByText('への回答', { exact: true });

    await expect.element(label).toBeVisible();
    expect(rectOf(label.element()).top).toBeLessThan(rectOf(page.getByText('」>>3', { exact: true }).element()).bottom);
  });

  it.each(MARKS)('keeps %s as far from the date and the body as any other mark', async (_name, links) => {
    const open = await render(<PostWith links={{ question: { kind: 'open' } }} />);
    await expect.element(page.getByRole('article')).toBeVisible();
    const expected = spacesOf();
    await open.unmount();
    await render(<PostWith links={links} />);
    await expect.element(page.getByRole('article')).toBeVisible();

    expect(spacesOf()).toEqual(expected);
  });

  it.each([320, 375, 1280])('closes the bracket right after the ellipsis at %i px, on titles that were cut to fit', async (width) => {
    await page.viewport(width, 800);
    await render(<PostWith links={{ question: { kind: 'answered', answeredBy: [here(25), elsewhere(1000, LONG_TITLE)] }, answers: [elsewhere(1000, MIXED_TITLE)] }} />);
    await expect.element(page.getByText('回答済み', { exact: true })).toBeVisible();

    expect(bracketGaps()).toHaveLength(2);
    expect(bracketGaps().filter((gap) => Math.abs(gap) > 0.5)).toEqual([]);
    expect(tailGap()).toBeCloseTo(7.5, 0);
  });

  it('opens the preview of an answer in this thread', async () => {
    await render(<PostWith links={{ question: { kind: 'answered', answeredBy: [here(25)] } }} />);
    const anchor = page.getByRole('button', { name: '>>25' });
    await expect.element(anchor).toBeVisible();
    await anchor.click();

    await expect.element(page.getByRole('dialog', { name: 'Post 25' })).toBeVisible();
  });
});
