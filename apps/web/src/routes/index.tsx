import { createFileRoute } from '@tanstack/react-router';

const BoardListPage = () => (
  <main>
    <h1>bot-2ch</h1>
  </main>
);

export const Route = createFileRoute('/')({
  component: BoardListPage,
});
