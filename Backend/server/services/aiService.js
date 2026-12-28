import axios from "axios";

const RETRYABLE_METHODS = new Set(["get", "head"]);
const RETRYABLE_STATUSES = new Set([502, 503, 504]);
const MAX_RETRIES = 2;

const ai = axios.create({
  proxy: false,
  timeout: 180000,
});

ai.interceptors.request.use((config) => {
  config.baseURL = process.env.AI_SERVICE_URL || "http://127.0.0.1:8000";
  config.headers = config.headers || {};
  config.headers["x-internal-key"] = process.env.INTERNAL_API_KEY || "";
  return config;
});

ai.interceptors.response.use(
  (response) => response,
  async (error) => {
    const config = error.config;
    const method = (config?.method || "").toLowerCase();
    const status = error.response?.status;
    const isNetworkError = !error.response && error.code !== "ERR_CANCELED";
    const retryable =
      config &&
      RETRYABLE_METHODS.has(method) &&
      (isNetworkError || RETRYABLE_STATUSES.has(status));

    if (!retryable) return Promise.reject(error);

    config.__retryCount = (config.__retryCount || 0) + 1;
    if (config.__retryCount > MAX_RETRIES) return Promise.reject(error);

    const delayMs = 200 * 2 ** (config.__retryCount - 1);
    await new Promise((resolve) => setTimeout(resolve, delayMs));
    return ai(config);
  }
);

export default ai;
