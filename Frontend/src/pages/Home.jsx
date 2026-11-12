import api from "../utils/axios.jsx"
import { auth, googleProvider } from "../utils/firebase.jsx"
import { signInWithPopup } from "firebase/auth"

const Home = () => {
  
  const handleLogin = async (token) => {
    try {
      const  data = await api.post("/api/auth/login", { token })
      console.log(data)
    }
    catch (err) {
      console.log(err)
    }
  }
  
  const googleLogin = async () => {
    try {
      const data = await signInWithPopup(auth, googleProvider)
      const token = await data.user.getIdToken()

      console.log(token)
      await handleLogin(token)

      console.log(data)
    }
    catch (err) {
      console.log(err)
    }
  }

  return (
    <div className='h-screen w-full bg-black flex items-center justify-center'>
      <button
        className='font-bold text-white bg-amber-500 px-6 py-3 rounded-lg 
        transition-all duration-150 ease-in-out 
        hover:bg-amber-600 hover:shadow-lg 
        active:scale-95 active:bg-amber-700'
        onClick={googleLogin}
      >
        Continue with Google
      </button>
    </div>
  )
}

export default Home