# Acronym Casing in Identifiers

Initialisms and acronyms — especially proper nouns like **MCP** — keep their canonical all-caps form inside JS/TS identifiers. Never title-case them into `Mcp` / `Url` / `Id`.

## Rules

- All-caps when the acronym is capitalized (PascalCase, or mid-identifier after another word):
  - `MCP` not `Mcp`, `URL` not `Url`, `ID` not `Id`, `API` not `Api`, `HTML` not `Html`, `JSON` not `Json`, `AI` not `Ai`, `R2` / `D1` / `DO` / `WS` as written.
  - e.g. `createMCPServer`, `mcpToolID`, `threadID`, `imageID`, `parseJSON`, `toR2Key`, `getDOStub`, `uploadURL`.
- Pluralize with a trailing lowercase `s` (the `s` is not part of the acronym): `URLs`, `IDs`, `attachmentIDs`.
- When the acronym is the **first word** of a camelCase identifier (locals, params, non-type members), lowercase the whole acronym: `mcpServer`, `urlPattern`, `idList`, `htmlString`, `r2Key`.
- **File and directory names are exempt** — they stay kebab-case, all lowercase, regardless of the acronym: `mcp/`, `create-mcp-server/`, `r2-key.ts`. This rule governs *identifiers*, not filenames.
- **Wire names are exempt** — the MCP tool input fields and D1 column names follow their own format (`attachment_ids`, `thread_id`, `after_no`). Map them to camelCase identifiers (`attachmentIDs`, `threadID`) at the boundary.
- **Route params are exempt** — TanStack Router file names fix the param name (`$threadId` → `params.threadId`). Read it as-is and pass it on as `threadID`.

## Examples

```ts
// Good
export const createMCPServer = (services: Services): MCPServer => { ... };
const toR2Key = (threadID: string, no: number, idx: number): string => `${threadID}/${no}/${idx}`;
const mcpServer = createMCPServer(services);

// Bad — acronym title-cased (in our own identifiers)
export const createMcpServer = (services: Services): MCPServer => { ... };
const toR2Key = (threadID: string, no: number, idx: number): string => ...;
```

## Why

`MCP`, `URL`, `ID`, `API` are read as single units. Title-casing them (`Mcp`, `Url`) makes the identifier read as an ordinary word and obscures that it's an acronym — it looks wrong at a glance and breaks symmetry with the all-caps forms elsewhere in the codebase.

## Note

This project is new: all new code follows this rule. Names that come from a library (`executionCtx`, an SDK's `McpServer` class, `baseUrl` options) keep the library's spelling.
