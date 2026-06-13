import {
  ArrowRight,
  Clipboard,
  ClipboardCheck,
  GraduationCap,
  Languages,
  Loader2,
  Mic,
  Minus,
  Pin,
  X
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { translateWithOllamaStream } from "./ollama";
import "./styles.css";

const languages = [
  "Auto",
  "English",
  "Vietnamese",
  "Japanese",
  "Korean",
  "Chinese",
  "French",
  "German",
  "Spanish",
  "Thai",
  "Indonesian"
];

const fastModels = ["llama3.2:3b", "qwen2.5:3b", "gemma2:2b", "phi3:mini"];
const TRANSLATION_TIMEOUT_MS = 45_000;
const CLIPBOARD_POLL_INTERVAL_MS = 650;

function cleanClipboardText(text: string) {
  return text.replace(/\r\n/g, "\n").trim();
}

function App() {
  const [sourceLanguage, setSourceLanguage] = useState("Auto");
  const [targetLanguage, setTargetLanguage] = useState("Vietnamese");
  const [model, setModel] = useState("llama3.2:3b");
  const [style, setStyle] = useState<"standard" | "harvard">("standard");
  const [input, setInput] = useState("");
  const [output, setOutput] = useState("");
  const [status, setStatus] = useState<"idle" | "loading" | "error">("idle");
  const [error, setError] = useState("");
  const [pinned, setPinned] = useState(true);
  const [clipboardAuto, setClipboardAuto] = useState(false);
  const [clipboardStatus, setClipboardStatus] = useState("Select text, then press Ctrl+C to translate");
  const [audioListen, setAudioListen] = useState(false);
  const [audioStatus, setAudioStatus] = useState("Audio off");
  const [audioDevices, setAudioDevices] = useState<AudioDevice[]>([]);
  const [selectedDeviceName, setSelectedDeviceName] = useState("");
  const abortRef = useRef<AbortController | null>(null);
  const lastClipboardRef = useRef("");

  const canTranslate = input.trim().length > 0;

  const statusText = useMemo(() => {
    if (status === "loading") return "Translating";
    if (status === "error") return error || "Cannot reach Ollama";
    return "Ready";
  }, [error, status]);

  /* ── Translation effect ── */
  useEffect(() => {
    if (!canTranslate) {
      abortRef.current?.abort();
      setOutput("");
      setStatus("idle");
      setError("");
      return;
    }

    const controller = new AbortController();
    abortRef.current?.abort();
    abortRef.current = controller;

    const debounceTimer = window.setTimeout(async () => {
      setStatus("loading");
      setError("");
      setOutput("");
      let streamed = "";
      let didTimeout = false;
      const timeoutTimer = window.setTimeout(() => {
        didTimeout = true;
        controller.abort();
      }, TRANSLATION_TIMEOUT_MS);

      try {
        const translated = await translateWithOllamaStream({
          model,
          sourceLanguage,
          targetLanguage,
          text: input.trim(),
          style,
          signal: controller.signal,
          onToken: (token) => {
            streamed += token;
            setOutput(streamed.trimStart());
          }
        });
        setOutput(translated);
        setStatus("idle");
      } catch (err) {
        if (controller.signal.aborted && !didTimeout) return;
        setStatus("error");
        setError(didTimeout ? "Translation timed out" : err instanceof Error ? err.message : "Translation failed");
      } finally {
        window.clearTimeout(timeoutTimer);
      }
    }, 250);

    return () => {
      window.clearTimeout(debounceTimer);
      controller.abort();
    };
  }, [canTranslate, input, model, sourceLanguage, style, targetLanguage]);

  /* ── Clipboard watcher ── */
  useEffect(() => {
    if (!clipboardAuto) {
      setClipboardStatus("Select text, then press Ctrl+C to translate");
      return;
    }

    let disposed = false;
    setClipboardStatus("Watching clipboard");

    async function tick() {
      const text = cleanClipboardText((await window.clipboardText?.read()) ?? "");
      if (disposed || !text || text === lastClipboardRef.current) return;

      lastClipboardRef.current = text;
      setInput(text);
      setClipboardStatus("Text received from clipboard");
    }

    void tick();
    const interval = window.setInterval(tick, CLIPBOARD_POLL_INTERVAL_MS);

    return () => {
      disposed = true;
      window.clearInterval(interval);
    };
  }, [clipboardAuto]);

  /* ── Load audio devices on mount ── */
  useEffect(() => {
    void refreshDevices();
  }, []);

  /* ── Listen for transcript and status from main process ── */
  useEffect(() => {
    const unsubTranscript = window.audioCapture?.onTranscript((text) => {
      if (text) setInput(text);
    });
    const unsubStatus = window.audioCapture?.onStatus((statusMsg) => {
      setAudioStatus(statusMsg);
    });

    return () => {
      unsubTranscript?.();
      unsubStatus?.();
    };
  }, []);

  /* ── Audio listen toggle ── */
  useEffect(() => {
    if (!audioListen) {
      window.audioCapture?.stopLoopback();
      setAudioStatus("Audio off");
      return;
    }

    if (!selectedDeviceName) {
      setAudioStatus("Choose an audio device first");
      setAudioListen(false);
      return;
    }

    setAudioStatus("Starting capture...");
    window.audioCapture?.startLoopback(selectedDeviceName).then((result) => {
      if (result && !result.ok) {
        setAudioStatus(result.error || "Failed to start capture");
        setAudioListen(false);
      }
    });

    return () => {
      window.audioCapture?.stopLoopback();
    };
  }, [audioListen, selectedDeviceName]);

  async function refreshDevices() {
    const devices = (await window.audioCapture?.listDevices()) ?? [];
    setAudioDevices(devices);
    if (!selectedDeviceName && devices[0]) {
      setSelectedDeviceName(devices[0].name);
    }
    setAudioStatus(devices.length > 0 ? `${devices.length} audio device(s) found` : "No audio devices found");
  }

  async function copyOutput() {
    if (!output) return;
    await navigator.clipboard.writeText(output);
  }

  async function togglePin() {
    const next = await window.widgetWindow?.toggleAlwaysOnTop();
    if (typeof next === "boolean") setPinned(next);
  }

  return (
    <main className="widget-shell">
      <header className="titlebar">
        <div className="brand">
          <span className="brand-icon">
            <Languages size={18} />
          </span>
          <span>Live Translator</span>
        </div>
        <div className="window-actions">
          <button className={pinned ? "active" : ""} title="Always on top" onClick={togglePin}>
            <Pin size={15} />
          </button>
          <button title="Minimize" onClick={() => window.widgetWindow?.minimize()}>
            <Minus size={16} />
          </button>
          <button title="Close" onClick={() => window.widgetWindow?.close()}>
            <X size={16} />
          </button>
        </div>
      </header>

      <section className="top-controls">
        <button
          className={clipboardAuto ? "clipboard-toggle active" : "clipboard-toggle"}
          onClick={() => setClipboardAuto((enabled) => !enabled)}
          title="Select text in another app, then press Ctrl+C"
        >
          <ClipboardCheck size={15} />
          {clipboardAuto ? "Clipboard On" : "Clipboard Auto"}
        </button>

        <button
          className={audioListen ? "audio-toggle active" : "audio-toggle"}
          onClick={() => setAudioListen((enabled) => !enabled)}
          title="Capture audio from the selected device for transcription"
        >
          <Mic size={15} />
          {audioListen ? "Audio On" : "Audio Listen"}
        </button>

        <div className="language-route">
          <label>
            From
            <select value={sourceLanguage} onChange={(event) => setSourceLanguage(event.target.value)}>
              {languages.map((language) => (
                <option key={language}>{language}</option>
              ))}
            </select>
          </label>
          <span className="route-arrow">
            <ArrowRight size={16} />
          </span>
          <label>
            To
            <select value={targetLanguage} onChange={(event) => setTargetLanguage(event.target.value)}>
              {languages.filter((language) => language !== "Auto").map((language) => (
                <option key={language}>{language}</option>
              ))}
            </select>
          </label>
        </div>

        <label className="model-row">
          Model
          <input
            list="models"
            value={model}
            onChange={(event) => setModel(event.target.value)}
            spellCheck={false}
          />
          <datalist id="models">
            {fastModels.map((item) => (
              <option key={item} value={item} />
            ))}
          </datalist>
        </label>

        <button
          className={style === "harvard" ? "style-toggle active" : "style-toggle"}
          onClick={() => setStyle((current) => (current === "harvard" ? "standard" : "harvard"))}
          title="Use formal Harvard-level academic writing style"
        >
          <GraduationCap size={15} />
          {style === "harvard" ? "Harvard On" : "Harvard Style"}
        </button>
      </section>

      <div className={clipboardAuto ? "clipboard-status active" : "clipboard-status"}>
        <ClipboardCheck size={13} />
        {clipboardStatus}
      </div>

      <div className={audioListen ? "audio-status active" : "audio-status"}>
        <Mic size={13} />
        {audioStatus}
      </div>

      <section className="audio-source-row">
        <label>
          Audio device
          <select
            value={selectedDeviceName}
            disabled={audioListen}
            onChange={(event) => setSelectedDeviceName(event.target.value)}
          >
            {audioDevices.length === 0 && (
              <option value="">No devices found</option>
            )}
            {audioDevices.map((device) => (
              <option key={device.id} value={device.name}>
                {device.name}
              </option>
            ))}
          </select>
        </label>
        <button className="audio-refresh" disabled={audioListen} onClick={refreshDevices}>
          Refresh Devices
        </button>
      </section>

      <section className="translate-grid">
        <section className="text-panel">
          <div className="panel-head">
            <span>Original</span>
            <span className="counter">{input.trim().length} chars</span>
          </div>
          <textarea
            className="input-area"
            value={input}
            onChange={(event) => setInput(event.target.value)}
            placeholder="Type, paste, or copy selected text from another app..."
            autoFocus
          />
        </section>

        <section className="text-panel result">
          <div className="panel-head">
            <span className={status === "error" ? "status error" : "status"}>
              {status === "loading" && <Loader2 size={14} className="spin" />}
              {statusText}
            </span>
            <button onClick={copyOutput} disabled={!output} title="Copy translation">
              <Clipboard size={15} />
            </button>
          </div>
          <div className="output-area">{output || "Translation appears here."}</div>
        </section>
      </section>
    </main>
  );
}

export default App;
