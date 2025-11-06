import { db } from "./firebase.js";
import { collection, addDoc } from "https://www.gstatic.com/firebasejs/9.22.1/firebase-firestore.js";

const startStopButton = document.getElementById("stt-btn");
let listening = false;
let sessionTranscript = "";

const recognition = new (window.SpeechRecognition || window.webkitSpeechRecognition)();
recognition.interimResults = true;
recognition.continuous = false;

recognition.onresult = (event) => {
    let finalText = "";
    for (let i = event.resultIndex; i < event.results.length; i++) {
        if (event.results[i].isFinal) {
            finalText += event.results[i][0].transcript;
        }
    }
    sessionTranscript = finalText.trim();
    console.log("Transcript so far:", sessionTranscript);
};

recognition.onerror = (event) => {
    console.error("Speech recognition error", event);
};

recognition.onend = async () => {
    listening = false;
    startStopButton.textContent = 'Say something out loud';
    console.log("Stopped recording");

    // Show thank you popup IMMEDIATELY
    document.getElementById("thankyou-popup").classList.add("active");
    setTimeout(() => {
        document.getElementById("thankyou-popup").classList.remove("active");
    }, 4000);

    const transcript = sessionTranscript;
    console.log("Transcript to analyze:", transcript);

    if (transcript.length > 0) {
        try {
            const res = await fetch("/api/analyze-sentiment", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ transcript }),
            });
            const data = await res.json();
            console.log("AI Sentiment Result:", data);

            // Save speech feedback to Firestore with sentiment
            await addDoc(collection(db, "feedbackClicks"), {
                text: transcript,
                sentiment: data.sentiment,
                timestamp: new Date()
            });

            // LOG UPDATED COUNTS & FISH COUNT (just like bubbles)
            if (window.changeAquariumVisuals) {
                await window.changeAquariumVisuals();
            }

        } catch (err) {
            console.error("Error analyzing sentiment or saving feedback:", err);
        }
    }

    sessionTranscript = "";
};

startStopButton.addEventListener('click', () => {
    if (listening) {
        recognition.stop();
    } else {
        sessionTranscript = "";
        console.log("Started recording");
        recognition.start();
        listening = true;
        startStopButton.textContent = "STOP RECORDING";
    }
});