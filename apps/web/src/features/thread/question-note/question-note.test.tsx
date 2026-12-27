// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { OTHER_THREAD, PostWith, branchesTo, elsewhere, here } from './question-note.fixture';

afterEach(cleanup);

const lineOf = (text: string): HTMLElement => screen.getByText(text).closest('p') ?? document.body;

describe('QuestionNote', () => {
  it('marks an open question, with nothing to follow', () => {
    render(<PostWith links={{ question: { kind: 'open' } }} />);

    const line = lineOf('未回答の質問');
    expect(line.textContent).toBe('未回答の質問');
    expect(within(line).queryAllByRole('link')).toEqual([]);
    expect(within(line).queryAllByRole('button')).toEqual([]);
  });

  it('leads from an answered question to its answers, in this thread and in others', () => {
    render(<PostWith links={{ question: { kind: 'answered', answeredBy: [here(25), elsewhere(6)] } }} />);

    const line = within(lineOf('回答済み'));
    expect(screen.queryByText('未回答の質問')).toBeNull();
    expect(line.getAllByRole('button').map((button) => button.textContent)).toEqual(['>>25']);
    const link = line.getByRole('link', { name: '「D1 のメモ」>>6' });
    expect(link.getAttribute('href')).toBe(`/tech/${OTHER_THREAD}#res-6`);
  });

  it('takes a post of the same number in another thread for another post', () => {
    render(<PostWith links={{ question: { kind: 'answered', answeredBy: [here(6), elsewhere(6)] } }} />);

    const line = within(lineOf('回答済み'));
    expect(line.getAllByRole('button')).toHaveLength(1);
    expect(line.getAllByRole('link')).toHaveLength(1);
  });

  it('leads from an answer back to its questions', () => {
    render(<PostWith links={{ answers: [here(20), elsewhere(3)] }} />);

    const line = lineOf('への回答');
    expect(line.textContent).toBe('>>20「D1 のメモ」>>3への回答');
    expect(within(line).getByRole('button', { name: '>>20' })).toBeDefined();
    expect(within(line).getByRole('link', { name: '「D1 のメモ」>>3' }).getAttribute('href')).toBe(`/tech/${OTHER_THREAD}#res-3`);
  });

  it('shows both on a post that answers one question and asks another', () => {
    render(<PostWith links={{ question: { kind: 'open' }, answers: [here(20)] }} />);

    expect(lineOf('未回答の質問')).not.toBe(lineOf('への回答'));
  });

  it('leads to the threads that left the post, each from its start', () => {
    render(<PostWith links={branchesTo(['打鍵音の話', '椅子の高さ'])} />);

    const line = lineOf('分岐');
    expect(line.textContent).toBe('分岐「打鍵音の話」「椅子の高さ」');
    expect(
      within(line)
        .getAllByRole('link')
        .map((link) => link.getAttribute('href')),
    ).toEqual(['/tech/01JFZ8Y3X5K7M9N0P1Q2R3S5T0', '/tech/01JFZ8Y3X5K7M9N0P1Q2R3S5T1']);
  });

  it('counts the threads it does not name, on a line of its own beside a question', () => {
    render(<PostWith links={{ question: { kind: 'open' }, ...branchesTo(['a'], 12) }} />);

    expect(lineOf('分岐').textContent).toBe('分岐「a」ほか 12 本');
    expect(lineOf('分岐')).not.toBe(lineOf('未回答の質問'));
  });

  it('stays out of the header that names the article, above the body', () => {
    render(<PostWith links={{ question: { kind: 'open' } }} />);

    const line = lineOf('未回答の質問');
    expect(line.closest('header')).toBeNull();
    expect(line.compareDocumentPosition(screen.getByText(/^hello/)) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0);
  });

  it.each([
    ['no mark', {}],
    ['a list without questions', { answers: [] }],
  ])('adds nothing to a post with %s', (_name, links) => {
    render(<PostWith links={links} />);

    expect(screen.queryByText(/質問|回答/)).toBeNull();
    expect(
      screen
        .getByText(/^hello/)
        .closest('article')
        ?.querySelectorAll(':scope > p'),
    ).toHaveLength(0);
  });
});
