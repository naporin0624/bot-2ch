/** The /ws route on the page's own host (the Room DO checks that the Origin matches it). */
export const toWebSocketURL = (path: string, pageURL: string): string => {
  const url = new URL(path, pageURL);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  return url.toString();
};
