import { useCallback, useState } from "react";
import { attachFiles, detachFile } from "../api/chatFiles.js";

const NONE = [];

// PDFs attached to each chat, kept per thread so a slow upload never shows up in the wrong chat
export function useChatFiles(threadId) {
  const [byThread, setByThread] = useState({});

  const remember = useCallback((id, files) => {
    setByThread((prev) => ({ ...prev, [id]: files }));
  }, []);

  return {
    attached: byThread[threadId] || NONE,
    remember,
    attach: async (fileIds) => remember(threadId, await attachFiles(threadId, fileIds)),
    detach: async (fileId) => remember(threadId, await detachFile(threadId, fileId)),
  };
}
