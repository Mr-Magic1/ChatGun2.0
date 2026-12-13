import api from "../utils/axios.jsx";

const base = (threadId) => `/api/threads/${encodeURIComponent(threadId)}/files`;

export async function attachFiles(threadId, fileIds) {
  const { data } = await api.post(base(threadId), { file_ids: fileIds });
  return data.files;
}

export async function detachFile(threadId, fileId) {
  const { data } = await api.delete(`${base(threadId)}/${encodeURIComponent(fileId)}`);
  return data.files;
}
