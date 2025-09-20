// SER Live App — React + Firebase (Firestore realtime) — single-file MVP for clarity
// 
// 🧩 What this includes (in one file for easy copy/paste):
// - A minimal React app with two roles: Leader and RA (participant)
// - Leader creates a session => generates a join code and controls Start/Next
// - RAs join with code, enter name, answer per clip: Emotion (MCQ), Genuineness (1–5), Intensity (1–5)
// - 30s per clip with live countdown; auto-locks when time is up or when RA submits
// - Leader lobby shows who has joined in real time; during questions shows response counts
// - End-of-run summary with per-clip charts (uses Recharts)
// - Firestore data model + basic security rules (see end of file comment)
// - Tailwind classes for clean UI; shadcn/ui components as examples
//
// 📦 Dependencies you’ll need in package.json:
//   {
//     "dependencies": {
//       "react": "^18.2.0",
//       "react-dom": "^18.2.0",
//       "firebase": "^11.0.0",
//       "recharts": "^2.12.7",
//       "framer-motion": "^11.0.0",
//       "lucide-react": "^0.441.0"
//     }
//   }
// Tailwind + shadcn/ui setup is recommended but not strictly required for MVP.
// 
// 🚀 Hosting: Netlify or Vercel (free). Realtime DB: Firebase (Spark/free).
// 🔐 Add rules at bottom of this file to Firestore Rules tab.
// 🎧 Audio hosting: upload your audio files to Firebase Storage (or any HTTPS host) and paste URLs into the clip list for your session.

