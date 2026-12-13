import axios from "axios";
import dotenv from "dotenv";

dotenv.config();

export default axios.create({
  baseURL: process.env.AI_SERVICE_URL || "http://127.0.0.1:8000",
  headers: { "x-internal-key": process.env.INTERNAL_API_KEY || "" },
  proxy: false,
  timeout: 180000,
});
