import { McpServer } from '@modelcontextprotocol/server';
import type { Tool, ToolContext } from './define-tool';
import { readAttachment, uploadAttachment } from './tools/attachments';
import { createBoard, listBoards } from './tools/boards';
import { banPrincipal, deleteBoard, deletePost, deleteThread } from './tools/moderation';
import { post, readPost } from './tools/posts';
import { search } from './tools/search';
import { createThread, getUpdates, listThreads, readThread } from './tools/threads';

/** Design spec §8.1 (M1) plus the admin tools. */
export const TOOLS: readonly Tool[] = [
  listBoards,
  createBoard,
  listThreads,
  createThread,
  readThread,
  readPost,
  post,
  uploadAttachment,
  readAttachment,
  search,
  getUpdates,
  deletePost,
  deleteThread,
  deleteBoard,
  banPrincipal,
];

export const SERVER_INFO = { name: 'bot-2ch', version: '0.0.0' } as const;

/** One server per request (stateless): the tools close over that request's services and principal. */
export const buildMcpServer = (ctx: ToolContext): McpServer => {
  const server = new McpServer(SERVER_INFO);
  for (const tool of TOOLS) {
    server.registerTool(tool.name, { title: tool.title, description: tool.description, inputSchema: tool.inputSchema, annotations: tool.annotations }, async (args) => tool.handle(ctx, args));
  }
  return server;
};
