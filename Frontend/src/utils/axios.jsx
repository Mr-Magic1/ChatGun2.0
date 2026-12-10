import axios from "axios";

export const SERVER_URL = (
  import.meta.env.VITE_SERVER_URL || "http://localhost:8000"
).replace(/\/+$/, "");

const api = axios.create({
  baseURL: SERVER_URL,
  timeout: 180000,
});

export async function checkHealth() {
  const { data } = await api.get("/");
  return data;
}

export async function sendChatMessage(message, threadId) {
  const { data } = await api.post("/chat", {
    message,
    thread_id: threadId,
  });
  return data;
}

export async function fetchThreads() {
  const { data } = await api.get("/threads");
  return data.threads || [];
}

export async function fetchThreadHistory(threadId) {
  const { data } = await api.get(`/threads/${encodeURIComponent(threadId)}`);
  return data;
}

export async function renameThread(threadId, title) {
  const { data } = await api.patch(`/threads/${encodeURIComponent(threadId)}`, {
    title,
  });
  return data.thread;
}

export async function deleteThread(threadId) {
  const { data } = await api.delete(`/threads/${encodeURIComponent(threadId)}`);
  return data;
}

export async function fetchGeneratedFiles() {
  const { data } = await api.get("/files");
  return data.files || [];
}

export async function deleteGeneratedFile(fileId) {
  const { data } = await api.delete(`/files/${encodeURIComponent(fileId)}`);
  return data;
}

export function getPreviewUrl(fileId) {
  return `${SERVER_URL}/files/${encodeURIComponent(fileId)}/preview`;
}

export function getDownloadUrl(filename) {
  return `${SERVER_URL}/files/${encodeURIComponent(filename)}`;
}

export async function triggerFileDownload(filename) {
  const response = await api.get(`/files/${encodeURIComponent(filename)}`, {
    responseType: "blob",
  });
  const blobUrl = URL.createObjectURL(response.data);
  const link = document.createElement("a");
  link.href = blobUrl;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(blobUrl);
}

export default api;
