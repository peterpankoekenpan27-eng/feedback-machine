// firebase.js
import { initializeApp } from "https://www.gstatic.com/firebasejs/9.22.1/firebase-app.js";
import { getFirestore } from "https://www.gstatic.com/firebasejs/9.22.1/firebase-firestore.js";

// Your web app's Firebase configuration
const firebaseConfig = {
  apiKey: "AIzaSyA4A1wg0yWjX3lm3YSbnt8Lvqx1XSjy7bA",
  authDomain: "testing-40216.firebaseapp.com",
  projectId: "testing-40216",
  storageBucket: "testing-40216.firebasestorage.app",
  messagingSenderId: "754380897247",
  appId: "1:754380897247:web:3c6ea32d43d51caeee626a",
  measurementId: "G-WSX2645H57"
};

// Initialize Firebase
const app = initializeApp(firebaseConfig);
const db = getFirestore(app);

export { db };