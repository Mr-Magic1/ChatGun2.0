import express from "express"
import dotenv from "dotenv"
import dbConnect from "./config/db.js"
import authRouter from "./routes/authRoutes.js"
import cors from "cors"
import cookieParser from "cookie-parser"
import router from "./routes/testRoute.js"
import fileRoutes from './routes/fileRoutes.js'
dotenv.config()
const PORT = process.env.PORT

const app = express()

app.use(express.json());
app.use(cors({
    origin : "*",
    credentials:true
}))
app.use(cookieParser())

dbConnect()


app.get("/" , (req , res)=>{
    return res.json({"status" :"OK"})
})

app.use("/api/AI" , router)
app.use('/api/files',fileRoutes)
// app.use("/api/auth" , authRouter )

app.listen(PORT , ()=>{
    console.log(`Gateway started at ${PORT}`)
})