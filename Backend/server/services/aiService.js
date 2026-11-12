
import axios from "axios";

const aiService = axios.create({
    baseURL: "http://127.0.0.1:8000",
    proxy: false,
    timeout: 30000
});

export default aiService;
