import aiService from "./services/aiService.js";

try {
    const response = await aiService.get("/");

    console.log("Status:", response.status);
    console.log("Data:", response.data);

} catch (error) {
    console.log("Status:", error.response?.status);
    console.log("Data:", error.response?.data);
    console.log("Message:", error.message);
}