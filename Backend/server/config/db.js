import mongoose from "mongoose"

async function dbConnect() {
    try {
        await mongoose.connect(process.env.MONGO_URI);
        console.log("Database connected successfully");
    } catch (err) {
        console.error("Database Error:");
        console.error(err);
        throw err;
    }
} 

export default dbConnect