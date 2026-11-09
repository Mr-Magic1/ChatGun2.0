// Import Firebase functions
import { initializeApp } from "firebase/app";
import { getAuth, GoogleAuthProvider } from "firebase/auth";

// Firebase configuration
const firebaseConfig = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY,
  authDomain: "chatgun-4282a.firebaseapp.com",
  projectId: "chatgun-4282a",
  storageBucket: "chatgun-4282a.firebasestorage.app",
  messagingSenderId: "866313165073",
  appId: "1:866313165073:web:d0f43475a562064a2354b0"
};

// Initialize Firebase
const app = initializeApp(firebaseConfig);

// Authentication
export const auth = getAuth(app);
export const googleProvider = new GoogleAuthProvider();