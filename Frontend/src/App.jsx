import api from "../utils/axios"
import { auth, googleProvider } from "../utils/firebase"
import {signInWithPopup} from 'firebase/auth'
const App = () => {

  const handleLogin=async(token)=>{
    try{
          const data = await api.post("/api/auth" ,{ token})
          console.log(data)
    }
    catch(err){
      console.log(err)
    }
  }


  const googleLogin = async ()=>{
    const data = await signInWithPopup(auth , googleProvider)
    const token = await data.user.getIdToken()
    console.log(token);
    await handleLogin()
    console.log(data)
  }

  return (
    <div className='h-screen w-full bg-black flex items-center justify-center'>
      <button className='font-bold text-white bg-amber-500 px-6 py-3 rounded-lg 
        transition-all duration-150 ease-in-out 
        hover:bg-amber-600 hover:shadow-lg 
        active:scale-95 active:bg-amber-700' onClick={googleLogin}>
        Continue with Google
      </button>
    </div>
  )
}

export default App