import React, { useEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { motion } from "framer-motion";
import { initializeApp } from "firebase/app";
import {
  getFirestore,
  collection,
  addDoc,
  doc,
  setDoc,
  getDoc,
  onSnapshot,
  updateDoc,
  serverTimestamp,
  query,
  where,
  getDocs,
} from "firebase/firestore";
import { BarChart, Bar, XAxis, YAxis, Tooltip, ResponsiveContainer } from "recharts";

// ========================
// 1) Firebase bootstrap
// ========================
const firebaseConfig = {
  apiKey: "AIzaSyBLYL19wEuBLQ5jsboSAmRs0bR6Ctikrdg",
  authDomain: "ser-live-app.firebaseapp.com",
  projectId: "ser-live-app",
  storageBucket: "ser-live-app.appspot.com",   // <- double check in Firebase Console
  messagingSenderId: "422115143419",
  appId: "1:422115143419:web:add2e1347c85f7b75d4a5e",
  measurementId: "G-5NTPPR0EMJ"
};

const app = initializeApp(firebaseConfig);
const db = getFirestore(app);

// ========================
// 2) Utility helpers
// ========================
const EMOTIONS = ["Neutral", "Calm", "Happy", "Sad", "Angry", "Fearful", "Disgust", "Surprised"]; // matches your dataset labels
const intRange = (n) => Array.from({ length: n }, (_, i) => i + 1);

function randomCode(len = 6) {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let out = "";
  for (let i = 0; i < len; i++) out += chars[Math.floor(Math.random() * chars.length)];
  return out;
}

// Parse SER-style filenames like 03-01-06-01-02-01-12.wav
// Modality-Channel-Emotion-Intensity-Statement-Repetition-Actor
const modalityMap = {"01":"full-AV","02":"video-only","03":"audio-only"};
const channelMap = {"01":"speech","02":"song"};
const emotionMap = {"01":"Neutral","02":"Calm","03":"Happy","04":"Sad","05":"Angry","06":"Fearful","07":"Disgust","08":"Surprised"};
const intensityMap = {"01":"Normal","02":"Strong"};
const statementMap = {"01":"Kids are talking by the door","02":"Dogs are sitting by the door"};

function parseSERFilename(filename) {
  const base = filename.replace(/\.wav$/i, "");
  const parts = base.split("-");
  if (parts.length < 7) return null;
  const [mod, chan, emo, inten, stmt, rep, actor] = parts;
  return {
    raw: filename,
    modality: modalityMap[mod] || mod,
    channel: channelMap[chan] || chan,
    emotionCode: emo,
    emotion: emotionMap[emo] || emo,
    intensityCode: inten,
    intensity: intensityMap[inten] || inten,
    statementCode: stmt,
    statement: statementMap[stmt] || stmt,
    repetition: rep,
    actorId: actor,
    gender: Number(actor) % 2 === 0 ? "Female" : "Male",
  };
}

function filenameToClip(urlOrName, baseUrl = "") {
  // Accept either full URL or bare filename; build URL if needed
  const isUrl = /^https?:/i.test(urlOrName);
  const filename = isUrl ? urlOrName.split("/").pop() : urlOrName;
  const meta = parseSERFilename(filename || "");
  return {
    url: isUrl ? urlOrName : baseUrl.replace(/\/$/, "") + "/" + filename,
    correctEmotion: meta?.emotion || null,
    _meta: meta,
  };
}

// ========================
// 3) Data model (Firestore)
// ========================
// Collections:
// - sessions/{sessionId}
//    - code: string (JOIN code)
//    - leaderName: string
//    - createdAt: timestamp
//    - status: "lobby" | "running" | "review" | "ended"
//    - currentIndex: number (which clip is active)
//    - clips: [{ url: string, correctEmotion: string|null }]  // Add correct later or keep null
//    - roundEndsAt: timestamp|null  // when the 30s round ends
// - sessions/{sessionId}/participants/{participantId}
//    - name: string
//    - joinedAt: timestamp
// - sessions/{sessionId}/responses/{autoId}
//    - participantName: string
//    - clipIndex: number
//    - emotion: string
//    - genuineness: number (1-5)
//    - intensity: number (1-5)
//    - createdAt: timestamp

// ========================
// 4) Simple components
// ========================
function Input({ label, value, onChange, placeholder, type = "text" }) {
  return (
    <label className="block mb-3">
      <span className="text-sm font-medium text-gray-700">{label}</span>
      <input
        type={type}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        className="mt-1 w-full rounded-xl border border-gray-300 px-3 py-2 focus:outline-none focus:ring-2 focus:ring-gray-700"
      />
    </label>
  );
}

function Button({ children, onClick, disabled, variant = "default" }) {
  const base = "rounded-xl px-4 py-2 font-medium shadow-sm transition";
  const variants = {
    default: "bg-black text-white hover:bg-gray-800",
    ghost: "bg-white border border-gray-300 hover:bg-gray-50",
    danger: "bg-red-600 text-white hover:bg-red-700",
  };
  return (
    <button className={`${base} ${variants[variant]}`} onClick={onClick} disabled={disabled}>
      {children}
    </button>
  );
}

function Card({ title, children, footer }) {
  return (
    <div className="rounded-2xl border border-gray-200 bg-white p-5 shadow-sm">
      {title && <h3 className="mb-3 text-lg font-semibold">{title}</h3>}
      <div>{children}</div>
      {footer && <div className="mt-4">{footer}</div>}
    </div>
  );
}

// ========================
// 5) Leader Flow
// ========================
function LeaderLobby({ sessionId }) {
  const [session, setSession] = useState(null);
  const [participants, setParticipants] = useState([]);
  const [clipUrl, setClipUrl] = useState("");
  const [correctEmotion, setCorrectEmotion] = useState("Neutral");
  const [bulkBaseUrl, setBulkBaseUrl] = useState("");
  const [bulkList, setBulkList] = useState("");

  useEffect(() => {
    const unsub1 = onSnapshot(doc(db, "sessions", sessionId), (snap) => setSession(snap.data()));
    const unsub2 = onSnapshot(collection(db, "sessions", sessionId, "participants"), (qs) => {
      setParticipants(qs.docs.map((d) => d.data()));
    });
    return () => {
      unsub1();
      unsub2();
    };
  }, [sessionId]);

  if (!session) return null;

  const addClip = async () => {
    if (!clipUrl) return;
    const newClips = [...(session.clips || []), { url: clipUrl, correctEmotion }];
    await updateDoc(doc(db, "sessions", sessionId), { clips: newClips });
    setClipUrl("");
  };

  const addBulk = async () => {
    const lines = bulkList.split(/
?
/).map((s) => s.trim()).filter(Boolean);
    if (lines.length === 0) return;
    const newOnes = lines.map((ln) => filenameToClip(ln, bulkBaseUrl));
    const newClips = [...(session.clips || []), ...newOnes];
    await updateDoc(doc(db, "sessions", sessionId), { clips: newClips });
    setBulkList("");
  };

  const startSession = async () => {
    if (!session.clips || session.clips.length === 0) return alert("Add at least one clip.");
    await updateDoc(doc(db, "sessions", sessionId), {
      status: "running",
      currentIndex: 0,
      roundEndsAt: new Date(Date.now() + 30_000),
    });
  };

  return (
    <div className="grid gap-6 md:grid-cols-2">
      <Card title="Join Info">
        <p className="text-sm text-gray-700">Share this code with your RAs:</p>
        <div className="mt-2 rounded-xl bg-gray-100 p-4 text-2xl font-bold tracking-widest">{session.code}</div>
        <p className="mt-2 text-sm text-gray-500">Session ID: {sessionId}</p>
      </Card>

      <Card title="Participants ({participants.length})">
        <ul className="max-h-48 overflow-auto text-sm">
          {participants.map((p, i) => (
            <li key={i} className="border-b py-1 last:border-0">{p.name}</li>
          ))}
        </ul>
      </Card>

      <Card title="Add Single Audio Clip">
        <Input label="Audio URL" value={clipUrl} onChange={setClipUrl} placeholder="https://.../03-01-06-01-02-01-12.wav" />
        <label className="block mb-4">
          <span className="text-sm font-medium text-gray-700">Correct Emotion (override)
            <span className="text-gray-500 font-normal"> — auto-filled when using bulk import</span>
          </span>
          <select
            value={correctEmotion}
            onChange={(e) => setCorrectEmotion(e.target.value)}
            className="mt-1 w-full rounded-xl border border-gray-300 px-3 py-2"
          >
            {EMOTIONS.map((e) => (
              <option key={e} value={e}>{e}</option>
            ))}
          </select>
        </label>
        <Button onClick={addClip}>Add Clip</Button>
        <div className="mt-3 text-sm text-gray-600">Total clips: {session.clips?.length || 0}</div>
      </Card>
      <Card title="Bulk Import From Filenames">
        <Input label="Base URL (folder with your .wav files)" value={bulkBaseUrl} onChange={setBulkBaseUrl} placeholder="https://firebasestorage.googleapis.com/v0/b/.../o/audio" />
        <label className="block mb-2">
          <span className="text-sm font-medium text-gray-700">Paste filenames or full URLs (one per line)</span>
          <textarea className="mt-1 w-full rounded-xl border border-gray-300 px-3 py-2 h-32"
                    value={bulkList} onChange={(e) => setBulkList(e.target.value)}
                    placeholder={`03-01-06-01-02-01-12.wav
03-01-05-02-01-01-03.wav`} />
        </label>
        <Button onClick={addBulk}>Add All</Button>
        <p className="mt-2 text-xs text-gray-500">We parse emotion, intensity, statement, repetition, and actor from each filename and pre-set the correct answer.</p>
      </Card>

      <Card title="Controls" footer={<div className="flex gap-3"><Button onClick={startSession}>Start Session</Button></div>}>
        <p className="text-sm text-gray-600">Status: <span className="font-medium">{session.status}</span></p>
      </Card>
    </div>
  );
}

function LeaderRunning({ sessionId }) {
  const [session, setSession] = useState(null);
  const [responses, setResponses] = useState([]);

  useEffect(() => {
    const unsub1 = onSnapshot(doc(db, "sessions", sessionId), (snap) => setSession(snap.data()));
    const unsub2 = onSnapshot(collection(db, "sessions", sessionId, "responses"), (qs) => {
      setResponses(qs.docs.map((d) => d.data()));
    });
    return () => {
      unsub1();
      unsub2();
    };
  }, [sessionId]);

  if (!session) return null;
  const idx = session.currentIndex ?? 0;
  const clip = session.clips?.[idx];
  if (!clip) return <Card title="No clip found" />;

  const timeLeft = Math.max(0, Math.floor((new Date(session.roundEndsAt?.toDate?.() || session.roundEndsAt).getTime() - Date.now()) / 1000));

  const currentResponses = responses.filter((r) => r.clipIndex === idx);

  const counts = EMOTIONS.map((e) => ({ emotion: e, count: currentResponses.filter((r) => r.emotion === e).length }));

  const goNext = async () => {
    const next = idx + 1;
    if (next >= (session.clips?.length || 0)) {
      await updateDoc(doc(db, "sessions", sessionId), { status: "review", roundEndsAt: null });
    } else {
      await updateDoc(doc(db, "sessions", sessionId), {
        currentIndex: next,
        roundEndsAt: new Date(Date.now() + 30_000),
      });
    }
  };

  return (
    <div className="grid gap-6 md:grid-cols-2">
      <Card title={`Clip ${idx + 1} / ${session.clips.length}`}>
        <audio controls src={clip.url} className="w-full" />
        <div className="mt-3 text-sm text-gray-600">Time left: {timeLeft}s</div>
        <div className="mt-1 text-xs text-gray-500">Correct (hidden to RAs): {clip.correctEmotion || "(not set)"}</div>
      </Card>

      <Card title="Live Responses">
        <div className="h-64">
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={counts} margin={{ top: 8, right: 8, bottom: 8, left: 8 }}>
              <XAxis dataKey="emotion" angle={-15} textAnchor="end" interval={0} />
              <YAxis allowDecimals={false} />
              <Tooltip />
              <Bar dataKey="count" />
            </BarChart>
          </ResponsiveContainer>
        </div>
        <div className="mt-3 text-sm text-gray-600">Submissions: {currentResponses.length}</div>
      </Card>

      <Card title="Controls">
        <div className="flex items-center gap-3">
          <Button onClick={goNext}>Next</Button>
        </div>
      </Card>
    </div>
  );
}

function LeaderReview({ sessionId }) {
  const [session, setSession] = useState(null);
  const [responses, setResponses] = useState([]);

  useEffect(() => {
    const unsub1 = onSnapshot(doc(db, "sessions", sessionId), (snap) => setSession(snap.data()));
    const unsub2 = onSnapshot(collection(db, "sessions", sessionId, "responses"), (qs) => {
      setResponses(qs.docs.map((d) => d.data()));
    });
    return () => { unsub1(); unsub2(); };
  }, [sessionId]);

  if (!session) return null;

  const perClip = (i) => responses.filter((r) => r.clipIndex === i);

  return (
    <div className="space-y-6">
      <Card title="Session Summary">
        <p className="text-sm text-gray-600">Join Code: {session.code}</p>
        <p className="text-sm text-gray-600">Clips: {session.clips.length}</p>
      </Card>

      {session.clips.map((clip, i) => {
        const data = EMOTIONS.map((e) => ({ emotion: e, count: perClip(i).filter((r) => r.emotion === e).length }));
        return (
          <Card key={i} title={`Clip ${i + 1} — Correct: ${clip.correctEmotion || "(not set)"}`}>
            <audio controls src={clip.url} className="w-full" />
            <div className="h-64 mt-4">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={data} margin={{ top: 8, right: 8, bottom: 8, left: 8 }}>
                  <XAxis dataKey="emotion" angle={-15} textAnchor="end" interval={0} />
                  <YAxis allowDecimals={false} />
                  <Tooltip />
                  <Bar dataKey="count" />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </Card>
        );
      })}
    </div>
  );
}

// ========================
// 6) Participant Flow
// ========================
function ParticipantJoin({ onJoined }) {
  const [code, setCode] = useState("");
  const [name, setName] = useState("");

  const join = async () => {
    if (!code || !name) return alert("Enter code and name");
    const qs = await getDocs(query(collection(db, "sessions"), where("code", "==", code.toUpperCase())));
    if (qs.empty) return alert("No session found for that code.");
    const sid = qs.docs[0].id;

    await setDoc(doc(db, "sessions", sid, "participants", name), {
      name,
      joinedAt: serverTimestamp(),
    });
    onJoined({ sessionId: sid, name });
  };

  return (
    <Card title="Join Session">
      <div className="grid gap-3">
        <Input label="Join Code" value={code} onChange={(v) => setCode(v.toUpperCase())} placeholder="e.g., 7K2ZQX" />
        <Input label="Your Name" value={name} onChange={setName} placeholder="First Last" />
        <Button onClick={join}>Join</Button>
      </div>
    </Card>
  );
}

function ParticipantPlay({ sessionId, name }) {
  const [session, setSession] = useState(null);
  const [emotion, setEmotion] = useState(EMOTIONS[0]);
  const [genuineness, setGenuineness] = useState(3);
  const [intensity, setIntensity] = useState(3);
  const [locked, setLocked] = useState(false);

  useEffect(() => {
    return onSnapshot(doc(db, "sessions", sessionId), (snap) => setSession(snap.data()));
  }, [sessionId]);

  if (!session) return null;

  if (session.status === "lobby") {
    return <Card title="Waiting for leader to start"><p className="text-sm text-gray-600">Hang tight…</p></Card>;
  }

  if (session.status === "review") {
    return <Card title="All clips done!"><p className="text-sm text-gray-600">Please look to the leader’s screen for review.</p></Card>;
  }

  const idx = session.currentIndex ?? 0;
  const clip = session.clips?.[idx];
  if (!clip) return <Card title="No clip" />;

  const timeLeft = Math.max(0, Math.floor((new Date(session.roundEndsAt?.toDate?.() || session.roundEndsAt).getTime() - Date.now()) / 1000));
  const disableInputs = locked || timeLeft <= 0;

  const submit = async () => {
    if (disableInputs) return;
    await addDoc(collection(db, "sessions", sessionId, "responses"), {
      participantName: name,
      clipIndex: idx,
      emotion,
      genuineness: Number(genuineness),
      intensity: Number(intensity),
      createdAt: serverTimestamp(),
    });
    setLocked(true);
  };

  return (
    <Card title={`Question ${idx + 1}`}>
      <audio controls src={clip.url} className="w-full" />

      <div className="mt-4 grid gap-4">
        <label className="block">
          <span className="text-sm font-medium text-gray-700">Emotion</span>
          <select
            disabled={disableInputs}
            value={emotion}
            onChange={(e) => setEmotion(e.target.value)}
            className="mt-1 w-full rounded-xl border border-gray-300 px-3 py-2"
          >
            {EMOTIONS.map((e) => (
              <option key={e} value={e}>{e}</option>
            ))}
          </select>
        </label>

        <label className="block">
          <span className="text-sm font-medium text-gray-700">Genuineness (1–5)</span>
          <input type="range" min={1} max={5} value={genuineness} disabled={disableInputs}
                 onChange={(e) => setGenuineness(e.target.value)} className="w-full" />
          <div className="text-xs text-gray-600">{genuineness}</div>
        </label>

        <label className="block">
          <span className="text-sm font-medium text-gray-700">Intensity (1–5)</span>
          <input type="range" min={1} max={5} value={intensity} disabled={disableInputs}
                 onChange={(e) => setIntensity(e.target.value)} className="w-full" />
          <div className="text-xs text-gray-600">{intensity}</div>
        </label>

        <div className="flex items-center gap-3">
          <Button onClick={submit} disabled={disableInputs}>Submit</Button>
          <div className="text-sm text-gray-600">Time left: {timeLeft}s</div>
          {locked && <div className="text-xs text-green-700">Submitted! Waiting for next…</div>}
        </div>
      </div>
    </Card>
  );
}

// ========================
// 7) Shell: Pick role, create/join session
// ========================
function CreateSession({ onCreated }) {
  const [leaderName, setLeaderName] = useState("");

  const create = async () => {
    if (!leaderName) return alert("Enter your name");
    const code = randomCode();
    const ref = await addDoc(collection(db, "sessions"), {
      leaderName,
      code,
      status: "lobby",
      clips: [],
      currentIndex: null,
      createdAt: serverTimestamp(),
      roundEndsAt: null,
    });
    onCreated({ sessionId: ref.id });
  };

  return (
    <Card title="Create Session (Leader)">
      <Input label="Your Name" value={leaderName} onChange={setLeaderName} placeholder="Leader Name" />
      <Button onClick={create}>Create</Button>
    </Card>
  );
}

function LeaderShell({ sessionId }) {
  const [session, setSession] = useState(null);
  useEffect(() => onSnapshot(doc(db, "sessions", sessionId), (snap) => setSession(snap.data())), [sessionId]);
  if (!session) return null;
  if (session.status === "lobby") return <LeaderLobby sessionId={sessionId} />;
  if (session.status === "running") return <LeaderRunning sessionId={sessionId} />;
  if (session.status === "review") return <LeaderReview sessionId={sessionId} />;
  return <Card title="Session ended" />;
}

function App() {
  const [role, setRole] = useState(null); // 'leader' | 'ra'
  const [leaderSessionId, setLeaderSessionId] = useState(null);
  const [participantCtx, setParticipantCtx] = useState(null);

  return (
    <div className="min-h-screen bg-gradient-to-b from-gray-50 to-white">
      <div className="mx-auto max-w-5xl px-4 py-8">
        <motion.h1 initial={{ opacity: 0, y: -8 }} animate={{ opacity: 1, y: 0 }}
          className="mb-6 text-3xl font-bold tracking-tight">
          SER Live — Discussion Section
        </motion.h1>

        {!role && (
          <div className="grid gap-6 md:grid-cols-2">
            <Card title="Leader">
              <p className="text-sm text-gray-600 mb-3">Create a session, get a code, control Start/Next, and review results.</p>
              <div className="flex gap-3">
                <Button onClick={() => setRole("leader")}>I am the Leader</Button>
              </div>
            </Card>
            <Card title="RA / Participant">
              <p className="text-sm text-gray-600 mb-3">Join with a code, listen to clips, and submit your responses.</p>
              <div className="flex gap-3">
                <Button onClick={() => setRole("ra")} variant="ghost">I am an RA</Button>
              </div>
            </Card>
          </div>
        )}

        {role === "leader" && !leaderSessionId && (
          <div className="mt-6">
            <CreateSession onCreated={({ sessionId }) => setLeaderSessionId(sessionId)} />
          </div>
        )}
        {role === "leader" && leaderSessionId && (
          <div className="mt-6">
            <LeaderShell sessionId={leaderSessionId} />
          </div>
        )}

        {role === "ra" && !participantCtx && (
          <div className="mt-6">
            <ParticipantJoin onJoined={(ctx) => setParticipantCtx(ctx)} />
          </div>
        )}
        {role === "ra" && participantCtx && (
          <div className="mt-6">
            <ParticipantPlay sessionId={participantCtx.sessionId} name={participantCtx.name} />
          </div>
        )}
      </div>
    </div>
  );
}

export default App;

// ========================
// 8) Firestore Security Rules (copy into Firebase Console > Firestore > Rules)
// ========================
// rules_version = '2';
// service cloud.firestore {
//   match /databases/{database}/documents {
//     match /sessions/{sessionId} {
//       allow read: if true; // Anyone in possession of code can read state
//       allow create: if true; // Leaders create anonymously
//       allow update: if true; // Simplified for MVP — tighten below for prod
//
//       match /participants/{name} {
//         allow read: if true;
//         allow create: if true;
//         allow update: if false; // RAs don't need to edit participant doc
//       }
//       match /responses/{docId} {
//         allow read: if true; // Leader needs to read to render charts
//         allow create: if request.resource.data.clipIndex is int
//                        && request.resource.data.emotion is string
//                        && request.resource.data.genuineness is int
//                        && request.resource.data.intensity is int;
//         allow update, delete: if false;
//       }
//     }
//   }
// }

// ========================
// 9) Notes & Next Steps
// ========================
// - Timer authority: This MVP uses client time; for fairness, you can store serverTimestamp at Start and compute roundEndsAt with Cloud Functions.
// - Locking submissions: Currently RAs can submit once per question if they don’t refresh. To enforce strictly, store a composite key per (participantName, clipIndex) and reject duplicates in rules via Cloud Functions.
// - Winner logic: Add a /scores collection or compute after revealing correct answers (compare r.emotion to clip.correctEmotion).
// - Section archival: sessions are already persisted; export to CSV by querying responses and generating a download.
// - Authentication: add anonymous auth so each RA gets a uid; scope rules so a participant can only write to responses for the active session.
// - Accessibility: add keyboard shortcuts, captions/transcripts as needed.
