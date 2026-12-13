export function openSse(res) {
  res.writeHead(200, {
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-cache, no-transform",
  });
}

export function sendSse(res, event, data) {
  if (!res.writableEnded && !res.destroyed) {
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  }
}

// Turns a Node stream of SSE text into { event, data } objects
export async function* readSse(stream) {
  stream.setEncoding("utf8");
  let buffer = "";
  for await (const chunk of stream) {
    buffer += chunk;
    const frames = buffer.split(/\r?\n\r?\n/);
    buffer = frames.pop() ?? "";
    for (const frame of frames) {
      const event = frame.match(/^event: ([^\r\n]*)/m)?.[1];
      const data = frame.match(/^data: ([^\r\n]*)/m)?.[1];
      if (event && data) yield { event, data: JSON.parse(data) };
    }
  }
  if (buffer.trim()) {
    const event = buffer.match(/^event: ([^\r\n]*)/m)?.[1];
    const data = buffer.match(/^data: ([^\r\n]*)/m)?.[1];
    if (event && data) yield { event, data: JSON.parse(data) };
  }
}
