import axios from "axios";
import dotenv from "dotenv";

dotenv.config();

const aiService = axios.create({
  baseURL: process.env.AI_SERVICE_URL || "http://127.0.0.1:8000",
  proxy: false,
  timeout: 180000,
});

export default aiService;
